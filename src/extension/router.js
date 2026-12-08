/**
 * Frame router: one `req` in, one `res`/`event` out.
 *
 * It owns the request lifetime (timeout, cancellation, the 8 MB soft ceiling),
 * the per-tab write lock, and the `ctx` object handlers receive. It never
 * touches Chrome APIs itself, so every RPC path is testable through the
 * handler table.
 *
 * @module dsh-browser-pilot/extension/router
 */

import { HANDLERS } from './handlers/index.js'
import { DEFAULT_REQUEST_TIMEOUT_MS, METHODS, SOFT_RESULT_BYTES } from './protocol.js'
import { sendFrame, setLastError } from './socket.js'
import { state } from './state.js'
import { getClientId } from './storage.js'
import { resolveTabId } from './tabs.js'
import { bridgeError, clamp, jsonBytes } from './util.js'

/** Methods serialised per `${clientId}:${tabId}`, derived from the protocol table. */
const WRITE_METHODS = new Set(Object.keys(METHODS).filter((method) => METHODS[method].write === true))

// -------------------------------------------------------------- frame router

export function handleFrame(raw) {
  let frame
  try {
    frame = typeof raw === 'string' ? JSON.parse(raw) : JSON.parse(String(raw))
  } catch {
    return
  }
  if (!frame || typeof frame !== 'object' || Array.isArray(frame)) return
  switch (frame.type) {
    case 'hello_ack':
      state.sessionId = typeof frame.sessionId === 'string' ? frame.sessionId : ''
      setLastError('')
      break
    case 'ping':
      sendFrame({ type: 'pong', ts: Number.isFinite(frame.ts) ? frame.ts : Date.now() })
      break
    case 'pong':
      state.lastPongAt = Date.now()
      break
    case 'cancel': {
      const entry = state.pending.get(String(frame.id))
      if (entry) entry.cancelled = true
      break
    }
    case 'req':
      void handleRequest(frame)
      break
    default:
      break
  }
}

export async function handleRequest(frame) {
  const startedAt = Date.now()
  const id = frame.id === undefined ? '' : frame.id
  const method = frame.method
  const params = frame.params && typeof frame.params === 'object' && !Array.isArray(frame.params) ? frame.params : {}

  if (typeof method !== 'string' || !Object.hasOwn(HANDLERS, method)) {
    sendFrame({
      type: 'res',
      id,
      ok: false,
      error: bridgeError('BAD_REQUEST', `unknown method: ${String(method)}`, 'METHODS in lib/protocol.js lists the complete RPC surface.'),
    })
    return
  }

  const timeoutMs =
    Number.isFinite(frame.timeoutMs) && frame.timeoutMs > 0
      ? clamp(frame.timeoutMs, 1, 600_000, DEFAULT_REQUEST_TIMEOUT_MS)
      : DEFAULT_REQUEST_TIMEOUT_MS
  const entry = { id, method, cancelled: false, startedAt, tabId: frame.tabId }
  state.pending.set(String(id), entry)

  let timer = null
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(bridgeError('TIMEOUT', `${method} exceeded ${timeoutMs} ms`, 'Raise timeoutMs, or narrow the request.'))
    }, timeoutMs)
  })

  try {
    const result = await Promise.race([runHandler(method, params, frame), timeout])
    if (entry.cancelled) return
    const bytes = jsonBytes(result)
    if (bytes > SOFT_RESULT_BYTES) {
      throw bridgeError(
        'PAYLOAD_TOO_LARGE',
        `${method} produced ${bytes} bytes, over the 8 MB soft ceiling`,
        'Ask for less: page.text with maxChars, page.screenshot with quality, or a narrower selector.',
      )
    }
    sendFrame({ type: 'res', id, ok: true, result: result === undefined ? null : result, ms: Date.now() - startedAt })
  } catch (e) {
    if (entry.cancelled) return
    sendFrame({ type: 'res', id, ok: false, error: normalizeError(e, method) })
  } finally {
    if (timer) clearTimeout(timer)
    state.pending.delete(String(id))
  }
}

