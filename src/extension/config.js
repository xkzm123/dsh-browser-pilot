/**
 * Timing and size policy for the service worker.
 *
 * Everything here is extension-only. Anything both sides must agree on — the
 * protocol revision, the method table, the error codes — lives in
 * `lib/protocol.js` and is imported through `./protocol.js`.
 *
 * @module dsh-browser-pilot/extension/config
 */

/** How often an idle socket is pinged, keeping the MV3 worker awake while attached. */
export const PING_INTERVAL_MS = 20_000

/** First backoff delay after a failed connect. */
export const BACKOFF_START_MS = 1_000

/** Backoff ceiling. */
export const BACKOFF_MAX_MS = 30_000

/** An attached debugger is released after this much silence. */
export const DEBUGGER_IDLE_MS = 30_000

/**
 * One CDP command must answer inside this window.
 *
 * Without it a command that Chromium drops on the floor (a frozen renderer, a
 * debugger session closed mid-flight) never calls back, so the tool call hangs
 * until the caller's own timeout and the model learns nothing. Failing at 12 s
 * leaves room for the retry ladder in `cdp.js`.
 */
export const CDP_COMMAND_TIMEOUT_MS = 12_000

/** A detached CDP call is retried this many times after a fresh attach. */
export const CDP_RETRY_ATTEMPTS = 3

/** Chrome DevTools protocol version the extension speaks. */
export const DEBUGGER_PROTOCOL = '1.3'

/** `page.runJs` returns at most this much JSON. */
export const RUN_JS_LIMIT_BYTES = 200 * 1024

/** Character ceiling used when the byte ceiling is hit mid-string. */
export const RUN_JS_LIMIT_CHARS = 200 * 1024

/** Screenshots default to a 4096 px longest edge (never upscaled). */
export const SCREENSHOT_MAX_EDGE = 4096

/** Ring-buffer depth for console and network errors, per tab. */
export const BUFFER_LIMIT = 500

/** Alarm that rebuilds the socket after the worker is evicted. */
export const WATCHDOG_ALARM = 'watchdog'

/** In-page dispatcher injected into the ISOLATED world. */
export const DOM_SCRIPT = 'content/dom-actions.js'

/**
 * MAIN-world traffic collector injected into the page's own realm.
 *
 * A separate file rather than a `func`: hooks have to run once per document and
 * survive re-injection, and a classic script keeps that install guard in the
 * shipped artifact instead of in a serialised closure.
 */
export const CAPTURE_SCRIPT = 'content/capture-main.js'
