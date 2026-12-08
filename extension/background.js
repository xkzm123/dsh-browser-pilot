/**
 * dsh-browser-pilot — MV3 service worker (ES module, zero build, zero eval).
 *
 * Responsibilities:
 *   - one WebSocket to ws://<host>:<port>/ built from chrome.storage.local.pair
 *   - frame router: `req` in, `res` out, `event` out, `ping`/`pong`, `cancel`
 *   - lazy chrome.debugger attach with getTargets reconciliation and idle detach
 *   - in-page dispatch through content/dom-actions.js (ISOLATED world)
 *
 * Result shapes (the tool layer in lib/tools.js reads these):
 *   tabs.list        { tabs: [{tabId, windowId, url, title, active, audible, status, discarded, pinned}], count }
 *   tabs.get         Tab (as returned by chrome.tabs.get)
 *   tabs.open        Tab
 *   tabs.activate    { tabId, active: true }
 *   tabs.close       { tabId, closed: true }
 *   tabs.reload      { tabId, reloaded: true, bypassCache }
 *   tabs.goBack      { tabId, navigated: boolean }
 *   tabs.goForward   { tabId, navigated: boolean }
 *   page.navigate    { tabId, url, title, readyState, waited }
 *   page.screenshot  { format, width, height, bytes, dataUrl, fullPage, via, file }
 *   page.cookies     { cookies: [...], count }
 *   page.upload      { uploaded, selector, files }
 *   page.runJs       { value, type, truncated, bytes, exception }
 *   page.consoleErrors / page.networkErrors   { errors: [...], count, note? }
 *   debugger.*       see the handlers at the bottom
 *
 * State split (spec §3.2.2): pairing/clientId in storage.local, attached tabs and
 * hold mode in storage.session, socket/pending/refs in memory (rebuildable).
 */

// ---------------------------------------------------------------- constants

/** Wire protocol revision. Must equal PROTOCOL_VERSION in lib/protocol.js. */
const PROTOCOL_VERSION = 3

/** Client name announced in `hello`. Must equal CLIENT_NAME in lib/protocol.js. */
const CLIENT_NAME = 'dsh-browser-pilot-mv3'

/** Extension version, mirrors manifest.json "version". */
const VERSION = '2.2.2'

const PING_INTERVAL_MS = 20_000
const BACKOFF_START_MS = 1_000
const BACKOFF_MAX_MS = 30_000
const DEBUGGER_IDLE_MS = 30_000
/**
 * One CDP command must answer inside this window.
 *
 * Without it a command that Chromium drops on the floor (a frozen renderer, a
 * debugger session closed mid-flight) never calls back, so the tool call hangs
 * until the caller's own timeout and the model learns nothing. Failing at 12 s
 * leaves room for the retry ladder below.
 */
const CDP_COMMAND_TIMEOUT_MS = 12_000
/** A detached CDP call is retried this many times after a fresh attach. */
const CDP_RETRY_ATTEMPTS = 3
const DEBUGGER_PROTOCOL = '1.3'
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000
const SOFT_RESULT_BYTES = 8 * 1024 * 1024
const RUN_JS_LIMIT_BYTES = 200 * 1024
const RUN_JS_LIMIT_CHARS = 200 * 1024
/** Plan §0: screenshots default to a 4096 px longest edge (never upscaled). */
const SCREENSHOT_MAX_EDGE = 4096
const BUFFER_LIMIT = 500
const WATCHDOG_ALARM = 'watchdog'
const DOM_SCRIPT = 'content/dom-actions.js'

/** Error catalogue: code → retryable. Mirrors lib/protocol.js ERROR_CODES. */
const ERROR_CODES = {
  TAB_NOT_FOUND: false,
  TAB_NOT_SPECIFIED: false,
  TAB_DISCARDED: true,
  UNSUPPORTED_PAGE: false,
  ELEMENT_NOT_FOUND: true,
  ELEMENT_NOT_VISIBLE: true,
  ELEMENT_NOT_INTERACTABLE: true,
  FRAME_MISSING: true,
  PERMISSION_DENIED: false,
  DEBUGGER_ATTACH_FAILED: true,
  DEBUGGER_ALREADY_ATTACHED: false,
  CDP_DISABLED: false,
  CDP_DETACHED: true,
  CDP_TIMEOUT: true,
  ENGINE_UNSUPPORTED: false,
  GUARD_BLOCKED: false,
  UPLOAD_DENIED: false,
  PAYLOAD_TOO_LARGE: true,
  PORT_IN_USE: false,
  TIMEOUT: true,
  PROTOCOL_MISMATCH: false,
  SERVER_NOT_READY: true,
  BAD_REQUEST: false,
  INTERNAL: false,
}

/** Methods serialised per `${clientId}:${tabId}`; mirrors METHODS[].write. */
const WRITE_METHODS = new Set(['page.click', 'page.type', 'page.pressKey', 'page.scroll', 'page.select', 'page.upload', 'page.batch'])

// ------------------------------------------------------------------- state

const state = {
  socket: null,
  connecting: false,
  manualClose: false,
  backoff: BACKOFF_START_MS,
  retryTimer: null,
  pingTimer: null,
  pending: new Map(),
  lastTabId: null,
  sessionId: '',
  lastError: '',
  lastPongAt: 0,
  tabLocks: new Map(),
  idleTimers: new Map(),
  consoleBuf: new Map(),
  netBuf: new Map(),
  requestUrls: new Map(),
  held: new Set(),
  heldLoaded: false,
}

// --------------------------------------------------------------- utilities

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)))
const encoder = new TextEncoder()

/** Build a BridgeError-shaped body from the catalogue. */
function bridgeError(code, message = '', hint = '', retryable) {
  const known = Object.prototype.hasOwnProperty.call(ERROR_CODES, code) ? code : 'INTERNAL'
  const body = {
    code: known,
    message: String(message || known),
    retryable: typeof retryable === 'boolean' ? retryable : ERROR_CODES[known],
  }
  if (hint) body.hint = String(hint)
  return body
}

function utf8Bytes(text) {
  try {
    return encoder.encode(String(text)).length
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

function jsonBytes(value) {
  try {
    return utf8Bytes(JSON.stringify(value))
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

function clamp(value, min, max, fallback) {
  if (!Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.round(value)))
}

function browserName() {
  const ua = typeof navigator !== 'undefined' && navigator.userAgent ? navigator.userAgent : ''
  if (ua.includes('Edg/')) return 'edge'
  if (ua.includes('OPR/')) return 'opera'
  if (ua.includes('Brave')) return 'brave'
  return 'chrome'
}

function parsePairing(text) {
  const raw = String(text == null ? '' : text).trim()
  const match = /^([a-z0-9.-]+):(\d{1,5})#([0-9a-f]{64})$/i.exec(raw)
  if (!match) return null
  const port = Number(match[2])
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null
  return { host: match[1], port, token: match[3].toLowerCase() }
}

function maskPair(pair) {
  const raw = String(pair || '')
  const at = raw.indexOf('#')
  if (at < 0) return raw
  const token = raw.slice(at + 1)
  return `${raw.slice(0, at)}#${token.slice(0, 4)}…(${token.length})`
}

// ------------------------------------------------------------------ storage

async function getClientId() {
  try {
    const { clientId } = await chrome.storage.local.get('clientId')
    if (typeof clientId === 'string' && clientId.length >= 8) return clientId
  } catch {
    /* storage may be unavailable during a shutdown */
  }
  const id = crypto.randomUUID()
  try {
    await chrome.storage.local.set({ clientId: id })
  } catch {
    /* keep the in-memory id; it is regenerated on the next wake-up */
  }
  return id
}

async function readPair() {
  try {
    const { pair } = await chrome.storage.local.get('pair')
    return typeof pair === 'string' ? parsePairing(pair) : null
  } catch {
    return null
  }
}

async function currentCaps() {
  const caps = ['tabs', 'scripting', 'storage', 'alarms']
  try {
    if (await chrome.permissions.contains({ permissions: ['debugger'] })) caps.push('debugger')
  } catch {
    /* permissions API is always present in MV3; treat a throw as "no debugger" */
  }
  return caps
}

async function readAttachedTabs() {
  try {
    const { attachedTabs } = await chrome.storage.session.get('attachedTabs')
    return Array.isArray(attachedTabs) ? attachedTabs.filter((id) => Number.isInteger(id)) : []
  } catch {
    return []
  }
}

async function writeAttachedTabs(list) {
  const unique = Array.from(new Set(list.filter((id) => Number.isInteger(id))))
  try {
    await chrome.storage.session.set({ attachedTabs: unique })
  } catch {
    /* storage.session is best effort; getTargets() stays the source of truth */
  }
  return unique
}

async function ensureHeldLoaded() {
  if (state.heldLoaded) return
  try {
    const { heldTabs } = await chrome.storage.session.get('heldTabs')
    if (Array.isArray(heldTabs)) state.held = new Set(heldTabs.filter((id) => Number.isInteger(id)))
  } catch {
    /* ignore */
  }
  state.heldLoaded = true
}

async function persistHeld() {
  try {
    await chrome.storage.session.set({ heldTabs: Array.from(state.held) })
  } catch {
    /* ignore */
  }
}

/** Popup preference: attach with hold mode when the caller does not say. */
async function readHoldDefault() {
  try {
    const { holdDefault } = await chrome.storage.local.get('holdDefault')
    return holdDefault === true
  } catch {
    return false
  }
}

// ------------------------------------------------------------------ socket

function sendFrame(frame) {
  const ws = state.socket
  if (!ws || ws.readyState !== WebSocket.OPEN) return false
  try {
    ws.send(JSON.stringify(frame))
    return true
  } catch {
    return false
  }
}

function sendEvent(event, data) {
  return sendFrame({ type: 'event', event, data: data || {} })
}

function setLastError(message) {
  state.lastError = String(message || '')
}

async function connect(reason) {
  // Re-entrancy: the backoff timer, the watchdog alarm and a popup click can all
  // fire in the same tick, and two sockets would fight over one pairing.
  if (state.connecting) return
  const existing = state.socket
  if (existing && (existing.readyState === WebSocket.CONNECTING || existing.readyState === WebSocket.OPEN)) return
  state.manualClose = false
  state.connecting = true
  try {
    const pair = await readPair()
    if (!pair) {
      setLastError('no pairing string saved')
      return
    }
    const clientId = await getClientId()
    let ws
    try {
      ws = new WebSocket(`ws://${pair.host}:${pair.port}/`)
    } catch (e) {
      setLastError(`websocket construct failed: ${String((e && e.message) || e)}`)
      scheduleReconnect()
      return
    }
    state.socket = ws

    ws.onopen = async () => {
      state.backoff = BACKOFF_START_MS
      setLastError('')
      const capabilities = await currentCaps()
      sendFrame({
        type: 'hello',
        protocol: PROTOCOL_VERSION,
        token: pair.token,
        clientId,
        client: CLIENT_NAME,
        version: VERSION,
        browser: browserName(),
        capabilities,
      })
      startPing(ws)
    }

    ws.onmessage = (event) => {
      handleFrame(event && event.data)
    }

    ws.onerror = () => {
      // onclose always follows onerror for a failed connect; the reason is not
      // exposed to extensions, so the message stays generic on purpose.
      setLastError('websocket error (is the DSH server running?)')
    }

    ws.onclose = (event) => {
      const superseded = state.socket !== null && state.socket !== ws
      const manual = state.manualClose === true
      state.manualClose = false
      if (state.socket === ws) state.socket = null
      stopPing()
      state.sessionId = ''
      if (event && typeof event.code === 'number' && event.code !== 1000) {
        setLastError(`socket closed: ${event.code}${event.reason ? ` ${event.reason}` : ''}`)
      }
      // A socket replaced by a newer connect() must not schedule a second retry,
      // and a user-initiated disconnect must stay disconnected.
      if (superseded || manual) return
      scheduleReconnect()
    }
  } catch (e) {
    setLastError(String((e && e.message) || e))
    scheduleReconnect()
  } finally {
    state.connecting = false
  }
}

function scheduleReconnect() {
  if (state.retryTimer) {
    clearTimeout(state.retryTimer)
    state.retryTimer = null
  }
  const delay = state.backoff
  state.backoff = Math.min(state.backoff * 2, BACKOFF_MAX_MS)
  state.retryTimer = setTimeout(() => {
    state.retryTimer = null
    void connect('backoff')
  }, delay)
}

function startPing(ws) {
  stopPing()
  state.pingTimer = setInterval(() => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return
    try {
      ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }))
    } catch {
      /* onclose will schedule the reconnect */
    }
  }, PING_INTERVAL_MS)
}

