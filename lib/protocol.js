/**
 * dsh-browser-pilot — wire protocol v3.
 *
 * One module owns every fact both sides must agree on: the frame shapes, the
 * error codes (and whether a caller may retry them), the RPC method table with
 * its parameter schema, and which methods need the debugger, a sensitive-read
 * acknowledgement, or a serialised write lock.
 *
 * The extension (`extension/`) and the server (`lib/ws-server.js`) both import
 * this file — a method that is not in {@link METHODS} cannot be called, and a
 * parameter that fails {@link validateParams} never reaches the browser.
 *
 * Nothing here touches the network or the filesystem, so it is safe to unit
 * test and safe to import from a service worker.
 *
 * @module dsh-browser-pilot/protocol
 */

import { VERSION } from './version.js'

/** Protocol revision. Bumping this rejects every extension built against the old one. */
export const PROTOCOL_VERSION = 3

/** Hard frame ceiling enforced by the WebSocket layer (`ws` closes with 1009). */
export const MAX_FRAME_BYTES = 16 * 1024 * 1024

/**
 * Soft ceiling for one result. A frame may legally reach 16 MB, but a result
 * that big is never useful to a model: it burns context and usually means the
 * caller asked for too much. Above this the call fails with PAYLOAD_TOO_LARGE.
 */
export const SOFT_RESULT_BYTES = 8 * 1024 * 1024

/** How long a fresh socket has to send a valid `hello`. */
export const HANDSHAKE_TIMEOUT_MS = 3_000

/** Default per-request budget when the caller does not pass one. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000

/** Client name the extension announces; a different name is still accepted. */
export const CLIENT_NAME = 'dsh-browser-pilot-mv3'

/**
 * Server version reported in `hello_ack` and `GET /status`.
 *
 * This is the *package* version, generated from package.json into
 * `lib/version.js` by `npm run build`. It used to be a hand-written `2.0.0` that
 * silently disagreed with package.json, manifest.json and the worker's `hello`.
 */
export const SERVER_VERSION = VERSION

/** WebSocket close codes used during the handshake. */
export const CLOSE_CODES = {
  UNAUTHORIZED: 4001,
  BAD_FRAME: 4002,
  PROTOCOL_MISMATCH: 4003,
}

/**
 * Error catalogue: code → retryable default.
 *
 * `retryable` is a property of the *code*, not of the message: a caller may
 * retry `TIMEOUT` blindly but must never retry `TAB_NOT_FOUND`, because the tab
 * is gone and the next attempt only costs a round trip.
 */
export const ERROR_CODES = {
  TAB_NOT_FOUND: { retryable: false },
  TAB_NOT_SPECIFIED: { retryable: false },
  TAB_DISCARDED: { retryable: true },
  UNSUPPORTED_PAGE: { retryable: false },
  ELEMENT_NOT_FOUND: { retryable: true },
  ELEMENT_NOT_VISIBLE: { retryable: true },
  ELEMENT_NOT_INTERACTABLE: { retryable: true },
  FRAME_MISSING: { retryable: true },
  PERMISSION_DENIED: { retryable: false },
  DEBUGGER_ATTACH_FAILED: { retryable: true },
  DEBUGGER_ALREADY_ATTACHED: { retryable: false },
  CDP_DISABLED: { retryable: false },
  CDP_DETACHED: { retryable: true },
  CDP_TIMEOUT: { retryable: true },
  ENGINE_UNSUPPORTED: { retryable: false },
  GUARD_BLOCKED: { retryable: false },
  UPLOAD_DENIED: { retryable: false },
  PAYLOAD_TOO_LARGE: { retryable: true },
  PORT_IN_USE: { retryable: false },
  TIMEOUT: { retryable: true },
  PROTOCOL_MISMATCH: { retryable: false },
  SERVER_NOT_READY: { retryable: true },
  BAD_REQUEST: { retryable: false },
  INTERNAL: { retryable: false },
}

