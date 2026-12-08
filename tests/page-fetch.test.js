/**
 * `page.fetch` tests: the two realms, the same-origin guard, and byte counting.
 *
 * The interesting property is that ONE function body serves both worlds. Chrome
 * serialises it with `Function.prototype.toString()` for `world: 'main'`, so a
 * free identifier anywhere in the body would throw `ReferenceError` in the page.
 * The `vm` case below is the proof: it evaluates only the serialised text inside
 * a bare sandbox, which is exactly what the MAIN world gives the function.
 */

import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import vm from 'node:vm'
import { pageFetch } from '../src/extension/content/fetch.js'

const PAGE = 'https://app.test/dashboard'

/** A `Response`-shaped object; the function only uses this subset. */
function fakeResponse(options = {}) {
  const { url = 'https://app.test/api/items', status = 200, statusText = 'OK', body = '{"ok":true}', headers = {} } = options
  const map = new Map(Object.entries(headers))
  return {
    url,
    status,
    statusText,
    ok: status >= 200 && status < 300,
    redirected: false,
    type: 'basic',
    headers: {
      forEach: (visit) => {
        for (const [key, value] of map) visit(value, key)
      },
    },
    async text() {
      return body
    },
    clone() {
      return this
    },
  }
}

/** Install `location` plus a recording `fetch` for one test. */
function stubPage(handler) {
  const calls = []
  const requests = []
  globalThis.location = { href: PAGE, origin: 'https://app.test' }
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init })
    if (handler) return handler(url, init)
    const request = init ?? {}
    requests.push(request)
    return fakeResponse({ headers: { 'Content-Type': 'application/json', 'X-Trace': 'abc' } })
  }
  return { calls, requests }
}

const originalFetch = globalThis.fetch
const originalLocation = globalThis.location

beforeEach(() => {
  globalThis.location = { href: PAGE, origin: 'https://app.test' }
})

afterEach(() => {
  if (originalFetch === undefined) delete globalThis.fetch
  else globalThis.fetch = originalFetch
  if (originalLocation === undefined) delete globalThis.location
  else globalThis.location = originalLocation
})

