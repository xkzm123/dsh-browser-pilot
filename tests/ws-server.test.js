/**
 * WebSocket server tests: handshake, routing, timeouts, locks, teardown.
 *
 * Every case runs against a real socket on an ephemeral loopback port, because
 * the failures worth catching here (a pending map that never drains, a lock
 * that leaks, a server that keeps the event loop alive) only appear with a real
 * connection.
 */

import assert from 'node:assert/strict'
import http from 'node:http'
import { describe, it } from 'node:test'
import { expectClose, openClient, startServer, TEST_ORIGIN, TEST_TOKEN, until } from './helpers/mock-client.js'

describe('handshake', () => {
  it('answers hello with hello_ack', async (t) => {
    const { server, port } = await startServer()
    t.after(() => server.dispose())
    const client = openClient(port)
    const ack = await client.waitFor((frame) => frame.type === 'hello_ack')
    assert.equal(ack.ok, true)
    assert.equal(ack.protocol, 3)
    assert.ok(typeof ack.sessionId === 'string')
    client.ws.close()
  })

  it('closes 4001 on a wrong token', async (t) => {
    const { server, port } = await startServer()
    t.after(() => server.dispose())
    const client = openClient(port, { token: 'b'.repeat(64) })
    const closed = await expectClose(client.ws)
    assert.equal(closed.code, 4001)
    assert.equal(server.status().clients.length, 0)
  })

  it('closes 4003 on a protocol mismatch', async (t) => {
    const { server, port } = await startServer()
    t.after(() => server.dispose())
    const client = openClient(port, { protocol: 2 })
    const closed = await expectClose(client.ws)
    assert.equal(closed.code, 4003)
  })

  it('closes 4001 when no hello arrives in time', async (t) => {
    const { server, port } = await startServer({ handshakeTimeoutMs: 120 })
    t.after(() => server.dispose())
    const client = openClient(port, { hello: false })
    const closed = await expectClose(client.ws)
    assert.equal(closed.code, 4001)
  })

  it('destroys an upgrade from a foreign origin', async (t) => {
    const { server, port } = await startServer()
    t.after(() => server.dispose())
    const client = openClient(port, { origin: 'https://evil.example' })
    await assert.rejects(client.opened, /unexpected|socket hang up|ECONNRESET|closed/i)
    assert.equal(server.status().clients.length, 0)
  })

  it('destroys an upgrade whose Host is not loopback', async (t) => {
    const { server, port } = await startServer()
    t.after(() => server.dispose())
    const client = openClient(port, { headers: { host: 'evil.example' } })
    await assert.rejects(client.opened, /unexpected|socket hang up|ECONNRESET|closed/i)
  })

  it('accepts a second whitelisted extension id', async (t) => {
    const { server, port } = await startServer({
      allowedExtensionIds: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'],
    })
    t.after(() => server.dispose())
    const client = openClient(port, { origin: 'chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' })
    const ack = await client.waitFor((frame) => frame.type === 'hello_ack')
    assert.equal(ack.ok, true)
    client.ws.close()
  })

  it('accepts any well-formed extension origin while the whitelist is empty', async (t) => {
    const { server, port } = await startServer({ allowedExtensionIds: [] })
    t.after(() => server.dispose())
    const client = openClient(port, { origin: 'chrome-extension://pppppppppppppppppppppppppppppppp' })
    const ack = await client.waitFor((frame) => frame.type === 'hello_ack')
    assert.equal(ack.ok, true)
    client.ws.close()
  })

  it('still refuses a web origin when the whitelist is empty', async (t) => {
    const { server, port } = await startServer({ allowedExtensionIds: [] })
    t.after(() => server.dispose())
    const client = openClient(port, { origin: 'https://evil.example' })
    await assert.rejects(client.opened, /unexpected|socket hang up|ECONNRESET|closed/i)
  })
})