/**
 * One failed call, in the shape the model reads.
 *
 * `hint` is the actionable half: it says what to do differently, which is the
 * only part a model can act on. `code` is stable and machine-readable so tests
 * and retry policy never parse prose.
 */
export class BridgeError extends Error {
  /**
   * @param code - key of {@link ERROR_CODES}.
   * @param message - human-readable detail; defaults to the code.
   * @param retryable - overrides the catalogue default when the cause is known.
   * @param hint - what to do next.
   */
  constructor(code, message = '', retryable, hint = '') {
    const known = ERROR_CODES[code]
    super(message || code)
    this.name = 'BridgeError'
    this.code = code in ERROR_CODES ? code : 'INTERNAL'
    this.retryable = retryable ?? known?.retryable ?? false
    this.hint = hint
  }

  /** The JSON body that travels in a `res` frame or a tool failure. */
  toJSON() {
    const body = { code: this.code, message: this.message, retryable: this.retryable }
    if (this.hint) body.hint = this.hint
    return body
  }

  /** Rebuild an error from a frame, keeping unknown codes as INTERNAL. */
  static from(payload) {
    const body = payload && typeof payload === 'object' ? payload : {}
    const code = typeof body.code === 'string' ? body.code : 'INTERNAL'
    return new BridgeError(
      code,
      typeof body.message === 'string' ? body.message : String(body.message ?? code),
      typeof body.retryable === 'boolean' ? body.retryable : undefined,
      typeof body.hint === 'string' ? body.hint : '',
    )
  }
}

/** Shorthand for `new BridgeError`. */
export function bridgeError(code, message = '', hint = '') {
  return new BridgeError(code, message, undefined, hint)
}

// ---------------------------------------------------------------- method table

/** Parameter kinds the validator understands. */
const K = {
  string: 'string',
  number: 'number',
  integer: 'integer',
  boolean: 'boolean',
  array: 'array',
  object: 'object',
}

/** One parameter declaration. `required` means the call fails without it. */
const p = (type, extra = {}) => ({ type, ...extra })

/**
 * Every RPC method, with the properties that drive policy.
 *
 * - `write`: serialised per `${clientId}:${tabId}` — two clicks on one tab must
 *   not interleave, but a read may run beside them.
 * - `cdp`: needs `chrome.debugger`. The extension attaches lazily; without the
 *   optional permission the call fails CDP_DISABLED instead of degrading.
 * - `sensitive`: reads credentials or page storage, needs `allowSensitive`.
 * - `params`: validated server-side before a frame is sent.
 */
