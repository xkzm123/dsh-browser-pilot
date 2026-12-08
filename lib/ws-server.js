/**
 * dsh-browser-pilot — loopback WebSocket server.
 *
 * One socket per browser profile. The server never listens on anything but
 * 127.0.0.1, accepts an upgrade only from a page whose `Origin` is exactly a
 * whitelisted extension id, and requires a `hello` carrying the shared token
 * within three seconds.
 *
 * The interesting part is not the socket, it is the bookkeeping: every request
 * has a timer, every client has a pending map, every write on a tab is
 * serialised through a per-`${clientId}:${tabId}` lock, and `dispose()` leaves
 * no socket, server or timer behind. A leaked timer keeps the Node event loop
 * alive, which in a plugin host means the process never exits.
 *
 * @module dsh-browser-pilot/ws-server
 */

import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import { WebSocketServer } from 'ws'
import {
  BridgeError,
  bridgeError,
  byteSize,
  DEFAULT_REQUEST_TIMEOUT_MS,
  decodeFrame,
  encodeFrame,
  HANDSHAKE_TIMEOUT_MS,
  isMethod,
  isWriteMethod,
  MAX_FRAME_BYTES,
  PROTOCOL_VERSION,
  requestFrame,
  SERVER_VERSION,
  SOFT_RESULT_BYTES,
  validateHello,
  validateParams,
} from './protocol.js'

/** Hosts that count as loopback for the `Host` header. */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])

/**
 * Whether the `Host` header names this server on loopback.
 *
 * This is the DNS-rebinding defence: a page on `evil.com` that resolves to
 * 127.0.0.1 still sends `Host: evil.com`, and that must not be served.
 */
export function hostOk(hostHeader, port) {
  if (typeof hostHeader !== 'string' || hostHeader === '') return false
  const match = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(hostHeader)
  if (!match) return false
  const host = match[1].toLowerCase()
  const parsedPort = match[2] === undefined ? 80 : Number(match[2])
  return LOOPBACK_HOSTS.has(host) && parsedPort === Number(port)
}

/**
 * Whether an `Origin` is one of the whitelisted extensions.
 *
 * Exact equality only: `chrome-extension://<id>` and nothing else. Edge is
 * Chromium, so its extension pages use the same scheme — there is no
 * `edge-extension://`.
 */
export function originOk(origin, allowedIds) {
  if (typeof origin !== 'string' || origin === '') return false
  if (!Array.isArray(allowedIds) || allowedIds.length === 0) return false
  return allowedIds.some((id) => typeof id === 'string' && id !== '' && origin === `chrome-extension://${id}`)
}

/**
 * Start the bridge server.
 *
 * @param cfg - `{ wsPort, token, allowedExtensionIds, requestTimeoutMs, allowTestOrigin }`.
 * @param ctx - host context; `ctx.logger` is used when present.
 * @returns server handle: `ready`, `port`, `call`, `status`, `pairing`, `dispose`, `events`.
 */
