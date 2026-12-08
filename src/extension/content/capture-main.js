/**
 * MAIN-world network collector — the half of "watch the traffic" that does not
 * need the debugger.
 *
 * Injected by the service worker with
 * `chrome.scripting.executeScript({ world: 'MAIN', files: ['content/capture-main.js'] })`.
 * Two consequences of that choice, both deliberate:
 *
 *   1. `files:` injection is not subject to the page's CSP, so this works on
 *      sites that forbid `eval`/`new Function` (which is why the alternative —
 *      running a hook through `page.runJs` — was never the right design).
 *   2. The collector must live in the page's own world to see the page's `fetch`
 *      and `XMLHttpRequest`; the ISOLATED content script that relays it cannot.
 *
 * Every entry is pushed to `window.__DSH_CAP.entries` and mirrored to the
 * ISOLATED world with `postMessage`, which forwards it to the service worker.
 * `paused` stops collection without removing the hooks.
 *
 * @module dsh-browser-pilot/extension/content/capture-main
 */

;(() => {
  const KEY = '__DSH_CAP'
  const existing = window[KEY]
  if (existing && existing.version === 1) {
    existing.paused = false
    return
  }

  /** Ring depth in the page; the worker keeps its own larger buffer. */
  const MAX_ENTRIES = 500

  /** Request/response body previews, in characters. */
  const PREVIEW = 4_000

  /** Request body preview, in characters. */
  const REQUEST_PREVIEW = 2_000

  const entries = []
  const api = { version: 1, paused: false, entries, startedAt: Date.now() }
  Object.defineProperty(window, KEY, { value: api, configurable: true, writable: true })

  const squash = (value, limit) => {
    const text = String(value == null ? '' : value)
    return text.length > limit ? text.slice(0, limit) : text
  }

  const post = (entry) => {
    if (api.paused) return
    entry.t = Date.now()
    entries.push(entry)
    if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES)
    try {
      window.postMessage({ __dsh_cap: entry }, location.origin)
    } catch {
      /* a page that blocks postMessage only loses the relay, not the local log */
    }
  }

  // ------------------------------------------------------------------- fetch
  const originalFetch = window.fetch
  if (typeof originalFetch === 'function') {
    window.fetch = async function (input, init) {
      const url = typeof input === 'string' ? input : (input && input.url) || String(input)
      const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase()
      const startedAt = performance.now()
      try {
        const response = await originalFetch.apply(this, arguments)
        let body = ''
        try {
          body = await response.clone().text()
        } catch {
          body = ''
        }
        post({
          kind: 'fetch',
          method,
          url: String(url),
          status: response.status,
          ms: Math.round(performance.now() - startedAt),
          bytes: body.length,
          requestBody: init && init.body ? squash(init.body, REQUEST_PREVIEW) : null,
          body: squash(body, PREVIEW),
        })
        return response
      } catch (error) {
        post({
          kind: 'fetch',
          method,
          url: String(url),
          error: String((error && error.message) || error),
          ms: Math.round(performance.now() - startedAt),
        })
        throw error
      }
    }
  }

  // --------------------------------------------------------------------- XHR
  const XHR = window.XMLHttpRequest
  if (XHR && XHR.prototype) {
    const originalOpen = XHR.prototype.open
    const originalSend = XHR.prototype.send
    XHR.prototype.open = function (method, url) {
      this.__dshMethod = String(method || 'GET').toUpperCase()
      this.__dshUrl = String(url || '')
      return originalOpen.apply(this, arguments)
    }
    XHR.prototype.send = function (body) {
      const startedAt = performance.now()
      const xhr = this
      xhr.addEventListener('loadend', () => {
        let text = ''
        try {
          text = xhr.responseType === '' || xhr.responseType === 'text' ? xhr.responseText || '' : ''
        } catch {
          text = ''
        }
        post({
          kind: 'xhr',
          method: xhr.__dshMethod || 'GET',
          url: xhr.__dshUrl || '',
          status: xhr.status,
          ms: Math.round(performance.now() - startedAt),
          bytes: text.length,
          requestBody: body ? squash(body, REQUEST_PREVIEW) : null,
          body: squash(text, PREVIEW),
        })
      })
      return originalSend.apply(this, arguments)
    }
  }

  // --------------------------------------------------------------- WebSocket
  const NativeSocket = window.WebSocket
  if (typeof NativeSocket === 'function') {
    const Wrapped = function (url, protocols) {
      const socket = protocols === undefined ? new NativeSocket(url) : new NativeSocket(url, protocols)
      const absolute = String(url)
      socket.addEventListener('message', (event) => {
        let text = ''
        try {
          text = typeof event.data === 'string' ? event.data : '[binary frame]'
        } catch {
          text = ''
        }
        post({ kind: 'ws-in', url: absolute, body: squash(text, PREVIEW) })
      })
      const originalSend = socket.send.bind(socket)
      socket.send = (data) => {
        post({ kind: 'ws-out', url: absolute, requestBody: squash(data, REQUEST_PREVIEW) })
        return originalSend(data)
      }
      return socket
    }
    Wrapped.prototype = NativeSocket.prototype
    for (const key of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) Wrapped[key] = NativeSocket[key]
    window.WebSocket = Wrapped
  }
})()
