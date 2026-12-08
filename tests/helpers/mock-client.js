/**
 * Test helpers: a real WebSocket client that impersonates the extension.
 *
 * The server tests are only meaningful if they speak the same wire protocol the
 * extension does, so the mock reuses `lib/protocol.js` instead of hand-rolling
 * frames. It can answer immediately, answer late, answer out of order, or stay
 * silent — the three behaviours the server's bookkeeping has to survive.
 */

import WebSocket from 'ws'
import { CLIENT_NAME, PROTOCOL_VERSION } from '../../lib/protocol.js'
import { createWsServer } from '../../lib/ws-server.js'

/** Extension id used by every test; the server whitelists it. */
export const TEST_EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop'

/** Origin the whitelisted extension would send. */
export const TEST_ORIGIN = `chrome-extension://${TEST_EXTENSION_ID}`

/** 64 hex characters, the same shape the plugin generates. */
export const TEST_TOKEN = 'a1'.repeat(32)

/**
 * Start a server on an ephemeral port.
 *
 * @param overrides - config overrides.
 * @returns the server handle, already listening.
 */
export async function startServer(overrides = {}) {
  const server = createWsServer({
    wsPort: 0,
    token: TEST_TOKEN,
    allowedExtensionIds: [TEST_EXTENSION_ID],
    allowTestOrigin: TEST_ORIGIN,
    requestTimeoutMs: 400,
    handshakeTimeoutMs: 300,
    ...overrides,
  })
  const info = await server.ready
  return { server, port: info.port }
}

/**
 * Open a socket and complete the handshake.
 *
 * @param port - server port.
 * @param options - `{ clientId, token, protocol, origin, headers, capabilities }`.
 * @returns `{ ws, frames, send, close }` — `frames` collects everything received.
 */
export function openClient(port, options = {}) {
  const {
    clientId = `client-${Math.random().toString(16).slice(2, 10)}`,
    token = TEST_TOKEN,
    protocol = PROTOCOL_VERSION,
    origin = TEST_ORIGIN,
    headers = {},
    capabilities = ['tabs', 'scripting', 'debugger'],
    hello = true,
  } = options
  const ws = new WebSocket(`ws://127.0.0.1:${port}/`, { origin, headers })
  const frames = []
  const listeners = new Set()
  ws.on('message', (raw) => {
    const frame = JSON.parse(String(raw))
    frames.push(frame)
    for (const listener of listeners) listener(frame)
  })
  const opened = new Promise((resolve, reject) => {
    ws.once('open', resolve)
    ws.once('error', reject)
    ws.once('unexpected-response', (_req, res) => reject(new Error(`unexpected response ${res.statusCode}`)))
  })
  const closed = new Promise((resolve) => {
    ws.once('close', (code, reason) => resolve({ code, reason: String(reason) }))
  })
  const client = {
    ws,
    frames,
    clientId,
    closed,
    opened,
    send(frame) {
      ws.send(JSON.stringify(frame))
    },
    onFrame(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    /** Answer the first request matching `method`. */
    answer(method, result, { delayMs = 0, id } = {}) {
      const off = client.onFrame((frame) => {
        if (frame.type !== 'req') return
        if (id ? frame.id !== id : frame.method !== method) return
        off()
        const reply = { type: 'res', id: frame.id, ok: true, result }
        if (delayMs > 0)
          setTimeout(() => {
            try {
              ws.send(JSON.stringify(reply))
            } catch {
              /* closed */
            }
          }, delayMs)
        else ws.send(JSON.stringify(reply))
      })
      return off
    },
    /** Wait for one frame satisfying `predicate`. */
    waitFor(predicate, timeoutMs = 2000) {
      const existing = frames.find(predicate)
      if (existing) return Promise.resolve(existing)
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          off()
          reject(new Error('timed out waiting for a frame'))
        }, timeoutMs)
        const off = client.onFrame((frame) => {
          if (!predicate(frame)) return
          clearTimeout(timer)
          off()
          resolve(frame)
        })
      })
    },
  }
  if (hello) {
    opened
      .then(() => {
        client.send({
          type: 'hello',
          protocol,
          token,
          clientId,
          client: CLIENT_NAME,
          version: '2.0.0',
          browser: 'chrome',
          capabilities,
        })
      })
      .catch(() => {})
  }
  return client
}

/** Wait for a predicate to become true, polling on a short interval. */
export async function until(predicate, timeoutMs = 2000, label = 'condition') {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`timed out waiting for ${label}`)
}

/** Resolve to `{ code, reason }` when the socket closes. */
export function expectClose(ws, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('socket did not close')), timeoutMs)
    ws.once('close', (code, reason) => {
      clearTimeout(timer)
      resolve({ code, reason: String(reason) })
    })
  })
}