export const METHODS = {
  // ---------------------------------------------------------------- tabs
  'tabs.list': { write: false, params: {} },
  'tabs.get': { write: false, params: { tabId: p(K.integer) } },
  'tabs.open': {
    write: false,
    params: { url: p(K.string, { required: true, maxLength: 8192 }), active: p(K.boolean), windowId: p(K.integer) },
  },
  'tabs.activate': { write: false, params: { tabId: p(K.integer) } },
  'tabs.close': { write: false, params: { tabId: p(K.integer), allowClose: p(K.boolean) } },
  'tabs.reload': { write: false, params: { tabId: p(K.integer), bypassCache: p(K.boolean) } },
  'tabs.goBack': { write: false, params: { tabId: p(K.integer) } },
  'tabs.goForward': { write: false, params: { tabId: p(K.integer) } },

  // ------------------------------------------------------- navigation / wait
  'page.navigate': {
    write: false,
    params: {
      url: p(K.string, { required: true, maxLength: 8192 }),
      waitUntil: p(K.string, { enum: ['none', 'load', 'domcontentloaded'] }),
      timeoutMs: p(K.integer, { min: 0, max: 120_000 }),
    },
  },
  'page.wait': {
    write: false,
    params: {
      selector: p(K.string, { maxLength: 4096 }),
      text: p(K.string, { maxLength: 4096 }),
      gone: p(K.boolean),
      urlMatch: p(K.string, { maxLength: 4096 }),
      readyState: p(K.string, { enum: ['loading', 'interactive', 'complete'] }),
      timeoutMs: p(K.integer, { min: 0, max: 120_000 }),
    },
  },

  // ---------------------------------------------------------------- reading
  'page.info': { write: false, params: {} },
  'page.text': {
    write: false,
    params: { selector: p(K.string, { maxLength: 4096 }), maxChars: p(K.integer, { min: 0 }) },
  },
  'page.html': {
    write: false,
    params: {
      selector: p(K.string, { maxLength: 4096 }),
      outer: p(K.boolean),
      maxChars: p(K.integer, { min: 0 }),
    },
  },
  'page.snapshot': {
    write: false,
    params: {
      type: p(K.string, { maxLength: 64 }),
      pattern: p(K.string, { maxLength: 1024 }),
      limit: p(K.integer, { min: 1, max: 5000 }),
      includeIframes: p(K.boolean),
      maxDepth: p(K.integer, { min: 1, max: 200 }),
    },
  },
  'page.query': {
    // Mostly reads, but the setText/setHtml/setAttr/removeAttr/setStyle/remove
    // ops edit the live DOM, so it takes the per-tab write lock like click.
    write: true,
    params: {
      op: p(K.string, {
        required: true,
        enum: [
          'items',
          'attrs',
          'query',
          'count',
          'text',
          'title',
          'url',
          'html',
          'links',
          'click',
          'fill',
          'submit',
          'setText',
          'setHtml',
          'setAttr',
          'removeAttr',
          'setStyle',
          'remove',
          'cookies',
          'storage',
          'meta',
          'scrollTo',
          'scrollBy',
          'elementAt',
          'styles',
        ],
      }),
      selector: p(K.string, { maxLength: 4096 }),
      text: p(K.string, { maxLength: 4096 }),
      attr: p(K.string, { maxLength: 256 }),
      prop: p(K.string, { maxLength: 256 }),
      value: p(K.string, { maxLength: 65536 }),
      name: p(K.string, { maxLength: 256 }),
      store: p(K.string, { enum: ['local', 'session'] }),
      limit: p(K.integer, { min: 1, max: 1000 }),
      x: p(K.number),
      y: p(K.number),
      depth: p(K.integer, { min: 0, max: 32 }),
      props: p(K.array, { of: 'string', maxItems: 64 }),
    },
  },
  'page.meta': { write: false, params: { name: p(K.string, { required: true, maxLength: 256 }) } },

  // ---------------------------------------------------------------- network
  /**
   * One request from the page's own context.
   *
   * `world` picks the JavaScript realm that calls `fetch`:
   *   - `'isolated'` (default) runs in the content script, which no page CSP
   *     `connect-src` can block, and DevTools still logs the request.
   *   - `'main'` runs in the page's realm through `chrome.scripting`, so the
   *     page's own interceptors and the capture collector see it, and DevTools
   *     attributes it to the page exactly as a script's own call would be.
   *
   * `sameOriginOnly` refuses a target whose origin differs from the tab's
   * before anything is sent: a cross-origin response without CORS headers is
   * unreadable from a page realm, and this plugin never bypasses that.
   */
  'page.fetch': {
    write: false,
    params: {
      url: p(K.string, { required: true, maxLength: 8192 }),
      method: p(K.string, { enum: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] }),
      headers: p(K.object),
      body: p(K.string, { maxLength: 1024 * 1024 }),
      credentials: p(K.string, { enum: ['include', 'omit'] }),
      noStore: p(K.boolean),
      redirect: p(K.string, { enum: ['follow', 'manual'] }),
      timeoutMs: p(K.integer, { min: 0, max: 120_000 }),
      bodyLimit: p(K.integer, { min: 0, max: 200_000 }),
      world: p(K.string, { enum: ['isolated', 'main'] }),
      sameOriginOnly: p(K.boolean),
    },
  },
  /**
   * Page traffic captured without the debugger.
   *
   * `start` injects the MAIN-world collector (and empties its ring), `read`
   * returns what it saw, `stop` pauses collection. Entries come from the
   * worker's per-tab buffer and fall back to the page's own ring, so a
   * restarted service worker does not report an empty capture.
   */
  'page.capture': {
    write: false,
    params: {
      action: p(K.string, { required: true, enum: ['start', 'read', 'stop'] }),
      since: p(K.integer, { min: 0 }),
      limit: p(K.integer, { min: 1, max: 1500 }),
    },
  },

  // --------------------------------------------------------------- acting
  'page.click': {
    write: true,
    params: {
      ref: p(K.string, { maxLength: 64 }),
      selector: p(K.string, { maxLength: 4096 }),
      text: p(K.string, { maxLength: 4096 }),
      exactly: p(K.boolean),
      button: p(K.string, { enum: ['left', 'right', 'middle'] }),
      count: p(K.integer, { min: 1, max: 3 }),
      trusted: p(K.boolean),
      timeoutMs: p(K.integer, { min: 0, max: 120_000 }),
    },
  },
  'page.type': {
    write: true,
    params: {
      ref: p(K.string, { maxLength: 64 }),
      selector: p(K.string, { maxLength: 4096 }),
      text: p(K.string, { required: true, maxLength: 65536 }),
      clear: p(K.boolean),
      trusted: p(K.boolean),
      delayMs: p(K.integer, { min: 0, max: 1000 }),
    },
  },
  'page.pressKey': {
    write: true,
    params: {
      ref: p(K.string, { maxLength: 64 }),
      selector: p(K.string, { maxLength: 4096 }),
      combo: p(K.string, { required: true, maxLength: 128 }),
      trusted: p(K.boolean),
    },
  },
  'page.scroll': {
    write: true,
    params: {
      ref: p(K.string, { maxLength: 64 }),
      selector: p(K.string, { maxLength: 4096 }),
      x: p(K.number),
      y: p(K.number),
      deltaX: p(K.number),
      deltaY: p(K.number),
      behavior: p(K.string, { enum: ['instant', 'smooth', 'auto'] }),
    },
  },
  'page.select': {
    write: true,
    params: {
      ref: p(K.string, { maxLength: 64 }),
      selector: p(K.string, { maxLength: 4096 }),
      value: p(K.string, { maxLength: 4096 }),
      label: p(K.string, { maxLength: 4096 }),
      index: p(K.integer, { min: 0 }),
    },
  },
  'page.upload': {
    write: true,
    cdp: true,
    params: {
      ref: p(K.string, { maxLength: 64 }),
      selector: p(K.string, { maxLength: 4096 }),
      files: p(K.array, { required: true, of: 'string', maxItems: 16 }),
    },
  },
  'page.batch': {
    write: true,
    params: {
      steps: p(K.array, { required: true, of: 'object', maxItems: 200 }),
      stopOnError: p(K.boolean),
    },
  },

  // -------------------------------------------------------------- sensitive
  'page.cookies': {
    write: false,
    cdp: true,
    sensitive: true,
    params: { urls: p(K.array, { of: 'string', maxItems: 32 }) },
  },
  'page.storage': {
    write: false,
    sensitive: true,
    params: {
      store: p(K.string, { enum: ['local', 'session'] }),
      op: p(K.string, { enum: ['get', 'set', 'remove', 'clear', 'keys'] }),
      key: p(K.string, { maxLength: 4096 }),
      value: p(K.string, { maxLength: 65536 }),
    },
  },

  // ----------------------------------------------------------- media / debug
  'page.screenshot': {
    write: false,
    params: {
      fullPage: p(K.boolean),
      format: p(K.string, { enum: ['png', 'jpeg'] }),
      quality: p(K.integer, { min: 1, max: 100 }),
      maxEdge: p(K.integer, { min: 64, max: 8192 }),
      file: p(K.string, { maxLength: 4096 }),
    },
  },
  'page.pixel': {
    write: false,
    params: {
      ref: p(K.string, { maxLength: 64 }),
      selector: p(K.string, { maxLength: 4096 }),
      props: p(K.array, { of: 'string', maxItems: 64 }),
    },
  },
  'page.runJs': {
    write: false,
    cdp: true,
    params: { code: p(K.string, { required: true, maxLength: 512 * 1024 }), timeoutMs: p(K.integer, { min: 0, max: 120_000 }) },
  },
  'page.consoleErrors': {
    write: false,
    cdp: true,
    params: { limit: p(K.integer, { min: 1, max: 1000 }), since: p(K.integer, { min: 0 }) },
  },
  'page.networkErrors': {
    write: false,
    cdp: true,
    params: { limit: p(K.integer, { min: 1, max: 1000 }), since: p(K.integer, { min: 0 }) },
  },
  'debugger.attach': { write: false, params: { tabId: p(K.integer), hold: p(K.boolean) } },
  'debugger.status': { write: false, params: {} },
  'debugger.detach': { write: false, params: { tabId: p(K.integer) } },
}