export function normalizeError(e, method) {
  if (e && typeof e === 'object' && typeof e.code === 'string' && typeof e.retryable === 'boolean') return e
  const message = String((e && e.message) || e || 'unknown error')
  if (/No tab with id|Invalid tab ID|No window with id/i.test(message)) {
    return bridgeError('TAB_NOT_FOUND', message, 'Run tabs.list to pick a live tabId.')
  }
  if (/Cannot access contents of|extensions gallery cannot be scripted|Cannot access a chrome/i.test(message)) {
    return bridgeError('UNSUPPORTED_PAGE', message, 'chrome:// pages, the Web Store and file:// URLs cannot be scripted.')
  }
  if (/No permission|permission|not been granted/i.test(message)) {
    return bridgeError('PERMISSION_DENIED', message, 'Reload the extension and re-grant site access.')
  }
  if (/Debugger is not attached|Not attached to the tab/i.test(message)) {
    return bridgeError('DEBUGGER_ATTACH_FAILED', message, 'Call debugger.attach first, then retry.')
  }
  return bridgeError('INTERNAL', message, `Retry ${method}; if it repeats, reload the tab.`)
}

export async function runHandler(method, params, frame) {
  const ctx = {
    params,
    frame,
    method,
    _tabId: null,
    async tabId() {
      if (this._tabId === null) {
        // A per-call tabId outranks the remembered one. lib/protocol.js declares
        // `tabId` as a param on tabs.close / tabs.activate / tabs.reload /
        // tabs.goBack(+Forward), and reading only the envelope's frame.tabId made
        // those calls fall back to whatever tab the *previous* call remembered:
        // `tabs.close {tabId: A}` closed B.
        const explicit = Number.isInteger(params?.tabId) ? params.tabId : frame.tabId
        this._tabId = await resolveTabId(explicit)
      }
      return this._tabId
    },
    /** page.batch asks the router, never a copy of its handler table. */
    hasHandler(name) {
      return Object.hasOwn(HANDLERS, name)
    },
    runStep(name, stepParams, budgetMs) {
      return runStep(name, stepParams, frame, budgetMs)
    },
  }
  const handler = HANDLERS[method]
  if (WRITE_METHODS.has(method)) {
    // Two clicks on one tab must not interleave; reads may run beside them.
    const tabId = await ctx.tabId()
    const key = `${await getClientId()}:${tabId}`
    return withTabLock(key, () => handler(ctx))
  }
  return handler(ctx)
}

export function withTabLock(key, task) {
  const previous = state.tabLocks.get(key) || Promise.resolve()
  const run = previous.then(task, task)
  const tail = run.then(
    () => undefined,
    () => undefined,
  )
  state.tabLocks.set(key, tail)
  tail.then(() => {
    if (state.tabLocks.get(key) === tail) state.tabLocks.delete(key)
  })
  return run
}

/**
 * Run one page.batch step through the same handler table a top-level request
 * uses, WITHOUT taking the per-tab write lock: page.batch itself is a write
 * method and already holds it, so re-entering would deadlock.
 */
export async function runStep(method, params, frame, timeoutMs) {
  const ctx = {
    params,
    frame,
    method,
    _tabId: null,
    async tabId() {
      if (this._tabId === null) {
        // A per-call tabId outranks the remembered one. lib/protocol.js declares
        // `tabId` as a param on tabs.close / tabs.activate / tabs.reload /
        // tabs.goBack(+Forward), and reading only the envelope's frame.tabId made
        // those calls fall back to whatever tab the *previous* call remembered:
        // `tabs.close {tabId: A}` closed B.
        const explicit = Number.isInteger(params?.tabId) ? params.tabId : frame.tabId
        this._tabId = await resolveTabId(explicit)
      }
      return this._tabId
    },
    /** page.batch asks the router, never a copy of its handler table. */
    hasHandler(name) {
      return Object.hasOwn(HANDLERS, name)
    },
    runStep(name, stepParams, budgetMs) {
      return runStep(name, stepParams, frame, budgetMs)
    },
  }
  const handler = HANDLERS[method]
  let timer = null
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(
      () => {
        reject(
          bridgeError('TIMEOUT', `${method} exceeded ${timeoutMs} ms inside page.batch`, 'Raise the step timeoutMs, or split the batch.'),
        )
      },
      Math.max(1, timeoutMs),
    )
  })
  try {
    return await Promise.race([handler(ctx), timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}