describe('calls', () => {
  it('returns a result and records the client in status', async (t) => {
    const { server, port } = await startServer()
    t.after(() => server.dispose())
    const client = openClient(port, { clientId: 'client-status-1', capabilities: ['tabs', 'scripting'] })
    await client.waitFor((frame) => frame.type === 'hello_ack')
    client.answer('tabs.list', { tabs: [{ tabId: 1 }] })
    const result = await server.call('tabs.list', {})
    assert.deepEqual(result, { tabs: [{ tabId: 1 }] })
    const status = server.status()
    assert.equal(status.running, true)
    assert.equal(status.port, port)
    assert.equal(status.clients[0].clientId, 'client-status-1')
    assert.deepEqual(status.clients[0].capabilities, ['tabs', 'scripting'])
    client.ws.close()
  })

  it('passes tabId and timeoutMs through the frame', async (t) => {
    const { server, port } = await startServer()
    t.after(() => server.dispose())
    const client = openClient(port)
    await client.waitFor((frame) => frame.type === 'hello_ack')
    const seen = new Promise((resolve) => {
      client.onFrame((frame) => {
        if (frame.type === 'req') resolve(frame)
      })
    })
    client.answer('page.click', { clicked: true })
    await server.call('page.click', { selector: '#go' }, { tabId: 42, timeoutMs: 900 })
    const frame = await seen
    assert.equal(frame.tabId, 42)
    assert.equal(frame.timeoutMs, 900)
    assert.equal(frame.method, 'page.click')
    client.ws.close()
  })

  it('rejects an unknown method without touching the socket', async (t) => {
    const { server, port } = await startServer()
    t.after(() => server.dispose())
    const client = openClient(port)
    await client.waitFor((frame) => frame.type === 'hello_ack')
    await assert.rejects(server.call('page.nope', {}), (error) => error.code === 'BAD_REQUEST')
    client.ws.close()
  })

  it('rejects invalid parameters before sending', async (t) => {
    const { server, port } = await startServer()
    t.after(() => server.dispose())
    const client = openClient(port)
    await client.waitFor((frame) => frame.type === 'hello_ack')
    await assert.rejects(server.call('page.type', { selector: '#a' }), (error) => {
      assert.equal(error.code, 'BAD_REQUEST')
      assert.match(error.message, /text: required/)
      return true
    })
    client.ws.close()
  })

  it('rejects a call when no extension is connected', async (t) => {
    const { server } = await startServer()
    t.after(() => server.dispose())
    await assert.rejects(server.call('tabs.list', {}), (error) => error.code === 'SERVER_NOT_READY')
  })

  it('propagates an extension error with its retryable flag', async (t) => {
    const { server, port } = await startServer()
    t.after(() => server.dispose())
    const client = openClient(port)
    await client.waitFor((frame) => frame.type === 'hello_ack')
    client.onFrame((frame) => {
      if (frame.type !== 'req') return
      client.send({
        type: 'res',
        id: frame.id,
        ok: false,
        error: { code: 'ELEMENT_NOT_FOUND', message: 'no match', retryable: true, hint: 're-snapshot' },
      })
    })
    await assert.rejects(server.call('page.click', { selector: '#nope' }), (error) => {
      assert.equal(error.code, 'ELEMENT_NOT_FOUND')
      assert.equal(error.retryable, true)
      assert.equal(error.hint, 're-snapshot')
      return true
    })
    client.ws.close()
  })

  it('times out and drops the pending entry', async (t) => {
    const { server, port } = await startServer({ requestTimeoutMs: 120 })
    t.after(() => server.dispose())
    const client = openClient(port)
    await client.waitFor((frame) => frame.type === 'hello_ack')
    await assert.rejects(server.call('page.text', {}), (error) => error.code === 'TIMEOUT')
    assert.equal(server.status().clients[0].pending, 0)
    // The server also tells the extension to stop working on it.
    const cancel = await client.waitFor((frame) => frame.type === 'cancel')
    assert.ok(typeof cancel.id === 'string')
    client.ws.close()
  })

  it('matches out-of-order answers to their own requests', async (t) => {
    const { server, port } = await startServer({ requestTimeoutMs: 2000 })
    t.after(() => server.dispose())
    const client = openClient(port)
    await client.waitFor((frame) => frame.type === 'hello_ack')
    const requests = []
    client.onFrame((frame) => {
      if (frame.type === 'req') requests.push(frame)
      if (requests.length === 3) {
        // Answer last-first: the server must not assume FIFO.
        for (const req of [...requests].reverse()) {
          client.send({ type: 'res', id: req.id, ok: true, result: { echo: req.params.selector } })
        }
      }
    })
    const results = await Promise.all([
      server.call('page.text', { selector: 'a' }),
      server.call('page.text', { selector: 'b' }),
      server.call('page.text', { selector: 'c' }),
    ])
    assert.deepEqual(
      results.map((r) => r.echo),
      ['a', 'b', 'c'],
    )
    client.ws.close()
  })

  it('rejects every pending call when the extension disconnects', async (t) => {
    const { server, port } = await startServer({ requestTimeoutMs: 5000 })
    t.after(() => server.dispose())
    const client = openClient(port)
    await client.waitFor((frame) => frame.type === 'hello_ack')
    const pending = server.call('page.text', {})
    const started = Date.now()
    await until(() => server.status().clients[0]?.pending === 1)
    client.ws.close()
    await assert.rejects(pending, (error) => error.code === 'SERVER_NOT_READY')
    assert.ok(Date.now() - started < 500, 'rejection should not wait for the request timeout')
  })
})