export function createWsServer(cfg, ctx = {}) {
  const log = ctx.logger ?? {}
  const requestTimeoutMs = Number.isFinite(cfg.requestTimeoutMs) ? cfg.requestTimeoutMs : DEFAULT_REQUEST_TIMEOUT_MS
  const handshakeTimeoutMs = Number.isFinite(cfg.handshakeTimeoutMs) ? cfg.handshakeTimeoutMs : HANDSHAKE_TIMEOUT_MS
  /** The token every handshake is checked against; rotation swaps it in place. */
  let currentToken = cfg.token
  /** clientId → connection record. */
  const clients = new Map()
  /** `${clientId}:${tabId}` → tail of the write chain. */
  const locks = new Map()
  /** Every timer this server owns, so dispose() can clear them all. */
  const timers = new Set()
  const events = new EventEmitter()
  let listening = false
  let actualPort = Number.isInteger(cfg.wsPort) ? cfg.wsPort : 0
  let closed = false
  // Declared before anything that can fail, so the error handler never touches
  // a binding in its temporal dead zone.
  /** @type {((info: { port: number, pairing: string }) => void) | null} */
  let readyResolve = null
  /** @type {((error: unknown) => void) | null} */
  let readyReject = null

  /**
   * A page served from this machine: the desktop window runs on the app's
   * `dsh-app://` custom scheme, the browser build on a loopback `http://` URL.
   *
   * The first form is not a guess: the Electron renderer is launched with
   * `--standard-schemes=dsh-app --secure-schemes=dsh-app --cors-schemes=dsh-app
   * --fetch-schemes=dsh-app`, so its `Origin` header is `dsh-app://…` and a
   * loopback-only check refused it. Both forms stay local: `dsh-app://` is
   * served by the desktop protocol handler, the HTTP form must name a loopback
   * host, and the Host check still blocks DNS rebinding.
   */
  const isTrustedOrigin = (origin) =>
    typeof origin === 'string' &&
    (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/.test(origin) || /^dsh-app:\/\/[a-z0-9.:-]*$/i.test(origin))

  /**
   * Loopback HTTP surface.
   *
   * `/pairing` lets the settings page read the pairing string without writing
   * config; `/rotate` rewrites the token; `/engine` switches the engine at
   * runtime. Only a page served from this machine may read them (any remote
   * origin is refused), and the Host check still blocks DNS rebinding.
   */
  async function handleHttp(req, res) {
    const requestUrl = new URL(req.url ?? '/', `http://127.0.0.1:${actualPort}`)
    const path = requestUrl.pathname
    const origin = req.headers.origin
    const trusted = typeof origin === 'string' && isTrustedOrigin(origin)
    // The settings page is cross-origin to this server, so every request the
    // browser sends is a CORS request and `POST /engine` JSON adds a preflight.
    const cors = trusted
      ? {
          'access-control-allow-origin': origin,
          'access-control-allow-methods': 'GET, POST, OPTIONS',
          'access-control-allow-headers': 'content-type',
          'access-control-max-age': '600',
          // Chrome asks this before a less-private page reaches loopback; answer
          // it so a future default flip cannot break the settings page.
          'access-control-allow-private-network': 'true',
          vary: 'Origin',
        }
      : {}
    // A preflight carries no path semantics and must be answered first; without
    // this the browser never sends the real POST and the page only sees
    // "Failed to fetch".
    if (req.method === 'OPTIONS') {
      if (typeof origin === 'string' && !trusted) {
        res.writeHead(403, { 'content-type': 'text/plain', connection: 'close' })
        res.end('forbidden origin')
        return
      }
      if (!hostOk(req.headers.host, actualPort)) {
        res.writeHead(403, { 'content-type': 'text/plain', connection: 'close' })
        res.end('forbidden host')
        return
      }
      res.writeHead(204, { ...cors, 'content-length': '0', connection: 'close' })
      res.end()
      return
    }
    const wantsJson = path === '/pairing' || path === '/status' || path === '/rotate' || path === '/engine'
    if (!wantsJson) {
      res.writeHead(404, { 'content-type': 'text/plain', connection: 'close' })
      res.end('not found')
      return
    }
    if (typeof origin === 'string' && !trusted) {
      res.writeHead(403, { 'content-type': 'text/plain', connection: 'close' })
      res.end('forbidden origin')
      return
    }
    if (!hostOk(req.headers.host, actualPort)) {
      res.writeHead(403, { 'content-type': 'text/plain', connection: 'close' })
      res.end('forbidden host')
      return
    }
    const headers = {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'close',
      ...cors,
    }
    const reply = (status, body) => {
      res.writeHead(status, headers)
      res.end(JSON.stringify(body))
    }
    const view = () => ({
      ok: true,
      pairing: pairing(),
      port: actualPort,
      protocol: PROTOCOL_VERSION,
      serverVersion: SERVER_VERSION,
      engine: typeof cfg.getEngine === 'function' ? cfg.getEngine() : undefined,
      connected: clients.size > 0,
      clients: [...clients.entries()].map(([id, entry]) => ({
        clientId: id,
        browser: entry.hello.browser,
        version: entry.hello.version,
        capabilities: [...entry.capabilities],
        connectedAt: entry.connectedAt,
      })),
    })
    const readBody = () =>
      new Promise((resolve) => {
        let body = ''
        let tooBig = false
        req.on('data', (chunk) => {
          body += chunk
          if (body.length > 4096) tooBig = true
        })
        req.on('end', () => resolve(tooBig ? null : body))
        req.on('error', () => resolve(null))
      })

    if ((path === '/pairing' || path === '/status') && req.method === 'GET') {
      reply(200, view())
      return
    }
    if (path === '/rotate' && req.method === 'POST') {
      if (typeof cfg.rotateToken !== 'function') {
        reply(501, { ok: false, error: 'rotation is not configured on this server' })
        return
      }
      let next
      try {
        next = cfg.rotateToken()
      } catch (error) {
        reply(500, { ok: false, error: `rotation failed: ${error?.message ?? error}` })
        return
      }
      if (typeof next !== 'string' || !/^[0-9a-f]{64}$/.test(next)) {
        reply(500, { ok: false, error: 'rotation produced an invalid token' })
        return
      }
      currentToken = next
      for (const entry of clients.values()) {
        failPending(entry, new BridgeError('SERVER_NOT_READY', 'the token was rotated; re-pair the extension', true))
        try {
          entry.socket.terminate()
        } catch {
          /* already gone */
        }
      }
      clients.clear()
      reply(200, view())
      return
    }
    if (path === '/engine' && req.method === 'POST') {
      if (typeof cfg.setEngine !== 'function') {
        reply(501, { ok: false, error: 'engine switching is not configured on this server' })
        return
      }
      const raw = await readBody()
      let wanted
      try {
        wanted = raw === null ? '' : (JSON.parse(raw || '{}').engine ?? '')
      } catch {
        reply(400, { ok: false, error: 'body must be JSON like {"engine":"auto"}' })
        return
      }
      try {
        cfg.setEngine(String(wanted))
      } catch (error) {
        reply(400, { ok: false, error: String(error?.message ?? error) })
        return
      }
      reply(200, view())
      return
    }
    reply(405, { ok: false, error: `method ${req.method} is not allowed on ${path}` })
  }

  const httpServer = createServer((req, res) => {
    void handleHttp(req, res)
  })

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES })

  const track = (timer) => {
    timers.add(timer)
    return timer
  }
  const untrack = (timer) => {
    timers.delete(timer)
    clearTimeout(timer)
  }

  /** Resolve which connection a call means. */
  function pickClient(clientId) {
    if (clientId) {
      const entry = clients.get(clientId)
      if (!entry)
        throw bridgeError(
          'SERVER_NOT_READY',
          `extension ${clientId} is not connected`,
          'Open the extension popup and check the connection.',
        )
      return { clientId, entry }
    }
    if (clients.size === 0) {
      throw bridgeError('SERVER_NOT_READY', 'no extension is connected', 'Load the extension and paste the pairing string.')
    }
    let best = null
    for (const [id, entry] of clients) {
      if (best === null || entry.lastSeen > best.entry.lastSeen) best = { clientId: id, entry }
    }
    return best
  }

  /** Reject every pending request of one connection. */
  function failPending(entry, error) {
    for (const [id, pending] of entry.pending) {
      untrack(pending.timer)
      pending.reject(error)
      entry.pending.delete(id)
    }
  }

  /** Run `task` after every earlier write on the same tab has settled. */
  function withLock(key, task) {
    const previous = locks.get(key) ?? Promise.resolve()
    const run = previous.then(task, task)
    // Keep the chain alive but never let a rejection poison the next writer.
    const tail = run.then(
      () => {},
      () => {},
    )
    locks.set(key, tail)
    tail.then(() => {
      if (locks.get(key) === tail) locks.delete(key)
    })
    return run
  }

  httpServer.on('error', (error) => {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    const friendly =
      code === 'EADDRINUSE'
        ? new BridgeError(
            'PORT_IN_USE',
            `127.0.0.1:${actualPort} is already in use`,
            false,
            'Change wsPort in the plugin settings; the extension must use the same port.',
          )
        : error
    if (code === 'EADDRINUSE') {
      log.error?.(`dsh-browser-pilot: PORT_IN_USE 127.0.0.1:${actualPort}`)
      readyReject?.(friendly)
    } else {
      log.error?.(`dsh-browser-pilot: ws server error: ${error?.message ?? error}`)
    }
    // Deliberately not named 'error': EventEmitter throws on an unhandled
    // 'error' event, and a busy port must not take the host process down.
    events.emit('server-error', friendly)
  })

  let warnedAnyExtension = false
  httpServer.on('upgrade', (req, socket, head) => {
    const host = req.headers.host
    const origin = req.headers.origin
    const testOrigin = typeof cfg.allowTestOrigin === 'string' ? cfg.allowTestOrigin : null
    const ids = Array.isArray(cfg.allowedExtensionIds) ? cfg.allowedExtensionIds.filter((id) => typeof id === 'string' && id !== '') : []
    // Empty whitelist: accept any well-formed extension origin, because the
    // manifest key (which fixes the id) is generated by whoever installs the
    // extension. The token still gates the handshake; the id whitelist is the
    // second lock and should be set once the id is known.
    const anyExtension = ids.length === 0 && typeof origin === 'string' && /^chrome-extension:\/\/[a-p]{32}$/.test(origin)
    if (anyExtension && !warnedAnyExtension) {
      warnedAnyExtension = true
      log.warn?.('dsh-browser-pilot: allowedExtensionIds is empty; accepting any chrome-extension:// origin (token still required)')
    }
    const originAccepted = anyExtension || originOk(origin, ids) || (testOrigin !== null && origin === testOrigin)
    if (!hostOk(host, actualPort) || !originAccepted) {
      // No JSON, no explanation: an unauthenticated peer learns nothing.
      log.warn?.(`dsh-browser-pilot: refused upgrade host=${host ?? '-'} origin=${origin ?? '-'}`)
      socket.destroy()
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req))
  })

  wss.on('connection', (ws) => {
    let authed = false
    let clientId = null
    const authTimer = track(
      setTimeout(() => {
        if (!authed) {
          try {
            ws.close(4001, 'Unauthorized')
          } catch {
            /* already closed */
          }
        }
      }, handshakeTimeoutMs),
    )

    // A peer that resets mid-frame must not take the server down with it.
    ws.on('error', (error) => {
      log.debug?.(`dsh-browser-pilot: socket error: ${error?.message ?? error}`)
    })

    ws.once('message', (raw) => {
      untrack(authTimer)
      const decoded = decodeFrame(raw)
      if (!decoded.ok) {
        try {
          ws.close(4002, 'BadFrame')
        } catch {
          /* already closed */
        }
        return
      }
      const verdict = validateHello(decoded.frame, { token: currentToken, protocol: PROTOCOL_VERSION })
      if (!verdict.ok) {
        try {
          ws.close(verdict.closeCode, verdict.reason)
        } catch {
          /* already closed */
        }
        return
      }
      const hello = verdict.hello
      // A reconnect for the same profile must retire the old socket first,
      // otherwise its pending requests hang until their own timeouts.
      const previous = clients.get(hello.clientId)
      if (previous) {
        failPending(
          previous,
          new BridgeError('SERVER_NOT_READY', 'superseded by a newer connection', true, 'Retry; the extension reconnected.'),
        )
        try {
          previous.socket.terminate()
        } catch {
          /* already gone */
        }
        clients.delete(hello.clientId)
      }
      authed = true
      clientId = hello.clientId
      const entry = {
        socket: ws,
        hello,
        capabilities: new Set(hello.capabilities),
        pending: new Map(),
        connectedAt: Date.now(),
        lastSeen: Date.now(),
        sessionId: randomUUID(),
      }
      clients.set(clientId, entry)
      ws.send(
        encodeFrame({
          type: 'hello_ack',
          protocol: PROTOCOL_VERSION,
          ok: true,
          serverVersion: SERVER_VERSION,
          sessionId: entry.sessionId,
        }),
      )
      events.emit('connect', { clientId, hello })

      ws.on('message', (data) => {
        const next = decodeFrame(data)
        if (!next.ok) {
          log.warn?.(`dsh-browser-pilot: dropped malformed frame from ${clientId}: ${next.reason}`)
          return
        }
        handleFrame(clientId, next.frame)
      })
    })

    ws.on('close', () => {
      untrack(authTimer)
      if (clientId && clients.get(clientId)?.socket === ws) {
        const entry = clients.get(clientId)
        failPending(entry, new BridgeError('SERVER_NOT_READY', 'the extension disconnected', true, 'Reload the extension and retry.'))
        clients.delete(clientId)
        events.emit('disconnect', { clientId })
      }
    })
  })

  /** Route one post-handshake frame from a client. */
  function handleFrame(id, frame) {
    const entry = clients.get(id)
    if (!entry) return
    entry.lastSeen = Date.now()
    if (frame.type === 'ping') {
      try {
        entry.socket.send(encodeFrame({ type: 'pong', ts: frame.ts ?? Date.now() }))
      } catch {
        /* closing */
      }
      return
    }
    if (frame.type === 'pong') return
    if (frame.type === 'event') {
      if (frame.event === 'capabilities.updated' && Array.isArray(frame.data?.capabilities)) {
        entry.capabilities = new Set(frame.data.capabilities)
      }
      events.emit('client-event', { clientId: id, event: frame.event, data: frame.data })
      return
    }
    if (frame.type !== 'res') {
      log.warn?.(`dsh-browser-pilot: ignoring frame type ${frame.type}`)
      return
    }
    const pending = entry.pending.get(frame.id)
    if (!pending) return
    untrack(pending.timer)
    entry.pending.delete(frame.id)
    if (frame.ok === true) {
      const result = frame.result
      if (byteSize(result) > SOFT_RESULT_BYTES) {
        pending.reject(
          new BridgeError(
            'PAYLOAD_TOO_LARGE',
            `result is larger than ${SOFT_RESULT_BYTES} bytes`,
            true,
            'Ask for less: lower limit, smaller maxChars, or a smaller screenshot.',
          ),
        )
        return
      }
      pending.resolve(result)
      return
    }
    pending.reject(BridgeError.from(frame.error))
  }

  /**
   * Send one request and wait for its answer.
   *
   * @param method - RPC method name from `protocol.js`.
   * @param params - validated parameters.
   * @param options - `{ clientId, tabId, timeoutMs }`.
   */
  function call(method, params = {}, options = {}) {
    if (closed) return Promise.reject(new BridgeError('SERVER_NOT_READY', 'the bridge server is shut down'))
    if (!isMethod(method)) {
      return Promise.reject(bridgeError('BAD_REQUEST', `unknown method ${method}`, 'Use a method from the documented list.'))
    }
    const violations = validateParams(method, params)
    if (violations.length > 0) {
      return Promise.reject(bridgeError('BAD_REQUEST', violations.join('; '), 'Fix the arguments and retry.'))
    }
    let target
    try {
      target = pickClient(options.clientId)
    } catch (error) {
      return Promise.reject(error)
    }
    const { clientId: id, entry } = target
    const tabId = Number.isInteger(options.tabId) ? options.tabId : Number.isInteger(params.tabId) ? params.tabId : undefined
    const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : requestTimeoutMs
    const key = tabId === undefined ? `${id}:*` : `${id}:${tabId}`

    const send = () =>
      new Promise((resolve, reject) => {
        const requestId = `req_${randomUUID()}`
        const timer = track(
          setTimeout(() => {
            if (!entry.pending.has(requestId)) return
            entry.pending.delete(requestId)
            try {
              entry.socket.send(encodeFrame({ type: 'cancel', id: requestId }))
            } catch {
              /* closing */
            }
            reject(
              new BridgeError(
                'TIMEOUT',
                `${method} did not answer within ${timeoutMs}ms`,
                true,
                'Retry, or raise timeoutMs for a slow page.',
              ),
            )
          }, timeoutMs),
        )
        entry.pending.set(requestId, { resolve, reject, timer, method, key })
        try {
          entry.socket.send(encodeFrame(requestFrame(requestId, method, params, { tabId, timeoutMs })))
        } catch (error) {
          untrack(timer)
          entry.pending.delete(requestId)
          reject(
            new BridgeError(
              'SERVER_NOT_READY',
              `could not send ${method}: ${error?.message ?? error}`,
              true,
              'The extension socket closed; retry after it reconnects.',
            ),
          )
        }
      })

    // Reads run concurrently; writes on one tab queue behind each other so two
    // clicks cannot interleave their focus changes.
    return isWriteMethod(method) ? withLock(key, send) : send()
  }

  /** Snapshot of the server for the settings page and the status tool. */
  function status() {
    return {
      running: listening && !closed,
      port: actualPort,
      protocol: PROTOCOL_VERSION,
      clients: [...clients.entries()].map(([id, entry]) => ({
        clientId: id,
        client: entry.hello.client,
        version: entry.hello.version,
        browser: entry.hello.browser,
        capabilities: [...entry.capabilities],
        connectedAt: entry.connectedAt,
        pending: entry.pending.size,
      })),
    }
  }

  /** The line a user pastes into the extension popup. */
  function pairing() {
    return `127.0.0.1:${actualPort}#${currentToken}`
  }

  /** @type {Promise<{ port: number, pairing: string }>} */
  const ready = new Promise((resolve, reject) => {
    readyResolve = resolve
    readyReject = reject
  })
  // A caller that never awaits `ready` must not see an unhandled rejection.
  ready.catch(() => {})

  httpServer.listen(actualPort, '127.0.0.1', () => {
    listening = true
    const address = httpServer.address()
    if (address && typeof address === 'object') actualPort = address.port
    readyResolve({ port: actualPort, pairing: pairing() })
  })

  return {
    ready,
    events,
    get port() {
      return actualPort
    },
    pairing,
    call,
    status,
    /** Wait until at least one extension is connected. */
    waitForClient(timeoutMs = 5_000) {
      const present = [...clients.keys()]
      if (present.length > 0) return Promise.resolve(present[0])
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          events.removeListener('connect', onConnect)
          reject(
            new BridgeError(
              'SERVER_NOT_READY',
              `no extension connected within ${timeoutMs}ms`,
              true,
              'Load the extension and paste the pairing string.',
            ),
          )
        }, timeoutMs)
        const onConnect = ({ clientId }) => {
          clearTimeout(timer)
          events.removeListener('connect', onConnect)
          resolve(clientId)
        }
        events.on('connect', onConnect)
      })
    },
    dispose() {
      if (closed) return
      closed = true
      listening = false
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
      for (const entry of clients.values()) {
        failPending(entry, new BridgeError('SERVER_NOT_READY', 'the bridge server is shutting down', true))
        try {
          entry.socket.terminate()
        } catch {
          /* already gone */
        }
      }
      clients.clear()
      locks.clear()
      try {
        wss.close()
      } catch {
        /* already closing */
      }
      try {
        httpServer.close()
      } catch {
        /* already closed */
      }
      // Node 18.2+: kill keep-alive sockets that would otherwise hold the loop open.
      try {
        httpServer.closeAllConnections?.()
      } catch {
        /* not available */
      }
      readyReject?.(new BridgeError('SERVER_NOT_READY', 'the bridge server was disposed'))
      events.removeAllListeners()
    },
  }
}

export default { createWsServer, hostOk, originOk }