function stopPing() {
  if (state.pingTimer) {
    clearInterval(state.pingTimer)
    state.pingTimer = null
  }
}

function forceDisconnect(reason) {
  if (state.retryTimer) {
    clearTimeout(state.retryTimer)
    state.retryTimer = null
  }
  stopPing()
  const ws = state.socket
  state.socket = null
  state.sessionId = ''
  state.manualClose = true
  if (ws) {
    try {
      ws.close(1000, reason || 'forced')
    } catch {
      /* already closed */
    }
  }
  state.backoff = BACKOFF_START_MS
  setLastError(reason || '')
}

// -------------------------------------------------------------- frame router

function handleFrame(raw) {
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

async function handleRequest(frame) {
  const startedAt = Date.now()
  const id = frame.id === undefined ? '' : frame.id
  const method = frame.method
  const params = frame.params && typeof frame.params === 'object' && !Array.isArray(frame.params) ? frame.params : {}

  if (typeof method !== 'string' || !Object.prototype.hasOwnProperty.call(HANDLERS, method)) {
    sendFrame({
      type: 'res',
      id,
      ok: false,
      error: bridgeError('BAD_REQUEST', `unknown method: ${String(method)}`, 'METHODS in lib/protocol.js lists the complete RPC surface.'),
    })
    return
  }

  const timeoutMs = Number.isFinite(frame.timeoutMs) && frame.timeoutMs > 0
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

function normalizeError(e, method) {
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

async function runHandler(method, params, frame) {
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

function withTabLock(key, task) {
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
async function runStep(method, params, frame, timeoutMs) {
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
  }
  const handler = HANDLERS[method]
  let timer = null
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(bridgeError('TIMEOUT', `${method} exceeded ${timeoutMs} ms inside page.batch`, 'Raise the step timeoutMs, or split the batch.'))
    }, Math.max(1, timeoutMs))
  })
  try {
    return await Promise.race([handler(ctx), timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

// -------------------------------------------------------------- tab routing

async function getTab(tabId) {
  try {
    return await chrome.tabs.get(tabId)
  } catch {
    return null
  }
}

async function resolveTabId(explicit) {
  if (Number.isInteger(explicit)) {
    const tab = await getTab(explicit)
    if (!tab) throw bridgeError('TAB_NOT_FOUND', `no tab with id ${explicit}`, 'Run tabs.list to pick a live tabId.')
    state.lastTabId = explicit
    return explicit
  }
  if (Number.isInteger(state.lastTabId)) {
    const remembered = await getTab(state.lastTabId)
    if (remembered) return state.lastTabId
    state.lastTabId = null
  }
  const active = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
  const tab = active && active[0]
  if (tab && Number.isInteger(tab.id)) {
    state.lastTabId = tab.id
    return tab.id
  }
  throw bridgeError(
    'TAB_NOT_SPECIFIED',
    'no tabId was given and no default tab could be resolved',
    'Pass tabId, or focus a normal page in the current window first.',
  )
}

const BLOCKED_SCHEMES = new Set([
  'chrome:',
  'chrome-untrusted:',
  'chrome-search:',
  'chrome-native:',
  'chrome-extension:',
  'edge:',
  'edge-untrusted:',
  'edge-extension:',
  'moz-extension:',
  'about:',
  'view-source:',
  'devtools:',
  'file:',
  'opera:',
  'brave:',
  'vivaldi:',
])

function classifyUrl(url) {
  const raw = String(url || '')
  if (!raw) return { ok: false, message: 'the tab has no URL yet', hint: 'Wait for the tab to finish loading, then retry.' }
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    return { ok: false, message: `unparseable url: ${raw.slice(0, 120)}`, hint: 'Wait for the navigation to settle.' }
  }
  if (BLOCKED_SCHEMES.has(parsed.protocol)) {
    return {
      ok: false,
      message: `${parsed.protocol} pages cannot be scripted`,
      hint: 'Open a normal http(s) page in that tab; chrome://, file:// and the extension gallery are off limits.',
    }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, message: `${parsed.protocol} is not an http(s) page`, hint: 'Only http(s) pages can be driven.' }
  }
  const host = parsed.hostname.toLowerCase()
  if (host === 'chromewebstore.google.com' || (host === 'chrome.google.com' && parsed.pathname.startsWith('/webstore'))) {
    return { ok: false, message: 'the Chrome Web Store cannot be scripted', hint: 'Chrome blocks every extension from injecting there.' }
  }
  if (host === 'microsoftedge.microsoft.com' && parsed.pathname.startsWith('/addons')) {
    return { ok: false, message: 'the Edge Add-ons store cannot be scripted', hint: 'Edge blocks every extension from injecting there.' }
  }
  return { ok: true }
}

async function assertInjectable(tabId) {
  const tab = await getTab(tabId)
  if (!tab) throw bridgeError('TAB_NOT_FOUND', `no tab with id ${tabId}`, 'Run tabs.list to pick a live tabId.')
  if (tab.discarded) {
    throw bridgeError('TAB_DISCARDED', 'the tab was discarded by Chrome', 'Call tabs.activate to reload it, then retry.')
  }
  const verdict = classifyUrl(tab.url || tab.pendingUrl || '')
  if (!verdict.ok) throw bridgeError('UNSUPPORTED_PAGE', verdict.message, verdict.hint)
  return tab
}

// ------------------------------------------------------------ in-page bridge

function dispatchInPage(method, params) {
  const dsh = globalThis.__DSH__
  if (!dsh || typeof dsh.dispatch !== 'function') {
    return { __error: { code: 'FRAME_MISSING', message: 'dom-actions.js did not install __DSH__', hint: 'Reload the tab and retry.', retryable: true } }
  }
  return dsh.dispatch(method, params)
}

function refToSelectorInPage(ref) {
  const dsh = globalThis.__DSH__
  if (!dsh || typeof dsh.refToSelector !== 'function') return null
  return dsh.refToSelector(ref)
}

function readyStateInPage() {
  return { readyState: document.readyState, timeOrigin: performance.timeOrigin, href: location.href }
}

function mapScriptError(e) {
  const message = String((e && e.message) || e || 'script injection failed')
  if (/No tab with id|Invalid tab ID/i.test(message)) return bridgeError('TAB_NOT_FOUND', message, 'Run tabs.list to pick a live tabId.')
  if (/Cannot access contents of|extensions gallery cannot be scripted|Cannot access a chrome|Missing host permission/i.test(message)) {
    return bridgeError('UNSUPPORTED_PAGE', message, 'This page refuses injection (chrome://, the Web Store, file://, or a site you removed access from).')
  }
  if (/Frame with ID .* was removed|The frame was removed|No frame with id|document is not ready|Extension context invalidated/i.test(message)) {
    return bridgeError('FRAME_MISSING', message, 'The page navigated mid-call; retry once it settles.')
  }
  return bridgeError('INTERNAL', message, 'Retry the call; if it repeats, reload the tab.')
}

async function ensureContentScript(tabId) {
  // UNVERIFIED: Q4 — whether re-running executeScript({files}) replaces or merges
  // globalThis.__DSH__ in the ISOLATED world. The file guards on
  // `__DSH__.version === 3`, so either behaviour keeps one instance alive.
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: [DOM_SCRIPT], world: 'ISOLATED' })
  } catch (e) {
    throw mapScriptError(e)
  }
}