describe('pageFetch', () => {
  it('answers the documented shape from the content-script realm by default', async () => {
    const { calls } = stubPage()
    const result = await pageFetch({ url: '/api/items', headers: { 'X-Test': 1 }, timeoutMs: 2_000 })

    assert.equal(result.via, 'content-script')
    assert.equal(result.url, 'https://app.test/api/items')
    assert.equal(result.finalUrl, 'https://app.test/api/items')
    assert.equal(result.method, 'GET')
    assert.equal(result.status, 200)
    assert.equal(result.ok, true)
    assert.equal(result.crossOrigin, false)
    assert.equal(result.body, '{"ok":true}')
    assert.equal(result.truncated, false)
    // Header names are lowercased so a caller reads one spelling, not the wire's.
    assert.deepEqual(result.headers, { 'content-type': 'application/json', 'x-trace': 'abc' })
    assert.equal(result.credentials, 'include')
    assert.equal(result.noStore, true)
    assert.equal(result.redirect, 'follow')
    // The header value is coerced: the tool layer accepts JSON primitives.
    assert.deepEqual(calls[0].init.headers, { 'X-Test': '1' })
    assert.equal(calls[0].init.cache, 'no-store')
    assert.equal(typeof calls[0].init.signal, 'object')
  })

  it('runs the identical body in the MAIN world and only the realm tag differs', async () => {
    stubPage()
    const isolated = await pageFetch({ url: '/api/items' })
    const main = await pageFetch({ url: '/api/items', world: 'main' })

    assert.equal(isolated.via, 'content-script')
    assert.equal(main.via, 'scripting-main')
    assert.deepEqual(Object.keys(main).sort(), Object.keys(isolated).sort())
    // Everything except the realm tag and the stopwatch has to be identical.
    // elapsedMs is wall-clock and two calls legitimately differ by a millisecond,
    // so comparing it would make this test fail about once in a hundred runs.
    const comparable = (value) => {
      const copy = { ...value }
      delete copy.via
      delete copy.elapsedMs
      return copy
    }
    assert.deepEqual(comparable(main), comparable(isolated))
  })

  it('survives serialisation for chrome.scripting({world:"MAIN"})', async () => {
    const sandbox = {
      location: { href: PAGE, origin: 'https://app.test' },
      URL,
      TextEncoder,
      AbortController,
      setTimeout,
      clearTimeout,
      fetch: async () => fakeResponse({ body: 'from the page realm' }),
    }
    // Only the function text crosses the boundary, exactly like executeScript.
    const isolated = vm.runInNewContext(`(${pageFetch.toString()})`, sandbox)
    assert.equal(typeof isolated, 'function')
    const result = await isolated({ url: '/api/items', world: 'main' })
    assert.equal(result.status, 200)
    assert.equal(result.body, 'from the page realm')
    assert.equal(result.via, 'scripting-main')
  })

  it('counts real UTF-8 bytes instead of UTF-16 units', async () => {
    stubPage(() => fakeResponse({ body: '你好 world' }))
    const result = await pageFetch({ url: '/api/items' })
    assert.equal(result.chars, 8)
    assert.equal(result.bytes, Buffer.byteLength('你好 world', 'utf8'))
    assert.equal(result.bytes, 12)
    assert.notEqual(result.bytes, result.chars)
  })

  it('measures the bytes it actually returns when the body is truncated', async () => {
    stubPage(() => fakeResponse({ body: '你好世界' }))
    const result = await pageFetch({ url: '/api/items', bodyLimit: 2 })
    assert.equal(result.body, '你好')
    assert.equal(result.chars, 4)
    assert.equal(result.truncated, true)
    assert.equal(result.bytes, 6)
  })

  it('refuses a cross-origin target under sameOriginOnly without sending it', async () => {
    const { calls } = stubPage()
    const result = await pageFetch({ url: 'https://api.other.test/items', sameOriginOnly: true })
    assert.equal(result.__error.code, 'BAD_REQUEST')
    assert.match(result.__error.message, /sameOriginOnly/)
    assert.equal(calls.length, 0, 'the request must not leave the page')
  })

  it('allows a same-origin target under sameOriginOnly', async () => {
    const { calls } = stubPage()
    const result = await pageFetch({ url: '/api/items', sameOriginOnly: true })
    assert.equal(result.status, 200)
    assert.equal(calls.length, 1)
  })

  it('explains CORS when a cross-origin request throws', async () => {
    stubPage(() => {
      throw new TypeError('Failed to fetch')
    })
    const result = await pageFetch({ url: 'https://api.other.test/items' })
    assert.equal(result.__error.code, 'INTERNAL')
    assert.match(result.__error.hint, /CORS/)
    assert.match(result.__error.hint, /no CORS bypass/)
  })

  it('reports an aborted request as TIMEOUT', async () => {
    stubPage(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(new Error('The operation was aborted')))
        }),
    )
    const result = await pageFetch({ url: '/slow', timeoutMs: 5 })
    assert.equal(result.__error.code, 'TIMEOUT')
  })

  it('rejects a scheme the page cannot fetch', async () => {
    stubPage()
    const result = await pageFetch({ url: 'file:///C:/Windows/win.ini' })
    assert.equal(result.__error.code, 'BAD_REQUEST')
  })

  it('reports a non-2xx status as data, not as an error', async () => {
    stubPage(() => fakeResponse({ status: 404, statusText: 'Not Found', body: 'missing' }))
    const result = await pageFetch({ url: '/api/missing' })
    assert.equal(result.status, 404)
    assert.equal(result.ok, false)
    assert.equal(result.body, 'missing')
    assert.equal(result.__error, undefined)
  })
})