describe('concurrency', () => {
  it('serialises writes on one tab and lets reads through', async (t) => {
    const { server, port } = await startServer({ requestTimeoutMs: 2000 })
    t.after(() => server.dispose())
    const client = openClient(port, { clientId: 'client-lock' })
    await client.waitFor((frame) => frame.type === 'hello_ack')
    const order = []
    client.onFrame((frame) => {
      if (frame.type !== 'req') return
      order.push(`req:${frame.method}`)
      setTimeout(() => {
        order.push(`res:${frame.method}`)
        client.send({ type: 'res', id: frame.id, ok: true, result: { ok: true } })
      }, 40)
    })
    await Promise.all([
      server.call('page.click', { selector: '#a' }, { tabId: 9 }),
      server.call('page.click', { selector: '#b' }, { tabId: 9 }),
    ])
    assert.deepEqual(order, ['req:page.click', 'res:page.click', 'req:page.click', 'res:page.click'])
    client.ws.close()
  })

  it('does not serialise the same write across different tabs', async (t) => {
    const { server, port } = await startServer({ requestTimeoutMs: 2000 })
    t.after(() => server.dispose())
    const client = openClient(port, { clientId: 'client-tabs' })
    await client.waitFor((frame) => frame.type === 'hello_ack')
    const seen = []
    client.onFrame((frame) => {
      if (frame.type !== 'req') return
      seen.push(frame.tabId)
      if (seen.length === 2) {
        for (const id of [...client.frames].filter((f) => f.type === 'req').map((f) => f.id)) {
          client.send({ type: 'res', id, ok: true, result: {} })
        }
      }
    })
    await Promise.all([
      server.call('page.click', { selector: '#a' }, { tabId: 1 }),
      server.call('page.click', { selector: '#b' }, { tabId: 2 }),
    ])
    assert.deepEqual(seen.sort(), [1, 2])
    client.ws.close()
  })
})

describe('reconnect', () => {
  it('retires the old socket and rejects its pending calls', async (t) => {
    const { server, port } = await startServer({ requestTimeoutMs: 5000 })
    t.after(() => server.dispose())
    const first = openClient(port, { clientId: 'client-dup' })
    await first.waitFor((frame) => frame.type === 'hello_ack')
    // Attach the handler in the same tick: the reconnect can reject this
    // before the next await runs, and an unhandled rejection fails the test.
    const pending = server.call('page.text', {}).then(
      (value) => ({ ok: true, value }),
      (error) => ({ ok: false, error }),
    )
    await until(() => server.status().clients[0]?.pending === 1)
    const firstClosed = expectClose(first.ws)
    const second = openClient(port, { clientId: 'client-dup' })
    await second.waitFor((frame) => frame.type === 'hello_ack')
    const settled = await pending
    assert.equal(settled.ok, false)
    assert.equal(settled.error.code, 'SERVER_NOT_READY')
    const closed = await firstClosed
    assert.ok([1006, 4001, 1005, 1000].includes(closed.code), `unexpected close code ${closed.code}`)
    assert.equal(server.status().clients.length, 1)
    second.ws.close()
  })
})

describe('capabilities', () => {
  it('updates status when the extension reports a permission change', async (t) => {
    const { server, port } = await startServer()
    t.after(() => server.dispose())
    const client = openClient(port, { capabilities: ['tabs'] })
    await client.waitFor((frame) => frame.type === 'hello_ack')
    client.send({ type: 'event', event: 'capabilities.updated', data: { capabilities: ['tabs', 'debugger'] } })
    await until(() => server.status().clients[0]?.capabilities.includes('debugger'), 1000, 'capabilities update')
    assert.deepEqual(server.status().clients[0].capabilities, ['tabs', 'debugger'])
    client.ws.close()
  })

  it('exposes events to the host', async (t) => {
    const { server, port } = await startServer()
    t.after(() => server.dispose())
    const seen = []
    server.events.on('client-event', (payload) => seen.push(payload))
    const client = openClient(port)
    await client.waitFor((frame) => frame.type === 'hello_ack')
    client.send({ type: 'event', event: 'tab.closed', data: { tabId: 5 } })
    await until(() => seen.length === 1, 1000, 'client event')
    assert.equal(seen[0].event, 'tab.closed')
    assert.equal(seen[0].data.tabId, 5)
    client.ws.close()
  })
})