/** Every method name, in declaration order. */
export const METHOD_NAMES = Object.freeze(Object.keys(METHODS))

/** True when the method is declared. */
export function isMethod(name) {
  return typeof name === 'string' && Object.hasOwn(METHODS, name)
}

/** Whether two calls on one tab must run one after the other. */
export function isWriteMethod(name) {
  return METHODS[name]?.write === true
}

/** Whether the method needs `chrome.debugger` — attached before the call. */
export function needsCdp(name, params = {}) {
  if (METHODS[name]?.cdp === true) return true
  // A trusted click and a full-page shot also need CDP; a plain DOM click does not.
  if (name === 'page.click' && params.trusted === true) return true
  if (name === 'page.type' && params.trusted === true) return true
  if (name === 'page.pressKey' && params.trusted === true) return true
  if (name === 'page.screenshot' && params.fullPage === true) return true
  return false
}

/** Whether the method reads credentials or storage. */
export function needsSensitive(name) {
  return METHODS[name]?.sensitive === true
}

// ------------------------------------------------------------------ validation

/** Check one value against one parameter declaration. */
function checkValue(method, key, decl, value) {
  const where = `${method}.${key}`
  switch (decl.type) {
    case K.string:
      if (typeof value !== 'string') return `${where}: expected a string`
      if (decl.enum && !decl.enum.includes(value)) return `${where}: expected one of ${decl.enum.join(', ')}`
      if (decl.maxLength !== undefined && value.length > decl.maxLength) return `${where}: longer than ${decl.maxLength} characters`
      return null
    case K.number:
      if (typeof value !== 'number' || !Number.isFinite(value)) return `${where}: expected a finite number`
      return null
    case K.integer:
      if (typeof value !== 'number' || !Number.isInteger(value)) return `${where}: expected an integer`
      if (decl.min !== undefined && value < decl.min) return `${where}: expected >= ${decl.min}`
      if (decl.max !== undefined && value > decl.max) return `${where}: expected <= ${decl.max}`
      return null
    case K.boolean:
      return typeof value === 'boolean' ? null : `${where}: expected a boolean`
    case K.array: {
      if (!Array.isArray(value)) return `${where}: expected an array`
      if (decl.maxItems !== undefined && value.length > decl.maxItems) return `${where}: more than ${decl.maxItems} items`
      if (decl.of === 'string' && value.some((item) => typeof item !== 'string')) return `${where}: expected an array of strings`
      if (decl.of === 'object' && value.some((item) => item === null || typeof item !== 'object'))
        return `${where}: expected an array of objects`
      return null
    }
    case K.object:
      return value !== null && typeof value === 'object' ? null : `${where}: expected an object`
    default:
      return `${where}: unknown parameter kind ${decl.type}`
  }
}