async function runInPage(tabId, method, params) {
  await assertInjectable(tabId)
  await ensureContentScript(tabId)
  let results
  try {
    results = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'ISOLATED',
      func: dispatchInPage,
      args: [method, params || {}],
    })
  } catch (e) {
    throw mapScriptError(e)
  }
  const value = Array.isArray(results) && results[0] ? results[0].result : undefined
  if (value && typeof value === 'object' && value.__error) {
    const body = value.__error
    throw bridgeError(
      body.code,
      body.message,
      body.hint,
      typeof body.retryable === 'boolean' ? body.retryable : undefined,
    )
  }
  return value
}

/** page.wait survives a navigation: the frame is gone for a moment, then back. */
async function runWaitResilient(tabId, params) {
  const timeoutMs = clamp(params.timeoutMs, 0, 120_000, 10_000)
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      return await runInPage(tabId, 'page.wait', { ...params, timeoutMs: Math.max(0, deadline - Date.now()) })
    } catch (e) {
      const code = e && e.code
      if (code !== 'FRAME_MISSING') throw e
      if (Date.now() >= deadline) {
        throw bridgeError('TIMEOUT', `page.wait timed out after ${timeoutMs} ms`, 'The page kept navigating; wait for it to settle, then retry.')
      }
      await sleep(100)
    }
  }
}

async function refToSelector(tabId, ref) {
  let results
  try {
    results = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'ISOLATED',
      func: refToSelectorInPage,
      args: [ref],
    })
  } catch (e) {
    throw mapScriptError(e)
  }
  const selector = Array.isArray(results) && results[0] ? results[0].result : null
  if (typeof selector !== 'string' || !selector) {
    throw bridgeError('ELEMENT_NOT_FOUND', `ref ${ref} is not bound in this page`, 'Take a fresh page.snapshot; refs do not survive a navigation.')
  }
  return selector
}

// -------------------------------------------------------------------- CDP

function mapCdpError(message, method) {
  const text = String(message || 'debugger command failed')
  if (/No target with given id|No tab with id/i.test(text)) return bridgeError('TAB_NOT_FOUND', text, 'Run tabs.list to pick a live tabId.')
  if (/Another debugger|already attached/i.test(text)) {
    return bridgeError('DEBUGGER_ALREADY_ATTACHED', text, 'Close DevTools on that tab first.')
  }
  if (/Detached while handling command|Target closed|Session closed|Inspected target navigated/i.test(text)) {
    return bridgeError(
      'CDP_DETACHED',
      `${method}: ${text}`,
      'The document changed under the command. The call re-attaches and retries automatically; if it still fails, tabs.activate the tab and retry.',
    )
  }
  if (/Not attached|Debugger is not attached/i.test(text)) {
    return bridgeError('DEBUGGER_ATTACH_FAILED', text, 'Call debugger.attach again, then retry.')
  }
  if (/wasn't found|not found|Method not found/i.test(text)) {
    return bridgeError('CDP_DISABLED', `${method}: ${text}`, 'This browser does not expose that CDP domain.')
  }
  return bridgeError('INTERNAL', `${method}: ${text}`, 'Retry the call; if it repeats, detach and attach the debugger.')
}

function cdp(tabId, method, params, options = {}) {
  touchIdle(tabId)
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : CDP_COMMAND_TIMEOUT_MS
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = timeoutMs > 0
      ? setTimeout(() => {
        if (settled) return
        settled = true
        reject(bridgeError(
          'CDP_TIMEOUT',
          `${method} did not answer within ${timeoutMs} ms`,
          'The tab may be frozen or its renderer is being replaced. Activate it (tabs.activate) and retry.',
        ))
      }, timeoutMs)
      : null
    const settle = (fn, value) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      fn(value)
    }
    try {
      chrome.debugger.sendCommand({ tabId }, method, params || {}, (result) => {
        const lastError = chrome.runtime.lastError
        if (lastError) {
          settle(reject, mapCdpError(lastError.message, method))
          return
        }
        settle(resolve, result)
      })
    } catch (e) {
      settle(reject, mapCdpError(String((e && e.message) || e), method))
    }
  })
}

async function ensureDebugger(tabId) {
  await ensureHeldLoaded()
  let granted = false
  try {
    granted = await chrome.permissions.contains({ permissions: ['debugger'] })
  } catch {
    granted = false
  }
  if (!granted) {
    throw bridgeError(
      'CDP_DISABLED',
      'the debugger permission has not been granted',
      'Open the extension popup and press "授权 debugger", then retry.',
    )
  }

  let targets = []
  try {
    targets = await chrome.debugger.getTargets()
  } catch (e) {
    throw bridgeError('DEBUGGER_ATTACH_FAILED', String((e && e.message) || e), 'Reload the extension, then retry.')
  }
  const target = targets.find((entry) => entry.tabId === tabId)
  const attachedTabs = await readAttachedTabs()

  if (target && target.attached) {
    if (attachedTabs.includes(tabId)) {
      // Ours already: reuse it and push the idle deadline out.
      touchIdle(tabId)
      return
    }
    throw bridgeError(
      'DEBUGGER_ALREADY_ATTACHED',
      'another debugger (DevTools or a different extension) owns this tab',
      'Close DevTools on that tab, then retry.',
    )
  }

  try {
    await chrome.debugger.attach({ tabId }, DEBUGGER_PROTOCOL)
  } catch (e) {
    const message = String((e && e.message) || e)
    if (/Another debugger/i.test(message)) {
      throw bridgeError('DEBUGGER_ALREADY_ATTACHED', message, 'Close DevTools on that tab, then retry.')
    }
    throw bridgeError('DEBUGGER_ATTACH_FAILED', message, 'Retry once; if it repeats, reload the tab.')
  }

  await writeAttachedTabs([...attachedTabs, tabId])
  ensureBuffers(tabId)

  // UNVERIFIED: Q3 — whether an attached debugger keeps the service worker alive.
  // The code assumes it does not: onDetach is treated as a normal event and every
  // CDP call re-attaches lazily through ensureDebugger.

  // Start filling the console/network ring buffers right away: a domain enabled
  // later has already missed everything that happened before.
  for (const domain of ['Runtime.enable', 'Log.enable', 'Network.enable']) {
    try {
      await cdp(tabId, domain, {})
    } catch {
      /* one domain refusing must not fail the attach */
    }
  }
  touchIdle(tabId)
}

function touchIdle(tabId) {
  const timer = state.idleTimers.get(tabId)
  if (timer) {
    clearTimeout(timer)
    state.idleTimers.delete(tabId)
  }
  if (state.held.has(tabId)) return
  // UNVERIFIED: Q2 — whether the "正在调试此浏览器" banner disappears immediately on
  // an idle detach. The timer is 30 s so the banner is not permanent by accident.
  const handle = setTimeout(() => {
    state.idleTimers.delete(tabId)
    void detachDebugger(tabId, 'idle')
  }, DEBUGGER_IDLE_MS)
  state.idleTimers.set(tabId, handle)
}

function clearIdle(tabId) {
  const timer = state.idleTimers.get(tabId)
  if (timer) clearTimeout(timer)
  state.idleTimers.delete(tabId)
}

async function detachDebugger(tabId, reason) {
  clearIdle(tabId)
  try {
    await chrome.debugger.detach({ tabId })
  } catch {
    /* not attached any more: onDetach may have fired already */
  }
  const attachedTabs = await readAttachedTabs()
  await writeAttachedTabs(attachedTabs.filter((id) => id !== tabId))
  state.held.delete(tabId)
  await persistHeld()
  return { tabId, detached: true, reason: reason || 'explicit' }
}

/**
 * Drop our own bookkeeping for a tab whose CDP session the browser already tore
 * down. `chrome.debugger.getTargets()` can still report the tab as attached in
 * that window (the record and the reality disagree), and then every later
 * `ensureDebugger()` takes the "we already own it" path and sends commands into a
 * dead session — which is how a capture used to hang instead of failing.
 */
async function forgetDebugger(tabId) {
  clearIdle(tabId)
  try {
    await chrome.debugger.detach({ tabId })
  } catch {
    /* the session is gone already; the records are what need clearing */
  }
  const attachedTabs = await readAttachedTabs()
  await writeAttachedTabs(attachedTabs.filter((id) => id !== tabId))
  return { tabId }
}

