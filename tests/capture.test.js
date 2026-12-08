/**
 * `page.capture` tests: the worker mirror, the page-ring fallback, and the
 * hygiene applied to entries that crossed two untrusted realms.
 *
 * The fallback is the point. MV3 evicts an idle service worker after about 30 s
 * while the page's own ring (`window.__DSH_CAP.entries`) keeps whatever the tab
 * still has in memory. Reading only `state.captureBuf` therefore reported "no
 * entries" after any quiet period, which read as "the page sent nothing" rather
 * than "the worker forgot".
 */

import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { appendCapture, captureRead, captureStart, captureStop, sanitize } from '../src/extension/capture.js'
import { state } from '../src/extension/state.js'

const TAB_ID = 5

/** A `chrome` namespace where only `tabs.get` and `scripting.executeScript` matter. */
function fakeChrome({ pageRing = [], pageError = null, stopResult = true } = {}) {
  const calls = []
  const api = {
    tabs: { get: async (tabId) => ({ id: tabId, url: 'https://example.test/', discarded: false }) },
    scripting: {
      executeScript: async (options) => {
        calls.push(options)
        if (Array.isArray(options.files)) return []
        if (pageError) throw new Error(pageError)
        // The two injected functions are told apart by name; the injected one is
        // the same source function here, only never run in a page realm.
        if (typeof options.func?.name === 'string' && options.func.name === 'pauseCaptureRing') return [{ result: stopResult }]
        return [{ result: pageRing }]
      },
    },
  }
  return { api, calls }
}

const previousChrome = globalThis.chrome

beforeEach(() => {
  state.captureBuf.clear()
})

afterEach(() => {
  state.captureBuf.clear()
  if (previousChrome === undefined) delete globalThis.chrome
  else globalThis.chrome = previousChrome
})

describe('captureRead', () => {
  it('answers from the worker mirror when entries already arrived', async () => {
    const { api, calls } = fakeChrome({ pageRing: [{ ts: 1, url: 'https://page.test/ignored' }] })
    globalThis.chrome = api
    appendCapture(TAB_ID, { ts: 1_000, kind: 'fetch', method: 'GET', url: 'https://page.test/api', status: 200, ok: true })

    const result = await captureRead(TAB_ID, {})

    assert.equal(result.count, 1)
    assert.equal(result.source, 'worker')
    assert.equal(result.entries[0].url, 'https://page.test/api')
    assert.equal(calls.length, 0, 'no page read while the mirror has data')
  })

  it('reads the page ring when the worker buffer is empty', async () => {
    const long = 'x'.repeat(3_000)
    const { api, calls } = fakeChrome({
      pageRing: [
        { ts: 2_000, kind: 'fetch', method: 'POST', url: 'https://page.test/login', status: 200, ok: true, durationMs: 12, preview: long },
        { ts: 2_100, kind: 'ws', event: 'send', url: 'wss://page.test/socket', preview: 'hello' },
      ],
    })
    globalThis.chrome = api

    const result = await captureRead(TAB_ID, { limit: 10 })

    assert.equal(result.count, 2)
    assert.equal(result.total, 2)
    assert.equal(result.source, 'page')
    assert.match(result.note, /recovered from the page ring/)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].world, 'MAIN')
    assert.equal(typeof calls[0].func, 'function')
    assert.equal(calls[0].files, undefined)
    // The preview is clipped again in the worker: the page is not trusted to
    // have honoured the ceiling.
    assert.equal(result.entries[0].preview.length, 2_000)
    // …and the recovered entries are mirrored, so the next read is local.
    const second = await captureRead(TAB_ID, {})
    assert.equal(second.source, 'worker')
    assert.equal(second.count, 2)
    assert.equal(calls.length, 1)
  })

  it('degrades to an empty read when the page cannot be injected', async () => {
    const { api } = fakeChrome({ pageError: 'The frame was removed.' })
    globalThis.chrome = api

    const result = await captureRead(TAB_ID, {})
    assert.deepEqual(result.entries, [])
    assert.equal(result.count, 0)
    assert.equal(result.total, 0)
    assert.match(result.note, /nothing captured yet/)
  })

  it('filters by since and keeps the newest limit', async () => {
    globalThis.chrome = fakeChrome().api
    for (const ts of [1, 2, 3, 4, 5]) appendCapture(TAB_ID, { ts, kind: 'fetch', url: `https://page.test/${ts}` })

    const result = await captureRead(TAB_ID, { since: 3, limit: 2 })
    assert.deepEqual(
      result.entries.map((entry) => entry.ts),
      [4, 5],
    )
    assert.equal(result.total, 5)
  })

  it('reports entries that only exist for another tab as absent', async () => {
    globalThis.chrome = fakeChrome({ pageRing: [] }).api
    appendCapture(TAB_ID, { ts: 1, kind: 'fetch', url: 'https://page.test/a' })
    const result = await captureRead(TAB_ID + 1, {})
    assert.equal(result.count, 0)
  })
})

describe('capture lifecycle', () => {
  it('starts the MAIN-world collector and empties the mirror', async () => {
    const { api, calls } = fakeChrome()
    globalThis.chrome = api
    appendCapture(TAB_ID, { ts: 1, kind: 'fetch', url: 'https://page.test/old' })

    const result = await captureStart(TAB_ID)

    assert.equal(result.started, true)
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0].files, ['content/capture-main.js'])
    assert.equal(calls[0].world, 'MAIN')
    assert.deepEqual(state.captureBuf.get(TAB_ID), [])
  })

  it('stops collection and keeps what was already captured', async () => {
    const { api, calls } = fakeChrome({ stopResult: true })
    globalThis.chrome = api
    appendCapture(TAB_ID, { ts: 1, kind: 'fetch', url: 'https://page.test/a' })

    const result = await captureStop(TAB_ID)

    assert.equal(result.stopped, true)
    assert.equal(result.paused, true)
    assert.equal(result.buffered, 1)
    assert.equal(calls[0].world, 'MAIN')
    assert.equal(typeof calls[0].func, 'function')
  })
})

describe('sanitize', () => {
  it('drops unknown fields, clips strings and keeps booleans', () => {
    const clean = sanitize({
      ts: 1_700_000_000_123.7,
      kind: 'fetch',
      url: 'https://page.test/a',
      ok: true,
      status: '200',
      junk: 'must not survive',
      preview: 'y'.repeat(5_000),
    })
    assert.equal(clean.ts, 1_700_000_000_124)
    assert.equal(clean.ok, true)
    // Types are preserved, not guessed: a numeric string from the page stays a
    // string, and the tool layer renders either form.
    assert.equal(clean.status, '200')
    assert.equal(clean.preview.length, 2_000)
    assert.equal('junk' in clean, false)
  })

  it('rejects anything without a URL or a socket event', () => {
    assert.equal(sanitize(null), null)
    assert.equal(sanitize('https://page.test/a'), null)
    assert.equal(sanitize([1, 2]), null)
    assert.equal(sanitize({ kind: 'fetch' }), null)
    assert.equal(sanitize({ kind: 'ws', event: 'close' }).event, 'close')
  })

  it('stamps a missing timestamp so since-filtering stays numeric', () => {
    const clean = sanitize({ kind: 'fetch', url: 'https://page.test/a' })
    assert.equal(Number.isFinite(clean.ts), true)
  })
})