/**
 * Validate a parameter object against the method table.
 *
 * Unknown parameters are rejected on purpose: a typo like `selctor` would
 * otherwise silently do nothing and read as "element not found".
 *
 * @param method - RPC method name.
 * @param params - caller-supplied parameters.
 * @returns one message per violation; empty means valid.
 */
export function validateParams(method, params) {
  const spec = METHODS[method]
  if (!spec) return [`unknown method ${method}`]
  if (params === undefined || params === null) params = {}
  if (typeof params !== 'object' || Array.isArray(params)) return [`${method}: params must be an object`]
  const violations = []
  for (const key of Object.keys(params)) {
    if (!Object.hasOwn(spec.params, key)) violations.push(`${method}.${key}: unknown parameter`)
  }
  for (const [key, decl] of Object.entries(spec.params)) {
    const value = params[key]
    if (value === undefined) {
      if (decl.required) violations.push(`${method}.${key}: required`)
      continue
    }
    const problem = checkValue(method, key, decl, value)
    if (problem) violations.push(problem)
  }
  return violations
}

// ---------------------------------------------------------------------- frames

/** Serialise one frame. */
export function encodeFrame(frame) {
  return JSON.stringify(frame)
}

/**
 * Parse one inbound frame.
 *
 * @returns `{ ok: true, frame }` or `{ ok: false, reason }`; a caller that gets
 *          `ok: false` closes the socket, it does not try to answer.
 */
