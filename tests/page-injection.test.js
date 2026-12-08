/**
 * Lazy injection: `runInPage` asks the page first and injects on demand.
 *
 * Regression guard for the old behaviour, which ran `ensureContentScript`
 * unconditionally: every `page.*` call paid a second `executeScript` round trip
 * and re-ran the whole ISOLATED bundle, even though the content script survives
 * from the previous call and only a navigation or an extension reload removes
 * it. The rule now is "dispatch once, inject only on FRAME_MISSING, retry once".
 *
 * `runWaitResilient` depends on the same contract: a frame that stays missing
 * after a fresh injection must still surface as `FRAME_MISSING` (retryable), not
 * as a generic INTERNAL error.
 */

import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { VERSION as PAGE_VERSION } from '../src/extension/content/constants.js'
import { dispatchInPage, runInPage, runWaitResilient } from '../src/extension/page.js'

/** A `chrome` namespace that records every `executeScript` options object. */
function fakeChrome({ results = [], ensureError = null } = {}) {
  const calls = []
  let dispatch = 0
  const api = {
    tabs: {
      get: async (tabId) => ({ id: tabId, url: 'https://example.test/page', discarded: false }),
    },
    scripting: {
      executeScript: async (options) => {
        calls.push(options)
        if (Array.isArray(options.files)) {
          if (ensureError) throw new Error(ensureError)
          return []
        }
        const result = results[Math.min(dispatch, results.length - 1)]
        dispatch += 1
        if (result instanceof Error) throw result
        return [{ result }]
      },
    },
  }
  return { api, calls, dispatches: () => dispatch }
}

const FRAME_MISSING = {
  __error: { code: 'FRAME_MISSING', message: 'dom-actions.js did not install __DSH__', hint: 'Reload.', retryable: true },
}

describe('runInPage lazy injection', () => {
  const previous = globalThis.chrome

  after(() => {
    if (previous === undefined) delete globalThis.chrome
    else globalThis.chrome = previous
  })

  it('dispatches exactly once when the content script is already installed', async () => {
    const { api, calls } = fakeChrome({ results: [{ clicked: true, tag: 'button' }] })
    globalThis.chrome = api

    const result = await runInPage(7, 'page.click', { selector: '#go' })

    assert.deepEqual(result, { clicked: true, tag: 'button' })
    assert.equal(calls.length, 1, 'no second hop, no injection')
    assert.equal(calls[0].world, 'ISOLATED')
    assert.deepEqual(calls[0].args, ['page.click', { selector: '#go' }, PAGE_VERSION])
    assert.equal(calls[0].files, undefined)
  })

  it('injects once and retries when __DSH__ is missing', async () => {
    const { api, calls, dispatches } = fakeChrome({ results: [FRAME_MISSING, { clicked: true }] })
    globalThis.chrome = api

    const result = await runInPage(7, 'page.click', { selector: '#go' })

    assert.deepEqual(result, { clicked: true })
    assert.equal(dispatches(), 2, 'one failed dispatch, one retry')
    assert.equal(calls.length, 3)
    assert.deepEqual(calls[1].files, ['content/dom-actions.js'])
    assert.equal(calls[1].world, 'ISOLATED')
    assert.equal(calls[2].files, undefined)
  })

  it('surfaces FRAME_MISSING as retryable when the page still has no dispatcher', async () => {
    const { api, calls } = fakeChrome({ results: [FRAME_MISSING, FRAME_MISSING] })
    globalThis.chrome = api

    await assert.rejects(runInPage(7, 'page.click', {}), (error) => {
      assert.equal(error.code, 'FRAME_MISSING')
      assert.equal(error.retryable, true)
      return true
    })
    assert.equal(calls.length, 3)
  })

  it('maps an injection refusal to UNSUPPORTED_PAGE', async () => {
    const { api, calls } = fakeChrome({ results: [new Error('Cannot access contents of the page')] })
    globalThis.chrome = api

    await assert.rejects(runInPage(7, 'page.click', {}), (error) => {
      assert.equal(error.code, 'UNSUPPORTED_PAGE')
      return true
    })
    assert.equal(calls.length, 1, 'a refused frame is not retried')
  })

  it('keeps the page error code instead of downgrading it to INTERNAL', async () => {
    const { api } = fakeChrome({ results: [{ __error: { code: 'ELEMENT_NOT_FOUND', message: 'no match', hint: 're-snapshot' } }] })
    globalThis.chrome = api

    await assert.rejects(runInPage(7, 'page.click', {}), (error) => {
      assert.equal(error.code, 'ELEMENT_NOT_FOUND')
      assert.equal(error.retryable, true)
      assert.equal(error.hint, 're-snapshot')
      return true
    })
  })

  it('treats a stale dispatcher version as a missing frame', () => {
    const stale = () => ({ answeredBy: 'the old build' })
    globalThis.__DSH__ = { version: PAGE_VERSION - 1, dispatch: stale }
    try {
      const value = dispatchInPage('page.info', {}, PAGE_VERSION)
      assert.equal(value.__error.code, 'FRAME_MISSING')
      assert.match(value.__error.message, /version/)
    } finally {
      delete globalThis.__DSH__
    }
  })

  it('refuses an unscriptable tab before any injection', async () => {
    const { api, calls } = fakeChrome()
    api.tabs.get = async (tabId) => ({ id: tabId, url: 'chrome://settings', discarded: false })
    globalThis.chrome = api

    await assert.rejects(runInPage(7, 'page.info', {}), (error) => {
      assert.equal(error.code, 'UNSUPPORTED_PAGE')
      return true
    })
    assert.equal(calls.length, 0)
  })

  it('answers page.wait across a navigation instead of failing the wait', async () => {
    // First call: the frame is missing (a navigation is in flight). The retry
    // lands on the reloaded page, which is the case runWaitResilient exists for.
    const { api } = fakeChrome({ results: [FRAME_MISSING, { matched: true, elapsedMs: 120, seen: 'Done' }] })
    globalThis.chrome = api

    const result = await runWaitResilient(7, { selector: '#done', timeoutMs: 500 })
    assert.equal(result.matched, true)
  })
})