/**
 * Run one CDP-backed operation, re-attaching and retrying when the session is
 * dropped mid-command.
 *
 * A navigation, a frozen renderer and a competing DevTools session all arrive as
 * "Detached while handling command" or as a command that never calls back. Those
 * are transient by nature, so the operation is worth running again — but only
 * after the stale attach is forgotten, otherwise the retry hits the same dead
 * session. Anything else is rethrown untouched.
 *
 * @param tabId - tab the operation targets.
 * @param run - `(attempt) => Promise`; receives the 1-based attempt number.
 * @param attempts - total tries, including the first.
 */
async function withReattach(tabId, run, attempts = CDP_RETRY_ATTEMPTS) {
  let lastError = null
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await run(attempt)
    } catch (e) {
      lastError = e
      const code = e && e.code
      const retryable = code === 'CDP_DETACHED' || code === 'CDP_TIMEOUT' || code === 'DEBUGGER_ATTACH_FAILED'
      if (!retryable || attempt === attempts) break
      await forgetDebugger(tabId)
      await sleep(80 * attempt)
      try {
        await ensureDebugger(tabId)
      } catch {
        /* the next attempt reports why attaching failed */
      }
    }
  }
  throw lastError
}

function ensureBuffers(tabId) {
  if (!state.consoleBuf.has(tabId)) state.consoleBuf.set(tabId, [])
  if (!state.netBuf.has(tabId)) state.netBuf.set(tabId, [])
}

function pushRing(map, tabId, entry) {
  let list = map.get(tabId)
  if (!list) {
    list = []
    map.set(tabId, list)
  }
  list.push(entry)
  if (list.length > BUFFER_LIMIT) list.splice(0, list.length - BUFFER_LIMIT)
}

function describeRemoteObject(object) {
  if (!object || typeof object !== 'object') return ''
  if (typeof object.value === 'string') return object.value
  if (object.value !== undefined) {
    try {
      return JSON.stringify(object.value)
    } catch {
      return String(object.value)
    }
  }
  if (typeof object.unserializableValue === 'string') return object.unserializableValue
  if (typeof object.description === 'string') return object.description
  return typeof object.type === 'string' ? object.type : ''
}

function normalizeTimestamp(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return Date.now()
  return n > 1e12 ? Math.round(n) : Math.round(n * 1000)
}

// --------------------------------------------------------------- handlers