export function decodeFrame(raw) {
  const text = typeof raw === 'string' ? raw : String(raw)
  let frame
  try {
    frame = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'frame is not JSON' }
  }
  if (!frame || typeof frame !== 'object' || Array.isArray(frame)) return { ok: false, reason: 'frame is not an object' }
  if (typeof frame.type !== 'string') return { ok: false, reason: 'frame has no type' }
  return { ok: true, frame }
}

/**
 * Validate the first frame of a connection.
 *
 * The order of checks is deliberate: token before protocol, so a wrong token
 * never learns which protocol revision the server speaks.
 *
 * @param frame - decoded frame.
 * @param options - `token`, `protocol`, `clientName`.
 * @returns `{ ok: true, hello }` or `{ ok: false, closeCode, reason, error }`.
 */
export function validateHello(frame, options) {
  const { token, protocol = PROTOCOL_VERSION } = options
  if (frame.type !== 'hello') {
    return {
      ok: false,
      closeCode: CLOSE_CODES.BAD_FRAME,
      reason: 'ExpectedHello',
      error: bridgeError('BAD_REQUEST', 'first frame must be hello'),
    }
  }
  if (typeof frame.token !== 'string' || frame.token !== token) {
    return { ok: false, closeCode: CLOSE_CODES.UNAUTHORIZED, reason: 'Unauthorized', error: bridgeError('BAD_REQUEST', 'token mismatch') }
  }
  if (frame.protocol !== protocol) {
    return {
      ok: false,
      closeCode: CLOSE_CODES.PROTOCOL_MISMATCH,
      reason: 'ProtocolMismatch',
      error: bridgeError(
        'PROTOCOL_MISMATCH',
        `extension speaks protocol ${frame.protocol}, server speaks ${protocol}`,
        'Reload the extension after updating the plugin.',
      ),
    }
  }
  if (typeof frame.clientId !== 'string' || frame.clientId.length < 8) {
    return {
      ok: false,
      closeCode: CLOSE_CODES.BAD_FRAME,
      reason: 'BadClientId',
      error: bridgeError('BAD_REQUEST', 'clientId must be a string'),
    }
  }
  return {
    ok: true,
    hello: {
      protocol: frame.protocol,
      token: frame.token,
      clientId: frame.clientId,
      client: typeof frame.client === 'string' ? frame.client : 'unknown',
      version: typeof frame.version === 'string' ? frame.version : '0.0.0',
      browser: typeof frame.browser === 'string' ? frame.browser : 'unknown',
      capabilities: Array.isArray(frame.capabilities) ? frame.capabilities.filter((c) => typeof c === 'string') : [],
    },
  }
}

