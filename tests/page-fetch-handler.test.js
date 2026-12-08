/**
 * `page.fetch` handler routing: which realm actually issues the request.
 *
 * The tool layer cannot see this split — both worlds answer the same shape — so
 * the assertion has to be on `chrome.scripting` itself:
 *   - `world:'isolated'` (default) goes through the content-script dispatcher,
 *     one `executeScript` into the ISOLATED world;
 *   - `world:'main'` injects the same `pageFetch` function into the page's MAIN
 *     world, so the page's own `fetch` is the one that runs.
 *
 * Neither path asks for the debugger, and the main path does not pay for a
 * content-script injection it will not use.
 */

import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { VERSION as PAGE_VERSION } from '../src/extension/content/constants.js'
import { actingHandlers } from '../src/extension/handlers/acting.js'

/** Minimal `chrome` namespace: tab lookup plus a recording `executeScript`. */
function fakeChrome(result) {
  const calls = []
  const api = {
    tabs: { get: async (tabId) => ({ id: tabId, url: 'https://example.test/page', discarded: false }) },
    scripting: {
      executeScript: async (options) => {
        calls.push(options)
        return [{ result }]
      },
    },
  }
  return { api, calls }
}

/** The `ctx` the router hands a handler. */
function ctx(params) {
  return { params, tabId: async () => 9, frame: { timeoutMs: 5_000 } }
}

describe('page.fetch handler', () => {
  const previous = globalThis.chrome

  after(() => {
    if (previous === undefined) delete globalThis.chrome
    else globalThis.chrome = previous
  })

  it('dispatches into the ISOLATED world when no realm is named', async () => {
    const { api, calls } = fakeChrome({ status: 200, via: 'content-script', body: 'ok' })
    globalThis.chrome = api

    const result = await actingHandlers['page.fetch'](ctx({ url: '/api/items' }))

    assert.equal(result.via, 'content-script')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].world, 'ISOLATED')
    assert.deepEqual(calls[0].args, ['page.fetch', { url: '/api/items' }, PAGE_VERSION])
    assert.equal(calls[0].files, undefined)
  })

  it('injects the page realm for world:"main" without touching the content script', async () => {
    const { api, calls } = fakeChrome({ status: 200, via: 'scripting-main', body: 'ok' })
    globalThis.chrome = api

    const result = await actingHandlers['page.fetch'](ctx({ url: '/api/items', world: 'main' }))

    assert.equal(result.via, 'scripting-main')
    assert.equal(calls.length, 1, 'one hop: no ensureContentScript on the main path')
    assert.equal(calls[0].world, 'MAIN')
    assert.equal(typeof calls[0].func, 'function')
    assert.equal(calls[0].files, undefined)
    assert.equal(calls[0].args[0].world, 'main')
  })

  it('throws the page error envelope instead of returning it', async () => {
    const { api } = fakeChrome({
      __error: { code: 'BAD_REQUEST', message: 'sameOriginOnly refused https://api.other.test/x', hint: 'the request was not sent' },
    })
    globalThis.chrome = api

    await assert.rejects(
      actingHandlers['page.fetch'](ctx({ url: 'https://api.other.test/x', world: 'main', sameOriginOnly: true })),
      (error) => {
        assert.equal(error.code, 'BAD_REQUEST')
        assert.equal(error.retryable, false)
        assert.match(error.message, /sameOriginOnly/)
        return true
      },
    )
  })
})