const HANDLERS = {
  // ---------------------------------------------------------------- tabs
  'tabs.list': async () => {
    const tabs = await chrome.tabs.query({})
    return {
      tabs: tabs.map((tab) => ({
        tabId: tab.id,
        windowId: tab.windowId,
        // 1-based, matching what browser_switch_tab and the UIA engine use.
        index: Number.isInteger(tab.index) ? tab.index + 1 : null,
        url: tab.url || tab.pendingUrl || '',
        title: tab.title || '',
        active: tab.active === true,
        audible: tab.audible === true,
        status: tab.status || '',
        discarded: tab.discarded === true,
        pinned: tab.pinned === true,
        windowFocused: tab.active === true,
      })),
      count: tabs.length,
    }
  },

  'tabs.get': async (ctx) => {
    const tabId = await ctx.tabId()
    const tab = await getTab(tabId)
    if (!tab) throw bridgeError('TAB_NOT_FOUND', `no tab with id ${tabId}`, 'Run tabs.list to pick a live tabId.')
    return tab
  },

  'tabs.open': async (ctx) => {
    const url = String(ctx.params.url || '')
    // A blank tab is a legitimate staging ground; everything else must be http(s).
    if (url !== 'about:blank') {
      const verdict = classifyUrl(url)
      if (!verdict.ok) throw bridgeError('UNSUPPORTED_PAGE', verdict.message, verdict.hint)
    }
    const createInfo = { url, active: ctx.params.active !== false }
    if (Number.isInteger(ctx.params.windowId)) createInfo.windowId = ctx.params.windowId
    const tab = await chrome.tabs.create(createInfo)
    if (Number.isInteger(tab.id)) state.lastTabId = tab.id
    // Normalised on purpose. The raw `chrome.tabs.Tab` carries `id`, but every
    // other handler and the whole tool layer speak `tabId`; returning the raw
    // object made `browser_navigate {newTab:true}` answer "in tab ?" and left the
    // new tab out of the remembered state, so later calls hit the old tab.
    return {
      tabId: Number.isInteger(tab.id) ? tab.id : null,
      windowId: Number.isInteger(tab.windowId) ? tab.windowId : null,
      url: tab.url || tab.pendingUrl || url,
      title: tab.title || '',
      active: tab.active !== false,
    }
  },

  'tabs.activate': async (ctx) => {
    const tabId = await ctx.tabId()
    const tab = await chrome.tabs.update(tabId, { active: true })
    if (Number.isInteger(tab.windowId)) {
      try {
        await chrome.windows.update(tab.windowId, { focused: true })
      } catch {
        /* focusing a window is best effort: Chrome may refuse on a locked profile */
      }
    }
    return { tabId, active: true, windowId: tab.windowId }
  },

  'tabs.close': async (ctx) => {
    const tabId = await ctx.tabId()
    const tab = await getTab(tabId)
    if (!tab) throw bridgeError('TAB_NOT_FOUND', `no tab with id ${tabId}`, 'Run tabs.list to pick a live tabId.')
    if (ctx.params.allowClose === false) {
      throw bridgeError('GUARD_BLOCKED', 'closing was blocked because allowClose is false', 'Pass allowClose:true when the close is intentional.')
    }
    const siblings = await chrome.tabs.query({ windowId: tab.windowId })
    if (siblings.length <= 1 && ctx.params.allowClose !== true) {
      throw bridgeError(
        'GUARD_BLOCKED',
        'that is the last tab of its window',
        'Pass allowClose:true to close the window as well, or open another tab first.',
      )
    }
    await chrome.tabs.remove(tabId)
    if (state.lastTabId === tabId) state.lastTabId = null
    return { tabId, closed: true }
  },

  'tabs.reload': async (ctx) => {
    const tabId = await ctx.tabId()
    await chrome.tabs.reload(tabId, { bypassCache: ctx.params.bypassCache === true })
    return { tabId, reloaded: true, bypassCache: ctx.params.bypassCache === true }
  },

  'tabs.goBack': async (ctx) => {
    const tabId = await ctx.tabId()
    try {
      await chrome.tabs.goBack(tabId)
      return { tabId, navigated: true }
    } catch (e) {
      return { tabId, navigated: false, note: String((e && e.message) || e || 'no history entry') }
    }
  },

  'tabs.goForward': async (ctx) => {
    const tabId = await ctx.tabId()
    try {
      await chrome.tabs.goForward(tabId)
      return { tabId, navigated: true }
    } catch (e) {
      return { tabId, navigated: false, note: String((e && e.message) || e || 'no history entry') }
    }
  },

  // --------------------------------------------------------- navigation
  'page.navigate': async (ctx) => {
    const tabId = await ctx.tabId()
    const url = String(ctx.params.url || '')
    const verdict = classifyUrl(url)
    if (!verdict.ok) throw bridgeError('UNSUPPORTED_PAGE', verdict.message, verdict.hint)
    const waitUntil = typeof ctx.params.waitUntil === 'string' ? ctx.params.waitUntil : 'none'
    const timeoutMs = clamp(ctx.params.timeoutMs, 0, 120_000, DEFAULT_REQUEST_TIMEOUT_MS)
    const before = await getTab(tabId)
    const beforeUrl = (before && (before.url || before.pendingUrl)) || ''
    // Identity of the document on screen right now, so the readiness poll can
    // tell it apart from the one the navigation is about to install.
    const staleSample = waitUntil === 'none' ? null : await samplePage(tabId)
    const staleOrigin = staleSample ? staleSample.timeOrigin : undefined
    // Subscribe *before* awaiting the update. `chrome.tabs.update` resolves as
    // soon as the navigation is accepted, while the old document is still the
    // one in the tab — and already `complete`. Waiting on readyState alone
    // therefore sampled the previous page and reported its URL and title as the
    // result of this navigation.
    const started = watchNavigationStart(tabId, beforeUrl, Math.min(timeoutMs || NAV_START_GRACE_MS, NAV_START_GRACE_MS))
    await chrome.tabs.update(tabId, { url })
    state.lastTabId = tabId
    const navigation = await started
    if (waitUntil === 'none') return { tabId, url, navigated: true, waited: 'none', navigation }
    const readyState = await waitForReadyState(tabId, waitUntil, timeoutMs, staleOrigin)
    const tab = await getTab(tabId)
    return {
      tabId,
      // `pendingUrl` first: while a navigation is in flight it names the
      // destination, whereas `url` still names the page being left.
      url: (tab && (tab.pendingUrl || tab.url)) || url,
      title: (tab && tab.title) || '',
      readyState,
      waited: waitUntil,
      navigation,
    }
  },

  'page.wait': async (ctx) => {
    const tabId = await ctx.tabId()
    return runWaitResilient(tabId, ctx.params)
  },

  // ------------------------------------------------------------ reading
  'page.info': async (ctx) => runInPage(await ctx.tabId(), 'page.info', ctx.params),
  'page.text': async (ctx) => runInPage(await ctx.tabId(), 'page.text', ctx.params),
  'page.html': async (ctx) => runInPage(await ctx.tabId(), 'page.html', ctx.params),
  'page.snapshot': async (ctx) => runInPage(await ctx.tabId(), 'page.snapshot', ctx.params),
  'page.query': async (ctx) => runInPage(await ctx.tabId(), 'page.query', ctx.params),
  'page.meta': async (ctx) => runInPage(await ctx.tabId(), 'page.meta', ctx.params),

  // ------------------------------------------------------------- acting
  'page.click': async (ctx) => {
    const tabId = await ctx.tabId()
    if (ctx.params.trusted === true) return trustedClick(tabId, ctx.params)
    return runInPage(tabId, 'page.click', ctx.params)
  },

  'page.type': async (ctx) => {
    const tabId = await ctx.tabId()
    if (ctx.params.trusted === true) return trustedType(tabId, ctx.params)
    return runInPage(tabId, 'page.type', ctx.params)
  },

  'page.pressKey': async (ctx) => {
    const tabId = await ctx.tabId()
    if (ctx.params.trusted === true) return trustedKey(tabId, ctx.params)
    return runInPage(tabId, 'page.pressKey', ctx.params)
  },

  'page.scroll': async (ctx) => runInPage(await ctx.tabId(), 'page.scroll', ctx.params),
  'page.select': async (ctx) => runInPage(await ctx.tabId(), 'page.select', ctx.params),

  'page.upload': async (ctx) => {
    const tabId = await ctx.tabId()
    const files = Array.isArray(ctx.params.files) ? ctx.params.files.map(String) : []
    if (!files.length) throw bridgeError('BAD_REQUEST', 'page.upload needs at least one file path', 'Pass files: ["C:/path/to/input.png"].')
    await assertInjectable(tabId)
    let selector = typeof ctx.params.selector === 'string' ? ctx.params.selector : ''
    if (!selector && typeof ctx.params.ref === 'string' && ctx.params.ref) {
      selector = await refToSelector(tabId, ctx.params.ref)
    }
    if (!selector) throw bridgeError('BAD_REQUEST', 'page.upload needs selector or ref', 'Take page.snapshot, then pass the ref of the <input type="file">.')

    await ensureDebugger(tabId)
    const document_ = await cdp(tabId, 'DOM.getDocument', { depth: 0, pierce: false })
    const rootNodeId = document_ && document_.root ? document_.root.nodeId : 0
    if (!rootNodeId) throw bridgeError('INTERNAL', 'DOM.getDocument returned no root', 'Detach and attach the debugger, then retry.')
    const found = await cdp(tabId, 'DOM.querySelector', { nodeId: rootNodeId, selector })
    const nodeId = found && Number.isInteger(found.nodeId) ? found.nodeId : 0
    if (!nodeId) throw bridgeError('ELEMENT_NOT_FOUND', `selector matched nothing: ${selector}`, 'The element may be inside a closed shadow root, which CDP cannot reach either.')
    try {
      await cdp(tabId, 'DOM.setFileInputFiles', { nodeId, files })
    } catch (e) {
      const message = String((e && e.message) || e)
      if (/not a file input|is not a file/i.test(message)) {
        throw bridgeError('ELEMENT_NOT_INTERACTABLE', message, 'Pass the selector of an <input type="file">.')
      }
      throw e
    }
    return { uploaded: files.length, selector, files }
  },

  'page.batch': async (ctx) => {
    // A batch runs in the service worker, not in the page: a step may be any RPC
    // method (page.upload, page.cookies, page.runJs, tabs.goBack, debugger.*),
    // and none of those are reachable from the ISOLATED world.
    const steps = Array.isArray(ctx.params.steps) ? ctx.params.steps : []
    if (!steps.length) {
      throw bridgeError('BAD_REQUEST', 'page.batch needs a non-empty steps array', 'Each step is { method, params }.')
    }
    const stopOnError = ctx.params.stopOnError !== false
    const budgetMs = Number.isFinite(ctx.frame.timeoutMs) && ctx.frame.timeoutMs > 0
      ? clamp(ctx.frame.timeoutMs, 1, 600_000, DEFAULT_REQUEST_TIMEOUT_MS)
      : DEFAULT_REQUEST_TIMEOUT_MS
    const deadline = Date.now() + budgetMs

    const results = []
    let stopped = false
    for (let index = 0; index < steps.length; index += 1) {
      const step = steps[index] && typeof steps[index] === 'object' ? steps[index] : {}
      const method = typeof step.method === 'string' ? step.method : ''
      const stepParams = step.params && typeof step.params === 'object' && !Array.isArray(step.params) ? step.params : {}
      const startedAt = Date.now()
      const remaining = deadline - startedAt

      if (remaining <= 0) {
        results.push({
          n: index,
          method,
          ok: false,
          ms: 0,
          error: bridgeError('TIMEOUT', 'the batch budget ran out before this step', 'Raise timeoutMs, or split the batch into several calls.'),
        })
        stopped = true
        break
      }

      if (!Object.prototype.hasOwnProperty.call(HANDLERS, method) || method === 'page.batch') {
        const reason = method === 'page.batch' ? 'page.batch cannot be nested' : `unknown batch step method: ${method || '(missing)'}`
        results.push({
          n: index,
          method,
          ok: false,
          ms: Date.now() - startedAt,
          error: bridgeError('BAD_REQUEST', reason, 'METHODS in lib/protocol.js lists the complete set; flatten nested batches.'),
        })
        if (stopOnError) {
          stopped = true
          break
        }
        continue
      }

      // Each step gets its own timeoutMs when it has one, never more than what is
      // left of the batch budget.
      const stepBudget = Number.isFinite(step.timeoutMs) && step.timeoutMs > 0
        ? Math.min(remaining, clamp(step.timeoutMs, 1, 600_000, remaining))
        : remaining

      try {
        const result = await runStep(method, stepParams, ctx.frame, stepBudget)
        results.push({ n: index, method, ok: true, ms: Date.now() - startedAt, result: result === undefined ? null : result })
      } catch (e) {
        results.push({ n: index, method, ok: false, ms: Date.now() - startedAt, error: normalizeError(e, method) })
        if (stopOnError) {
          stopped = true
          break
        }
      }
    }

    return { steps: results, count: results.length, stopped, total: steps.length }
  },

  // ----------------------------------------------------------- sensitive
  'page.cookies': async (ctx) => {
    const tabId = await ctx.tabId()
    await ensureDebugger(tabId)
    const tab = await getTab(tabId)
    const urls = Array.isArray(ctx.params.urls) && ctx.params.urls.length
      ? ctx.params.urls.map(String)
      : [((tab && (tab.url || tab.pendingUrl)) || '').trim()].filter(Boolean)
    if (!urls.length) throw bridgeError('UNSUPPORTED_PAGE', 'the tab has no http(s) URL to read cookies for', 'Navigate the tab to a normal page first.')
    const result = await cdp(tabId, 'Network.getCookies', { urls })
    const cookies = Array.isArray(result && result.cookies) ? result.cookies : []
    return { cookies, count: cookies.length, urls }
  },

  'page.storage': async (ctx) => runInPage(await ctx.tabId(), 'page.storage', ctx.params),

  // -------------------------------------------------------- media / debug
  'page.screenshot': async (ctx) => {
    const tabId = await ctx.tabId()
    const format = ctx.params.format === 'png' ? 'png' : 'jpeg'
    const quality = clamp(ctx.params.quality, 1, 100, 70)
    const fullPage = ctx.params.fullPage === true
    // Plan §0: a screenshot is jpeg/quality 70 with a 4096 px longest edge by
    // default, which is what keeps a full-page capture under the 8 MB ceiling.
    const maxEdge = Number.isFinite(ctx.params.maxEdge)
      ? clamp(ctx.params.maxEdge, 64, 8192, SCREENSHOT_MAX_EDGE)
      : SCREENSHOT_MAX_EDGE
    const shot = fullPage ? await captureFullPage(tabId, format, quality) : await captureViewport(tabId, format, quality)
    const final = await applyMaxEdge(shot, maxEdge, format, quality)
    const notes = [fullPage ? 'captured through CDP with captureBeyondViewport' : 'captured from the visible viewport']
    if (final.scaled === true) notes.push(`downscaled to ${final.width}x${final.height} (maxEdge ${maxEdge})`)
    if (final.note) notes.push(final.note)
    return {
      format,
      width: final.width,
      height: final.height,
      bytes: final.bytes,
      dataUrl: final.dataUrl,
      fullPage,
      via: final.via,
      maxEdge,
      scaled: final.scaled === true,
      file: typeof ctx.params.file === 'string' ? ctx.params.file : null,
      note: notes.join('; '),
    }
  },

  'page.pixel': async (ctx) => runInPage(await ctx.tabId(), 'page.pixel', ctx.params),

  'page.runJs': async (ctx) => {
    const tabId = await ctx.tabId()
    await ensureDebugger(tabId)
    const code = String(ctx.params.code || '')
    if (!code) throw bridgeError('BAD_REQUEST', 'page.runJs needs code', 'Pass a JS expression or statement list.')
    const timeoutMs = clamp(ctx.params.timeoutMs, 0, 120_000, DEFAULT_REQUEST_TIMEOUT_MS)
    let evaluated
    try {
      evaluated = await cdp(tabId, 'Runtime.evaluate', {
        expression: code,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
        timeout: timeoutMs,
      })
    } catch (e) {
      if (e && e.code) throw e
      throw mapCdpError(String((e && e.message) || e), 'Runtime.evaluate')
    }
    const details = evaluated && evaluated.exceptionDetails ? evaluated.exceptionDetails : null
    const remote = evaluated && evaluated.result ? evaluated.result : {}
    const exception = details
      ? {
          text: String((details.exception && details.exception.description) || details.text || 'exception'),
          line: Number.isInteger(details.lineNumber) ? details.lineNumber : 0,
          column: Number.isInteger(details.columnNumber) ? details.columnNumber : 0,
        }
      : null
    let value = remote.value
    if (value === undefined && typeof remote.unserializableValue === 'string') value = remote.unserializableValue
    const packed = truncateRunJs(value)
    return {
      value: packed.value,
      type: remote.type || typeof value,
      truncated: packed.truncated,
      bytes: packed.bytes,
      json: packed.json === true,
      exception,
      note: packed.truncated ? `result truncated to ${RUN_JS_LIMIT_BYTES} bytes` : '',
    }
  },

  'page.consoleErrors': async (ctx) => {
    const tabId = await ctx.tabId()
    await ensureDebugger(tabId)
    return readBuffer('console', tabId, ctx.params)
  },

  'page.networkErrors': async (ctx) => {
    const tabId = await ctx.tabId()
    await ensureDebugger(tabId)
    return readBuffer('network', tabId, ctx.params)
  },

  'debugger.attach': async (ctx) => {
    const tabId = await ctx.tabId()
    await ensureHeldLoaded()
    // An explicit hold wins; otherwise the popup's persisted default applies.
    const hold = typeof ctx.params.hold === 'boolean' ? ctx.params.hold : await readHoldDefault()
    if (hold) state.held.add(tabId)
    else state.held.delete(tabId)
    await persistHeld()
    await assertInjectable(tabId)
    await ensureDebugger(tabId)
    return { tabId, attached: true, hold: state.held.has(tabId), protocol: DEBUGGER_PROTOCOL, idleDetachMs: DEBUGGER_IDLE_MS }
  },

  'debugger.status': async () => {
    await ensureHeldLoaded()
    let granted = false
    try {
      granted = await chrome.permissions.contains({ permissions: ['debugger'] })
    } catch {
      granted = false
    }
    const attachedTabs = await readAttachedTabs()
    let targets = []
    if (granted) {
      try {
        targets = await chrome.debugger.getTargets()
      } catch {
        targets = []
      }
    }
    return {
      permission: granted,
      protocol: DEBUGGER_PROTOCOL,
      attached: attachedTabs,
      held: Array.from(state.held),
      targets: targets
        .filter((entry) => entry.type === 'page' || entry.attached === true)
        .map((entry) => ({
          tabId: Number.isInteger(entry.tabId) ? entry.tabId : null,
          type: entry.type || '',
          url: entry.url || '',
          title: entry.title || '',
          attached: entry.attached === true,
          owned: Number.isInteger(entry.tabId) && attachedTabs.includes(entry.tabId),
        })),
    }
  },

  'debugger.detach': async (ctx) => {
    const tabId = await ctx.tabId()
    await ensureHeldLoaded()
    const targets = await chrome.debugger.getTargets().catch(() => [])
    const target = targets.find((entry) => entry.tabId === tabId)
    if (!target || target.attached !== true) {
      clearIdle(tabId)
      state.held.delete(tabId)
      await persistHeld()
      return { tabId, detached: false, note: 'the debugger was not attached to that tab' }
    }
    return detachDebugger(tabId, 'explicit')
  },
}

