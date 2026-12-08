/**
 * The popup's service-worker side: one status snapshot, one message switch.
 *
 * The popup holds no state of its own; it sends `{type: ...}` and renders what
 * comes back. `savePair` is the only mutation that can drop a live socket, so it
 * disconnects first and reconnects with the fresh pairing string.
 *
 * @module dsh-browser-pilot/extension/popup
 */

import { touchIdle } from './cdp.js'
import { BACKOFF_START_MS } from './config.js'
import { CLIENT_NAME, PROTOCOL_VERSION } from './protocol.js'
import { connect, forceDisconnect, sendEvent } from './socket.js'
import { state } from './state.js'
import { currentCaps, ensureHeldLoaded, getClientId, persistHeld, readAttachedTabs, readHoldDefault } from './storage.js'
import { browserName, maskPair, parsePairing } from './util.js'
import { VERSION } from './version.js'
// ------------------------------------------------------------------- popup

export async function statusSnapshot() {
  await ensureHeldLoaded()
  /** @type {{ pair?: string }} */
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

export async function handlePopupMessage(message) {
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
