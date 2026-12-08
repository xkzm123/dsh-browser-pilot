/**
 * The one WebSocket to the bridge server, and the reconnect ladder around it.
 *
 * Connection policy lives here and nowhere else: backoff, the ping that keeps
 * the MV3 worker alive, the hello handshake, and the rule that a replaced or
 * user-closed socket must not schedule another retry. Frames are handed to the
 * router through `setFrameHandler`, which the entry point installs — that keeps
 * this module and `router.js` free of an import cycle.
 *
 * @module dsh-browser-pilot/extension/socket
 */

import { BACKOFF_MAX_MS, BACKOFF_START_MS, PING_INTERVAL_MS } from './config.js'
import { CLIENT_NAME, PROTOCOL_VERSION } from './protocol.js'
import { state } from './state.js'
import { currentCaps, getClientId, readPair } from './storage.js'
import { browserName } from './util.js'
import { VERSION } from './version.js'

/**
 * The frame router lives in router.js; the entry point installs it here.
 *
 * @type {(raw: unknown) => void}
 */
let frameHandler = () => {}

export function setFrameHandler(handler) {
  frameHandler = typeof handler === 'function' ? handler : () => {}
}

function dispatchFrame(raw) {
  frameHandler(raw)
}

// ------------------------------------------------------------------ socket

export function sendFrame(frame) {
  const ws = state.socket
  if (!ws || ws.readyState !== WebSocket.OPEN) return false
  try {
    ws.send(JSON.stringify(frame))
    return true
  } catch {
    return false
  }
}

export function sendEvent(event, data) {
  return sendFrame({ type: 'event', event, data: data || {} })
}

export function setLastError(message) {
  state.lastError = String(message || '')
}

/**
 * Open the one socket, unless one is already opening or open.
 *
 * @param _reason - why the caller connected ('boot', 'watchdog', 'permissions',
 *   'popup', …). Informational only: every caller wants the same effect, and the
 *   failure paths below already name their own cause. The underscore keeps the
 *   argument at the call sites, where it documents intent, while
 *   `noUnusedParameters` stays on.
 */
export async function connect(_reason) {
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
      dispatchFrame(event && event.data)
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

export function scheduleReconnect() {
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

export function startPing(ws) {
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

export function stopPing() {
  if (state.pingTimer) {
    clearInterval(state.pingTimer)
    state.pingTimer = null
  }
}

export function forceDisconnect(reason) {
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