// --------------------------------------------------- screenshot / CDP bits

// UNVERIFIED: Q1 — whether captureVisibleTab returns the last painted frame for a
// window that is not focused. It photographs whatever is visible in the window, so
// calling it for an inactive tab silently returns another tab's pixels; it is only
// called when tab.active === true. Activation is never implicit here (plan §3.2.3
// bans foreground preemption): the caller decides, with tabs.activate.
async function captureViewport(tabId, format, quality) {
  const tab = await getTab(tabId)
  if (!tab) throw bridgeError('TAB_NOT_FOUND', `no tab with id ${tabId}`, 'Run tabs.list to pick a live tabId.')
  await assertInjectable(tabId)

  let captureError = null
  if (tab.active === true) {
    try {
      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format, quality })
      if (typeof dataUrl === 'string' && dataUrl.includes(',')) {
        return { dataUrl, via: 'captureVisibleTab', bytes: dataUrlBytes(dataUrl) }
      }
      captureError = bridgeError('INTERNAL', 'captureVisibleTab returned no image data', 'Activate the tab and retry, or use fullPage:true.')
    } catch (e) {
      // A minimized window, a fullscreen video or a closed window can refuse.
      captureError = bridgeError(
        'INTERNAL',
        `captureVisibleTab failed: ${String((e && e.message) || e)}`,
        'Activate the tab and retry, or use fullPage:true (CDP).',
      )
    }
  }

  // CDP never needs focus, so it covers the inactive-tab case.
  try {
    return await withReattach(tabId, async () => {
      await ensureDebugger(tabId)
      try {
        await cdp(tabId, 'Page.enable', {})
      } catch {
        /* captureScreenshot works without Page.enable on most builds */
      }
      const shot = await cdp(tabId, 'Page.captureScreenshot', { format, quality, fromSurface: true })
      const data = shot && typeof shot.data === 'string' ? shot.data : ''
      if (!data) {
        throw captureError || bridgeError('INTERNAL', 'Page.captureScreenshot returned no data', 'Retry once; if it repeats, reload the tab.')
      }
      return { dataUrl: `data:image/${format};base64,${data}`, via: 'cdp', bytes: Math.round((data.length * 3) / 4) }
    })
  } catch (e) {
    if (e && e.code === 'CDP_DISABLED') {
      throw bridgeError(
        'CDP_DISABLED',
        e.message,
        tab.active === true
          ? 'Grant the debugger permission in the extension popup, then retry.'
          : 'Activate the tab (tabs.activate) so captureVisibleTab can see it, or grant the debugger permission in the popup.',
      )
    }
    if (captureError) throw captureError
    throw e
  }
}

async function captureFullPage(tabId, format, quality) {
  await assertInjectable(tabId)
  await ensureDebugger(tabId)
  return withReattach(tabId, async () => {
    try {
      await cdp(tabId, 'Page.enable', {})
    } catch {
      /* ignore */
    }
    const shot = await cdp(tabId, 'Page.captureScreenshot', {
      format,
      quality,
      captureBeyondViewport: true,
      fromSurface: true,
    })
    const data = shot && typeof shot.data === 'string' ? shot.data : ''
    if (!data) throw bridgeError('INTERNAL', 'Page.captureScreenshot returned no data', 'Retry once; if it repeats, reload the tab.')
    return { dataUrl: `data:image/${format};base64,${data}`, via: 'cdp-fullpage', bytes: Math.round((data.length * 3) / 4) }
  })
}

function dataUrlBytes(dataUrl) {
  const comma = String(dataUrl || '').indexOf(',')
  if (comma < 0) return 0
  return Math.round(((dataUrl.length - comma - 1) * 3) / 4)
}

/** base64 → bytes without spreading a multi-megabyte array into String.fromCharCode. */
function dataUrlToBytes(dataUrl) {
  const text = String(dataUrl || '')
  const comma = text.indexOf(',')
  if (comma < 0) throw new Error('data URL has no payload')
  const binary = atob(text.slice(comma + 1))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/** bytes → base64, chunked so an 8 MB screenshot does not blow the argument limit. */
function bytesToBase64(bytes) {
  const chunk = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

/**
 * Downscale a captured image so its longest edge is at most `maxEdge`.
 *
 * UNVERIFIED: Q6 — OffscreenCanvas resize in an MV3 service worker. createImageBitmap
 * and OffscreenCanvas.convertToBlob are worker-scoped APIs, but a decode/encode that
 * fails on some build must never fail the call: the original data URL is returned
 * with a note instead.
 *
 * @param shot - `{ dataUrl, via, bytes }` from captureViewport/captureFullPage.
 * @returns `{ dataUrl, via, bytes, width, height, scaled, note? }`.
 */
async function applyMaxEdge(shot, maxEdge, format, quality) {
  const measured = imageSize(shot.dataUrl)
  const width = measured.width || 0
  const height = measured.height || 0
  const longest = Math.max(width, height)

  if (!Number.isFinite(maxEdge) || maxEdge <= 0) return { ...shot, width, height, scaled: false }
  if (longest === 0) {
    return { ...shot, width, height, scaled: false, note: 'maxEdge not applied: could not read the image size' }
  }
  if (longest <= maxEdge) return { ...shot, width, height, scaled: false }

  const ratio = maxEdge / longest
  const targetW = Math.max(1, Math.round(width * ratio))
  const targetH = Math.max(1, Math.round(height * ratio))
  let bitmap = null
  try {
    const source = new Blob([dataUrlToBytes(shot.dataUrl)], { type: `image/${format}` })
    bitmap = await createImageBitmap(source)
    const canvas = new OffscreenCanvas(targetW, targetH)
    const context2d = canvas.getContext('2d')
    if (!context2d) throw new Error('OffscreenCanvas has no 2d context')
    context2d.drawImage(bitmap, 0, 0, targetW, targetH)
    const blob = await canvas.convertToBlob({
      type: `image/${format}`,
      quality: Math.min(1, Math.max(0.01, quality / 100)),
    })
    const bytes = new Uint8Array(await blob.arrayBuffer())
    if (!bytes.length) throw new Error('convertToBlob produced no bytes')
    const mime = typeof blob.type === 'string' && blob.type ? blob.type : `image/${format}`
    return {
      dataUrl: `data:${mime};base64,${bytesToBase64(bytes)}`,
      via: shot.via,
      bytes: bytes.length,
      width: targetW,
      height: targetH,
      scaled: true,
    }
  } catch (e) {
    return {
      ...shot,
      width,
      height,
      scaled: false,
      note: `maxEdge not applied: ${String((e && e.message) || e)}`,
    }
  } finally {
    if (bitmap && typeof bitmap.close === 'function') {
      try {
        bitmap.close()
      } catch {
        /* closing is best effort */
      }
    }
  }
}

/** Minimal PNG/JPEG header reader; no image decoding, no dependency. */
function imageSize(dataUrl) {
  const text = String(dataUrl || '')
  const comma = text.indexOf(',')
  if (comma < 0) return { width: 0, height: 0 }
  const head = text.slice(comma + 1, comma + 1 + 96 * 1024)
  let bytes
  try {
    const binary = atob(head)
    bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  } catch {
    return { width: 0, height: 0 }
  }
  // PNG: IHDR width/height are big-endian at offsets 16 and 20.
  if (bytes.length > 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const width = ((bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19]) >>> 0
    const height = ((bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23]) >>> 0
    return { width, height }
  }
  // JPEG: walk the marker chain to the first SOFn frame header.
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1
        continue
      }
      const marker = bytes[offset + 1]
      const length = (bytes[offset + 2] << 8) | bytes[offset + 3]
      const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
      if (isSof) {
        const height = (bytes[offset + 5] << 8) | bytes[offset + 6]
        const width = (bytes[offset + 7] << 8) | bytes[offset + 8]
        return { width, height }
      }
      if (length <= 0) break
      offset += 2 + length
    }
  }
  return { width: 0, height: 0 }
}