/** A request frame, as the server writes it. */
export function requestFrame(id, method, params, options = {}) {
  const frame = { type: 'req', id, method, params: params ?? {} }
  if (Number.isInteger(options.tabId)) frame.tabId = options.tabId
  if (Number.isInteger(options.timeoutMs)) frame.timeoutMs = options.timeoutMs
  return frame
}

/** A successful answer, as the extension writes it. */
export function resultFrame(id, result, ms) {
  const frame = { type: 'res', id, ok: true, result }
  if (Number.isInteger(ms)) frame.ms = ms
  return frame
}

/** A failed answer, as the extension writes it. */
export function errorFrame(id, error) {
  const body = error instanceof BridgeError ? error.toJSON() : BridgeError.from(error).toJSON()
  return { type: 'res', id, ok: false, error: body }
}

/** Rough byte size of a result, for the soft ceiling. */
export function byteSize(value) {
  try {
    return Buffer.byteLength(JSON.stringify(value), 'utf8')
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

/**
 * Engine capability matrix (plan §3.4.2).
 *
 * `uia` is a *subset*: a method it cannot do fails with ENGINE_UNSUPPORTED and
 * a hint that names the engine that can. It is never silently emulated, because
 * an emulation that half-works costs more than an honest refusal.
 */
export const ENGINE_SUPPORT = {
  extension: new Set(['*']),
  uia: new Set([
    'tabs.list',
    'tabs.get',
    'tabs.activate',
    'tabs.close',
    'tabs.reload',
    'page.navigate',
    'page.info',
    'page.text',
    'page.snapshot',
    'page.click',
    'page.type',
    'page.pressKey',
    'page.scroll',
    'page.wait',
    'page.screenshot',
    'page.batch',
  ]),
}

/**
 * Refuse a method the selected engine cannot do.
 *
 * @param engine - `'extension' | 'uia'`.
 * @param method - RPC method name.
 */
export function assertEngineSupport(engine, method) {
  const support = ENGINE_SUPPORT[engine]
  if (!support) throw bridgeError('ENGINE_UNSUPPORTED', `unknown engine '${engine}'`, "Set engine to 'extension' or 'uia'.")
  if (support.has('*') || support.has(method)) return
  throw bridgeError(
    'ENGINE_UNSUPPORTED',
    `${method} is not available with engine:'${engine}'`,
    "Use engine:'extension', or pick an operation the UIA fallback can do.",
  )
}

/** Parsed pairing string: `127.0.0.1:18765#<64 hex chars>`. */
export function parsePairing(text) {
  const raw = String(text ?? '').trim()
  const match = /^([a-z0-9.-]+):(\d{1,5})#([0-9a-f]{64})$/i.exec(raw)
  if (!match) return null
  const port = Number(match[2])
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null
  return { host: match[1], port, token: match[3].toLowerCase() }
}

/** Build the one-line pairing string shown in the settings page and the log. */
export function formatPairing(host, port, token) {
  return `${host}:${port}#${token}`
}

export default {
  PROTOCOL_VERSION,
  MAX_FRAME_BYTES,
  SOFT_RESULT_BYTES,
  METHODS,
  METHOD_NAMES,
  ERROR_CODES,
  ENGINE_SUPPORT,
  BridgeError,
  bridgeError,
  validateParams,
  validateHello,
  decodeFrame,
  encodeFrame,
  isMethod,
  isWriteMethod,
  needsCdp,
  needsSensitive,
  assertEngineSupport,
  parsePairing,
  formatPairing,
}