describe('lifecycle', () => {
  it('reports PORT_IN_USE instead of crashing', async (t) => {
    const { server, port } = await startServer()
    t.after(() => server.dispose())
    const second = (await import('../lib/ws-server.js')).createWsServer({
      wsPort: port,
      token: TEST_TOKEN,
      allowedExtensionIds: ['abcdefghijklmnopabcdefghijklmnop'],
      allowTestOrigin: TEST_ORIGIN,
    })
    await assert.rejects(second.ready, (error) => {
      assert.equal(error.code, 'PORT_IN_USE')
      assert.match(error.hint, /wsPort/)
      return true
    })
    second.dispose()
  })

  it('dispose clears clients, locks and timers', async (t) => {
    const { server, port } = await startServer({ requestTimeoutMs: 5000 })
    const client = openClient(port)
    await client.waitFor((frame) => frame.type === 'hello_ack')
    const pending = server.call('page.text', {})
    await until(() => server.status().clients[0]?.pending === 1)
    server.dispose()
    await assert.rejects(pending, (error) => error.code === 'SERVER_NOT_READY')
    assert.equal(server.status().running, false)
    assert.equal(server.status().clients.length, 0)
    await assert.rejects(server.call('tabs.list', {}), (error) => error.code === 'SERVER_NOT_READY')
    client.ws.close()
  })

  it('waitForClient resolves on the next connection', async (t) => {
    const { server, port } = await startServer()
    t.after(() => server.dispose())
    const waiting = server.waitForClient(1000)
    const client = openClient(port, { clientId: 'client-wait' })
    assert.equal(await waiting, 'client-wait')
    client.ws.close()
  })

  it('waitForClient rejects with an actionable error when nobody connects', async (t) => {
    const { server } = await startServer()
    t.after(() => server.dispose())
    await assert.rejects(server.waitForClient(80), (error) => {
      assert.equal(error.code, 'SERVER_NOT_READY')
      assert.match(error.hint, /extension/i)
      return true
    })
  })
})

/** Raw HTTP request, so the Host header can be forged on purpose. */
function request(port, path, { method = 'GET', headers = {}, body = '' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let text = ''
      res.on('data', (chunk) => {
        text += chunk
      })
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: text }))
    })
    req.on('error', reject)
    if (body !== '') req.write(body)
    req.end()
  })
}