function truncateRunJs(value) {
  if (value === undefined) return { value: undefined, truncated: false, bytes: 0 }
  const isString = typeof value === 'string'
  let text
  if (isString) text = value
  else {
    try {
      text = JSON.stringify(value)
    } catch {
      text = String(value)
    }
  }
  if (typeof text !== 'string') return { value, truncated: false, bytes: 0 }
  const bytes = utf8Bytes(text)
  if (bytes <= RUN_JS_LIMIT_BYTES) return { value, truncated: false, bytes }
  return { value: text.slice(0, RUN_JS_LIMIT_CHARS), truncated: true, bytes, json: !isString }
}

function readBuffer(kind, tabId, params) {
  const p = params || {}
  const limit = clamp(p.limit, 1, 1000, 100)
  const since = Number.isFinite(p.since) ? p.since : 0
  const list = kind === 'console' ? state.consoleBuf.get(tabId) || [] : state.netBuf.get(tabId) || []
  const filtered = list.filter((entry) => entry.ts >= since)
  const errors = filtered.slice(Math.max(0, filtered.length - limit))
  const result = {
    errors,
    count: errors.length,
    total: list.length,
    tabId,
    held: state.held.has(tabId),
  }
  if (!state.held.has(tabId)) {
    result.note = 'only events since attach; use debugger.attach({hold:true}) to capture'
  }
  return result
}

async function trustedClick(tabId, params) {
  await ensureDebugger(tabId)
  const point = await elementPoint(tabId, params)
  const button = params.button === 'right' ? 'right' : params.button === 'middle' ? 'middle' : 'left'
  const clickCount = clamp(params.count, 1, 3, 1)
  await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, button: 'none' })
  await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button, clickCount })
  await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button, clickCount })
  return { clicked: true, trusted: true, x: point.x, y: point.y, button, count: clickCount, selector: point.selector }
}

async function trustedType(tabId, params) {
  await ensureDebugger(tabId)
  const point = await elementPoint(tabId, params)
  await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 })
  await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 })
  if (params.clear === true) {
    await cdp(tabId, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65 })
    await cdp(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65 })
    await cdp(tabId, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 })
    await cdp(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 })
  }
  const text = String(params.text || '')
  if (text) await cdp(tabId, 'Input.insertText', { text })
  return { typed: text.length, chars: text.length, trusted: true, x: point.x, y: point.y, selector: point.selector }
}

