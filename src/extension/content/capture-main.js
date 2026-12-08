/**
 * MAIN-world traffic collector for `page.capture`.
 *
 * Injected with `chrome.scripting.executeScript({ world: 'MAIN', files: [...] })`
 * — the page's own realm, so it wraps the page's own `fetch`,
 * `XMLHttpRequest` and `WebSocket`. That is the only place a request can be
 * observed without `chrome.debugger`: the ISOLATED world cannot see a wrapped
 * `window.fetch` the page never touched, and Network-panel visibility belongs
 * to DevTools, which may not be attached at all.
 *
 * Three rules keep the footprint honest:
 *   1. The hooks add one own symbol-free marker (`__dshCap`) and never change a
 *      prototype signature, so a page's own feature detection still sees a
 *      normal `fetch`.
 *   2. An entry leaves through a `CustomEvent` on `document` (`CAP_EVENT`),
 *      never `window.postMessage` — a page that listens on `message` for its
 *      own protocol must not receive extension traffic.
 *   3. Every hook body is wrapped so a failure inside the collector can never
 *      break the page's request. Collection is observation, not interception.
 *
 * The entry ring survives in `globalThis.__DSH_CAP.entries`, which is what
 * `captureRead` falls back to when the service worker was evicted and its
 * in-memory buffer is gone.
 *
 * @module dsh-browser-pilot/extension/content/capture-main
 */

import { CAP_ENTRY_KEYS, CAP_EVENT, CAP_LIMIT, CAP_PREVIEW_CHARS } from '../capture-shared.js'

/** Responses larger than this are recorded by size only; their bodies are not cloned. */
const LARGE_BODY_BYTES = 64 * 1024

/** Content types whose body is worth keeping as text. */
const TEXTUAL_TYPE = /json|text|xml|javascript|urlencoded|graphql/i

/** Clip one value to a preview, never throwing on a host object. */
function clip(value) {
  let text
  try {
    text = String(value === undefined || value === null ? '' : value)
  } catch {
    return ''
  }
  return text.length > CAP_PREVIEW_CHARS ? text.slice(0, CAP_PREVIEW_CHARS) : text
}

/** Real UTF-8 size of a preview, which is what a caller can trust. */
function byteLength(text) {
  try {
    return new TextEncoder().encode(text).byteLength
  } catch {
    return text.length
  }
}

/** Absolute form of a request target, relative to the page. */
function absolute(url) {
  try {
    return new URL(String(url), location.href).href
  } catch {
    return clip(url)
  }
}

/**
 * Store one entry in the page ring and hand it to the ISOLATED world.
 *
 * @param entry - partial entry; `ts` is added here.
 */
function emit(entry) {
  const cap = globalThis.__DSH_CAP
  if (!cap || cap.paused === true) return
  const record = { ts: Date.now() }
  for (const key of CAP_ENTRY_KEYS) {
    if (key === 'ts') continue
    const value = entry[key]
    if (value === undefined || value === null) continue
    record[key] = value
  }
  cap.entries.push(record)
  if (cap.entries.length > CAP_LIMIT) cap.entries.splice(0, cap.entries.length - CAP_LIMIT)
  try {
    if (typeof CustomEvent === 'function') document.dispatchEvent(new CustomEvent(CAP_EVENT, { detail: record }))
  } catch {
    /* the entry is still in the ring; the bridge is an optimisation, not the store */
  }
}

/** Method, URL and body of one `fetch` call, however it was spelled. */
function describeFetch(input, init) {
  const options = init && typeof init === 'object' ? init : {}
  let request = null
  try {
    request = typeof Request === 'function' && input instanceof Request ? input : null
  } catch {
    request = null
  }
  const url = request ? request.url : absolute(input)
  const method = String(options.method || (request ? request.method : 'GET') || 'GET').toUpperCase()
  const body = typeof options.body === 'string' ? clip(options.body) : ''
  return { url, method, body }
}

function wrapFetch() {
  const original = globalThis.fetch
  if (typeof original !== 'function' || original['__dshCap'] === true) return

  function dshCaptureFetch(input, init) {
    const startedAt = Date.now()
    const request = describeFetch(input, init)
    const finish = (patch) =>
      emit({
        kind: 'fetch',
        method: request.method,
        url: request.url,
        requestBody: request.body,
        durationMs: Date.now() - startedAt,
        ...patch,
      })

    let pending
    try {
      // `globalThis`, not `this`: page module code calls `fetch(url)` bare, and a
      // strict-mode wrapper then has `this === undefined`, which the native
      // function rejects with "Illegal invocation".
      pending = original.call(globalThis, input, init)
    } catch (e) {
      finish({ ok: false, error: clip((e && e.message) || e) })
      throw e
    }
    if (!pending || typeof pending.then !== 'function') return pending

    pending.then(
      (response) => {
        const base = {
          ok: response.ok === true,
          status: Number(response.status) || 0,
          statusText: String(response.statusText || ''),
          responseType: String(response.type || ''),
        }
        let length = 0
        let contentType = ''
        try {
          length = Number(response.headers.get('content-length') || 0) || 0
          contentType = String(response.headers.get('content-type') || '')
        } catch {
          /* an opaque response exposes no headers */
        }
        if (length > LARGE_BODY_BYTES) {
          finish({ ...base, bytes: length, preview: `(body not captured: ${length} bytes)` })
          return
        }
        if (contentType !== '' && !TEXTUAL_TYPE.test(contentType)) {
          finish({ ...base, bytes: length })
          return
        }
        let clone
        try {
          clone = response.clone()
        } catch {
          finish(base)
          return
        }
        clone.text().then(
          (text) => finish({ ...base, bytes: byteLength(text), preview: clip(text) }),
          () => finish(base),
        )
      },
      (error) => finish({ ok: false, error: clip((error && error.message) || error) }),
    )
    return pending
  }

  dshCaptureFetch['__dshCap'] = true
  globalThis.fetch = dshCaptureFetch
}