describe('http endpoints', () => {
  it('serves the pairing string to a loopback page', async (t) => {
    const { server, port } = await startServer()
    t.after(() => server.dispose())
    const origin = 'http://127.0.0.1:12535'
    const res = await request(port, '/pairing', { headers: { origin } })
    assert.equal(res.status, 200)
    assert.equal(res.headers['access-control-allow-origin'], origin)
    const body = JSON.parse(res.body)
    assert.equal(body.ok, true)
    assert.equal(body.pairing, server.pairing())
    assert.equal(body.connected, false)
    assert.equal(body.protocol, 3)
  })

  it('serves the desktop window on the dsh-app scheme', async (t) => {
    const { server, port } = await startServer()
    t.after(() => server.dispose())
    const origin = 'dsh-app://dsh'
    const res = await request(port, '/pairing', { headers: { origin } })
    assert.equal(res.status, 200)
    assert.equal(res.headers['access-control-allow-origin'], origin)
    assert.equal(JSON.parse(res.body).pairing, server.pairing())
  })

  it('answers the CORS preflight the settings page sends before POST /engine', async (t) => {
    const { server, port } = await startServer()
    t.after(() => server.dispose())
    const origin = 'dsh-app://dsh'
    const res = await request(port, '/engine', {
      method: 'OPTIONS',
      headers: {
        origin,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type',
      },
    })
    assert.equal(res.status, 204)
    assert.equal(res.headers['access-control-allow-origin'], origin)
    assert.match(res.headers['access-control-allow-methods'], /POST/)
    assert.match(res.headers['access-control-allow-headers'], /content-type/)
  })

  it('refuses a remote origin', async (t) => {
    const { server, port } = await startServer()
    t.after(() => server.dispose())
    const res = await request(port, '/pairing', { headers: { origin: 'https://evil.example' } })
    assert.equal(res.status, 403)
    assert.doesNotMatch(res.body, /#/)
    const preflight = await request(port, '/engine', {
      method: 'OPTIONS',
      headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' },
    })
    assert.equal(preflight.status, 403)
    assert.equal(preflight.headers['access-control-allow-origin'], undefined)
  })

  it('refuses a forged Host header', async (t) => {
    const { server, port } = await startServer()
    t.after(() => server.dispose())
    const res = await request(port, '/pairing', { headers: { host: 'evil.example' } })
    assert.equal(res.status, 403)
  })

  it('reports a connected extension', async (t) => {
    const { server, port } = await startServer()
    t.after(() => server.dispose())
    const client = openClient(port, { clientId: 'client-pairing', capabilities: ['tabs', 'debugger'] })
    await client.waitFor((frame) => frame.type === 'hello_ack')
    const res = await request(port, '/status', { headers: { origin: 'http://localhost:12535' } })
    const body = JSON.parse(res.body)
    assert.equal(body.connected, true)
    assert.equal(body.clients.length, 1)
    assert.equal(body.clients[0].clientId, 'client-pairing')
    assert.deepEqual(body.clients[0].capabilities, ['tabs', 'debugger'])
    client.ws.close()
  })

  it('rotates the token and drops connected extensions', async (t) => {
    const next = 'ef'.repeat(32)
    const { server, port } = await startServer({ rotateToken: () => next })
    t.after(() => server.dispose())
    const client = openClient(port, { clientId: 'client-rotate' })
    await client.waitFor((frame) => frame.type === 'hello_ack')
    const res = await request(port, '/rotate', { method: 'POST', headers: { origin: 'http://127.0.0.1:12535' } })
    assert.equal(res.status, 200)
    const body = JSON.parse(res.body)
    assert.ok(body.pairing.endsWith('#' + next))
    assert.equal(server.pairing(), body.pairing)
    assert.equal(server.status().clients.length, 0)
    const closed = await expectClose(client.ws)
    assert.ok([1006, 1005, 1000, 4001].includes(closed.code), `unexpected close ${closed.code}`)
  })

  it('answers 501 when rotation is not configured', async (t) => {
    const { server, port } = await startServer()
    t.after(() => server.dispose())
    const res = await request(port, '/rotate', { method: 'POST' })
    assert.equal(res.status, 501)
  })

  it('still 404s everything else', async (t) => {
    const { server, port } = await startServer()
    t.after(() => server.dispose())
    const res = await request(port, '/nope')
    assert.equal(res.status, 404)
  })
})

describe('engine control', () => {
  const origin = 'http://127.0.0.1:12535'
  const post = (port, payload) =>
    request(port, '/engine', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })

  it('switches the engine and reports it in the view', async (t) => {
    let engine = 'auto'
    const { server, port } = await startServer({
      getEngine: () => engine,
      setEngine: (next) => {
        if (!['extension', 'uia', 'auto'].includes(next)) throw new Error(`unknown engine '${next}'`)
        engine = next
        return engine
      },
    })
    t.after(() => server.dispose())
    const before = JSON.parse((await request(port, '/pairing', { headers: { origin } })).body)
    assert.equal(before.engine, 'auto')
    const res = await post(port, { engine: 'uia' })
    assert.equal(res.status, 200)
    const body = JSON.parse(res.body)
    assert.equal(body.ok, true)
    assert.equal(body.engine, 'uia')
    assert.equal(engine, 'uia')
  })

  it('rejects an unknown engine', async (t) => {
    const { server, port } = await startServer({
      setEngine: () => {
        throw new Error("unknown engine 'playwright'")
      },
    })
    t.after(() => server.dispose())
    const res = await post(port, { engine: 'playwright' })
    assert.equal(res.status, 400)
    assert.match(JSON.parse(res.body).error, /unknown engine/)
  })

  it('answers 501 when switching is not configured', async (t) => {
    const { server, port } = await startServer()
    t.after(() => server.dispose())
    const res = await post(port, { engine: 'uia' })
    assert.equal(res.status, 501)
  })
})