async function trustedKey(tabId, params) {
  await ensureDebugger(tabId)
  const combo = parseKeyCombo(String(params.combo || ''))
  if (!combo) throw bridgeError('BAD_REQUEST', `cannot parse combo: ${String(params.combo || '')}`, 'Use "CTRL+SHIFT+I", "Enter" or "Escape".')
  if (params.ref || params.selector) {
    const point = await elementPoint(tabId, params)
    await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 })
    await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 })
  }
  const base = {
    key: combo.key,
    code: combo.code,
    windowsVirtualKeyCode: combo.keyCode,
    nativeVirtualKeyCode: combo.keyCode,
    modifiers: combo.modifiers,
  }
  await cdp(tabId, 'Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base })
  await cdp(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', ...base })
  return { combo: String(params.combo), key: combo.key, code: combo.code, trusted: true }
}

/** Centre of the target element in CSS pixels, resolved through the page. */
async function elementPoint(tabId, params) {
  if (!params.selector && !params.ref) {
    throw bridgeError(
      'BAD_REQUEST',
      'a trusted event needs selector or ref',
      'Trusted clicks go through CDP at the element centre, so the target must be addressable.',
    )
  }
  const located = await runInPage(tabId, 'page.query', {
    op: 'styles',
    selector: params.selector,
    ref: params.ref,
    props: ['display', 'visibility'],
  })
  if (!located || !located.rect || located.rect.w <= 0 || located.rect.h <= 0) {
    throw bridgeError('ELEMENT_NOT_VISIBLE', 'the target has no box to click', 'Scroll it into view first, then retry.')
  }
  return {
    x: Math.round(located.rect.x + located.rect.w / 2),
    y: Math.round(located.rect.y + located.rect.h / 2),
    selector: located.selector,
  }
}

const KEY_ALIASES = {
  enter: { key: 'Enter', code: 'Enter', keyCode: 13 },
  tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  pageup: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
}

function parseKeyCombo(combo) {
  const parts = String(combo || '')
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
  if (!parts.length) return null
  let modifiers = 0
  let keyPart = null
  for (const part of parts) {
    const lower = part.toLowerCase()
    if (lower === 'ctrl' || lower === 'control') modifiers |= 2
    else if (lower === 'shift') modifiers |= 8
    else if (lower === 'alt' || lower === 'option') modifiers |= 1
    else if (lower === 'meta' || lower === 'cmd' || lower === 'command') modifiers |= 4
    else keyPart = part
  }
  if (!keyPart) return null
  const named = KEY_ALIASES[keyPart.toLowerCase()]
  if (named) return { ...named, modifiers }
  if (/^[a-zA-Z]$/.test(keyPart)) {
    const upper = keyPart.toUpperCase()
    return { key: modifiers & 8 ? upper : upper.toLowerCase(), code: `Key${upper}`, keyCode: upper.charCodeAt(0), modifiers }
  }
  if (/^[0-9]$/.test(keyPart)) return { key: keyPart, code: `Digit${keyPart}`, keyCode: keyPart.charCodeAt(0), modifiers }
  return null
}

/**
 * How long `page.navigate` waits for the new navigation to become visible
 * before it trusts the current document. Same-document navigations (a hash
 * change) and instant cache hits never fire `status: 'loading'`, so this is a
 * grace period, not an error.
 */
const NAV_START_GRACE_MS = 4_000

/**
 * Resolve as soon as `tabId` starts a navigation away from `beforeUrl`.
 *
 * The listener must exist before `chrome.tabs.update` is awaited: the update
 * promise resolves before the new document commits, and a listener attached
 * afterwards misses the event entirely.
 *
 * @returns `'loading' | 'url' | 'timeout' | 'unavailable'`.
 */
function watchNavigationStart(tabId, beforeUrl, graceMs) {
  return new Promise((resolve) => {
    let settled = false
    let timer = null
    const finish = (reason) => {
      if (settled) return
      settled = true
      try { chrome.tabs.onUpdated.removeListener(onUpdated) } catch { /* worker torn down */ }
      if (timer) clearTimeout(timer)
      resolve(reason)
    }
    const onUpdated = (id, info, tab) => {
      if (id !== tabId) return
      if (info && info.status === 'loading') return finish('loading')
      const next = (info && info.url) || (tab && (tab.url || tab.pendingUrl)) || ''
      if (next && next !== beforeUrl) finish('url')
    }
    try {
      chrome.tabs.onUpdated.addListener(onUpdated)
    } catch {
      return finish('unavailable')
    }
    timer = setTimeout(() => finish('timeout'), Math.max(200, graceMs))
  })
}

/**
 * One scriptable sample of the tab's current document.
 *
 * `timeOrigin` identifies the document itself: the one being replaced keeps
 * answering `complete` while the new navigation commits, and only its origin
 * value tells the two apart (a URL comparison cannot — a reload keeps the URL).
 *
 * @returns `{ readyState, timeOrigin, href }`, or null when the tab is not
 * scriptable right now.
 */
async function samplePage(tabId) {
  try {
    const results = await chrome.scripting.executeScript({ target: { tabId }, world: 'ISOLATED', func: readyStateInPage })
    const sample = Array.isArray(results) && results[0] ? results[0].result : null
    if (!sample || typeof sample !== 'object') return null
    return sample
  } catch {
    return null
  }
}

/**
 * Poll until the tab reaches `waitUntil`.
 *
 * @param staleOrigin - `timeOrigin` of the document that was showing when the
 *   navigation started; samples from it are the *previous* page and are ignored.
 */
async function waitForReadyState(tabId, waitUntil, timeoutMs, staleOrigin) {
  const started = Date.now()
  for (;;) {
    const sample = await samplePage(tabId)
    if (sample) {
      const settled = waitUntil === 'domcontentloaded'
        ? sample.readyState !== 'loading'
        : sample.readyState === 'complete'
      const sameDocument = Number.isFinite(staleOrigin) && sample.timeOrigin === staleOrigin
      if (settled && !sameDocument) return sample.readyState
    }
    if (Date.now() - started >= timeoutMs) {
      throw bridgeError('TIMEOUT', `page.navigate did not reach ${waitUntil} within ${timeoutMs} ms`, 'Pass waitUntil:"none" and poll page.wait instead.')
    }
    await sleep(150)
  }
}

// -------------------------------------------------------------- lifecycle

async function ensureWatchdog() {
  try {
    const existing = await chrome.alarms.get(WATCHDOG_ALARM)
    if (existing) return
    await chrome.alarms.create(WATCHDOG_ALARM, { periodInMinutes: 1 })
  } catch (e) {
    setLastError(`alarm setup failed: ${String((e && e.message) || e)}`)
  }
}

let debuggerListenersBound = false

/**
 * Bind the debugger event listeners only when the namespace really exists.
 *
 * History: 2.0.x declared `debugger` under `optional_permissions`, so before the
 * grant the whole namespace was absent; touching `chrome.debugger.onEvent` at boot
 * threw inside registerListeners() and silently skipped every listener registered
 * after it — including runtime.onMessage, so the popup never got a reply.
 *
 * 2.2.0 declares `debugger` as a required permission, because Chromium refuses to
 * hand it out at runtime: `chrome.permissions.request({permissions:['debugger']})`
 * rejects with "Only permissions specified in the manifest may be requested" even
 * when the key is in `optional_permissions`. The guard stays anyway — it costs one
 * `typeof` check and keeps boot alive on any browser/profile where the namespace
 * is still missing.
 */
function bindDebuggerListeners() {
  const api = typeof chrome !== 'undefined' ? chrome.debugger : undefined
  if (debuggerListenersBound) return true
  if (!api || typeof api.onEvent?.addListener !== 'function' || typeof api.onDetach?.addListener !== 'function') return false
  api.onEvent.addListener((source, method, params) => {
    const tabId = source && Number.isInteger(source.tabId) ? source.tabId : null
      if (tabId === null) return
      ensureBuffers(tabId)
      if (method === 'Runtime.consoleAPICalled') {
        const args = Array.isArray(params && params.args) ? params.args : []
        pushRing(state.consoleBuf, tabId, {
          ts: normalizeTimestamp(params && params.timestamp),
          level: String((params && params.type) || 'log'),
          source: 'runtime',
          text: args.map(describeRemoteObject).join(' ').slice(0, 4000),
          url: '',
          line: 0,
        })
        return
      }
      if (method === 'Log.entryAdded') {
        const entry = (params && params.entry) || {}
        pushRing(state.consoleBuf, tabId, {
          ts: normalizeTimestamp(entry.timestamp),
          level: String(entry.level || 'info'),
          source: String(entry.source || 'log'),
          text: String(entry.text || '').slice(0, 4000),
          url: String(entry.url || ''),
          line: Number.isInteger(entry.lineNumber) ? entry.lineNumber : 0,
        })
        return
      }
      if (method === 'Network.requestWillBeSent') {
        const request = (params && params.request) || {}
        if (params && params.requestId) {
          state.requestUrls.set(params.requestId, { url: String(request.url || ''), method: String(request.method || 'GET') })
          if (state.requestUrls.size > BUFFER_LIMIT * 2) {
            const oldest = state.requestUrls.keys().next()
            if (!oldest.done) state.requestUrls.delete(oldest.value)
          }
        }
        return
      }
      if (method === 'Network.loadingFailed') {
        const known = (params && params.requestId && state.requestUrls.get(params.requestId)) || {}
        pushRing(state.netBuf, tabId, {
          ts: Date.now(),
          url: String(known.url || ''),
          method: String(known.method || ''),
          status: 0,
          type: String((params && params.type) || ''),
          errorText: String((params && (params.errorText || params.blockedReason)) || 'loadingFailed'),
        })
        return
      }
      if (method === 'Network.responseReceived') {
        const response = (params && params.response) || {}
        const status = Number(response.status) || 0
        if (status >= 400) {
          pushRing(state.netBuf, tabId, {
            ts: Date.now(),
            url: String(response.url || ''),
            method: String(((params && params.requestId && state.requestUrls.get(params.requestId)) || {}).method || ''),
            status,
            type: String((params && params.type) || ''),
            errorText: String(response.statusText || `HTTP ${status}`),
          })
        }
      }
    
  })
  api.onDetach.addListener((source, reason) => {
    const tabId = source && Number.isInteger(source.tabId) ? source.tabId : null
      if (tabId === null) return
      clearIdle(tabId)
      state.held.delete(tabId)
      void (async () => {
        const attachedTabs = await readAttachedTabs()
        await writeAttachedTabs(attachedTabs.filter((id) => id !== tabId))
        await persistHeld()
        sendEvent('debugger.detached', { tabId, reason: String(reason || 'unknown') })
      })()
  })
  debuggerListenersBound = true
  return true
}

function registerListeners() {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== WATCHDOG_ALARM) return
    void connect('watchdog')
  })

  for (const event of [chrome.permissions.onAdded, chrome.permissions.onRemoved]) {
    if (!event || typeof event.addListener !== 'function') continue
    event.addListener(() => {
      void (async () => {
        const capabilities = await currentCaps()
        sendEvent('capabilities.updated', { capabilities })
        if (capabilities.includes('debugger')) {
          bindDebuggerListeners()
          void connect('permissions')
        }
      })()
    })
  }

  bindDebuggerListeners()

  chrome.tabs.onRemoved.addListener((tabId, removeInfo) => {
    if (state.lastTabId === tabId) state.lastTabId = null
    clearIdle(tabId)
    state.held.delete(tabId)
    state.consoleBuf.delete(tabId)
    state.netBuf.delete(tabId)
    sendEvent('tab.closed', { tabId, windowId: removeInfo ? removeInfo.windowId : null, isWindowClosing: Boolean(removeInfo && removeInfo.isWindowClosing) })
  })

  chrome.runtime.onInstalled.addListener(() => {
    void ensureWatchdog()
    void connect('installed')
  })

  chrome.runtime.onStartup.addListener(() => {
    void connect('startup')
  })

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== 'object' || typeof message.type !== 'string') return false
    handlePopupMessage(message).then(sendResponse, (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }))
    return true
  })
}

// ------------------------------------------------------------------- popup

async function statusSnapshot() {
  await ensureHeldLoaded()
  const pair = await chrome.storage.local.get('pair').catch(() => ({}))
  const clientId = await getClientId()
  const attachedTabs = await readAttachedTabs()
  const ws = state.socket
  const wsState = !ws
    ? 'closed'
    : ws.readyState === WebSocket.OPEN
      ? 'open'
      : ws.readyState === WebSocket.CONNECTING
        ? 'connecting'
        : 'closed'
  return {
    ok: true,
    status: {
      connected: wsState === 'open' && Boolean(state.sessionId),
      wsState,
      sessionId: state.sessionId,
      pair: typeof pair.pair === 'string' ? pair.pair : '',
      pairMasked: typeof pair.pair === 'string' ? maskPair(pair.pair) : '',
      clientId,
      protocol: PROTOCOL_VERSION,
      client: CLIENT_NAME,
      version: VERSION,
      browser: browserName(),
      capabilities: await currentCaps(),
      attachedTabs,
      heldTabs: Array.from(state.held),
      holdDefault: await readHoldDefault(),
      backoffMs: state.backoff,
      pending: state.pending.size,
      lastError: state.lastError,
      lastPongAt: state.lastPongAt,
    },
  }
}

async function handlePopupMessage(message) {
  switch (message.type) {
    case 'status':
      return statusSnapshot()

    case 'savePair': {
      const raw = String(message.pair || '').trim()
      if (!raw) {
        await chrome.storage.local.remove('pair')
        forceDisconnect('pairing string cleared')
        return { ok: true, cleared: true }
      }
      const parsed = parsePairing(raw)
      if (!parsed) {
        return { ok: false, error: 'pairing string must look like 127.0.0.1:18765#<64 hex chars>' }
      }
      await chrome.storage.local.set({ pair: raw })
      forceDisconnect('')
      state.backoff = BACKOFF_START_MS
      void connect('pair-saved')
      return { ok: true, pair: maskPair(raw), host: parsed.host, port: parsed.port }
    }

    case 'reconnect': {
      forceDisconnect('')
      state.backoff = BACKOFF_START_MS
      await connect('popup')
      return statusSnapshot()
    }

    case 'forceDisconnect': {
      forceDisconnect('disconnected from the popup')
      return statusSnapshot()
    }

    case 'setHold': {
      await ensureHeldLoaded()
      const hold = message.hold === true
      const attachedTabs = await readAttachedTabs()
      if (hold) {
        for (const tabId of attachedTabs) state.held.add(tabId)
      } else {
        state.held.clear()
      }
      await persistHeld()
      try {
        await chrome.storage.local.set({ holdDefault: hold })
      } catch {
        /* the checkbox still applies to the current session */
      }
      for (const tabId of attachedTabs) touchIdle(tabId)
      return statusSnapshot()
    }

    case 'capabilities': {
      const capabilities = await currentCaps()
      sendEvent('capabilities.updated', { capabilities })
      return { ok: true, capabilities }
    }

    default:
      return { ok: false, error: `unknown popup message: ${message.type}` }
  }
}

// ------------------------------------------------------------------- boot

registerListeners()
void ensureWatchdog()
void ensureHeldLoaded().then(() => connect('boot'))