function wrapXhr() {
  const proto = typeof XMLHttpRequest === 'function' ? XMLHttpRequest.prototype : null
  if (!proto || typeof proto.open !== 'function' || typeof proto.send !== 'function' || proto.open['__dshCap'] === true) return
  const pending = new WeakMap()
  const originalOpen = proto.open
  const originalSend = proto.send

  function dshCaptureOpen(...args) {
    try {
      pending.set(this, { method: String(args[0] || 'GET').toUpperCase(), url: absolute(args[1]) })
    } catch {
      /* a host object that refuses a WeakMap key still opens normally */
    }
    return originalOpen.apply(this, args)
  }

  function dshCaptureSend(...args) {
    const request = pending.get(this) || { method: 'GET', url: '' }
    const startedAt = Date.now()
    try {
      this.addEventListener('loadend', () => {
        let preview = ''
        try {
          preview = typeof this.responseText === 'string' ? this.responseText : ''
        } catch {
          preview = ''
        }
        emit({
          kind: 'xhr',
          method: request.method,
          url: request.url,
          status: Number(this.status) || 0,
          statusText: String(this.statusText || ''),
          ok: Number(this.status) >= 200 && Number(this.status) < 400,
          durationMs: Date.now() - startedAt,
          bytes: preview === '' ? 0 : byteLength(preview),
          preview: preview === '' ? '' : clip(preview),
        })
      })
    } catch {
      /* the request still goes out; only the record is lost */
    }
    return originalSend.apply(this, args)
  }

  dshCaptureOpen['__dshCap'] = true
  dshCaptureSend['__dshCap'] = true
  proto.open = dshCaptureOpen
  proto.send = dshCaptureSend
}

function wrapWebSocket() {
  const Native = globalThis.WebSocket
  if (typeof Native !== 'function' || Native['__dshCap'] === true) return

  class DshCaptureWebSocket extends Native {
    constructor(url, protocols) {
      if (protocols === undefined) super(url)
      else super(url, protocols)
      const target = absolute(url)
      try {
        this.addEventListener('message', (event) => {
          const text = typeof event.data === 'string' ? event.data : ''
          emit({
            kind: 'ws',
            event: 'message',
            url: target,
            bytes: text === '' ? 0 : byteLength(text),
            preview: text === '' ? '' : clip(text),
          })
        })
        this.addEventListener('close', (event) => {
          emit({
            kind: 'ws',
            event: 'close',
            url: target,
            status: Number(event.code) || 0,
            preview: clip(event.reason || ''),
          })
        })
      } catch {
        /* a browser without addEventListener on sockets still dials out */
      }
    }

    send(data) {
      try {
        const text = typeof data === 'string' ? data : ''
        emit({
          kind: 'ws',
          event: 'send',
          url: absolute(this.url),
          bytes: text === '' ? 0 : byteLength(text),
          preview: text === '' ? '' : clip(text),
        })
      } catch {
        /* recording must not stop the frame from leaving */
      }
      return super.send(data)
    }
  }

  Object.defineProperty(DshCaptureWebSocket, '__dshCap', { value: true })
  globalThis.WebSocket = DshCaptureWebSocket
}

/** Install the ring and the three hooks once per document. */
function install() {
  const cap = {
    version: 1,
    entries: [],
    paused: false,
    /** Empty the ring and resume: what `page.capture {action:'start'}` means. */
    reset() {
      this.entries.length = 0
      this.paused = false
    },
  }
  // Non-enumerable: a page enumerating its globals should not trip over us.
  Object.defineProperty(globalThis, '__DSH_CAP', { value: cap, configurable: true, writable: true, enumerable: false })
  wrapFetch()
  wrapXhr()
  wrapWebSocket()
}

// Re-injection is how `start` resets: the hooks are installed once, and the
// ring is emptied in place so a reference a caller already holds stays valid.
const existing = globalThis.__DSH_CAP
if (existing && Array.isArray(existing.entries) && typeof existing.reset === 'function') existing.reset()
else install()
