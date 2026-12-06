/**
 * Plugin entry tests: config resolution, tool registration, and teardown.
 *
 * The teardown case is the important one. A plugin that forgets to close its
 * listener makes the next remount fail with EADDRINUSE, which looks like a port
 * conflict and is really a lifecycle bug.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { apply, resolveConfig } from '../lib/index.js'
import { TEST_EXTENSION_ID, openClient } from './helpers/mock-client.js'

const PORT = 18999

// Keep the plugin's state out of the real ~/.dsh: these tests must not read or
// overwrite the token, engine choice or audit log of the machine.
let stateDir
const previousStateDir = process.env.DSH_BROWSER_PILOT_STATE_DIR

before(() => {
  stateDir = fs.mkdtempSync(path.join(process.cwd(), '.index-test-state-'))
  process.env.DSH_BROWSER_PILOT_STATE_DIR = stateDir
})

/** A minimal cordis-shaped context that records effects and tools. */
function makeCtx() {
  const registry = new Map()
  const effects = []
  return {
    registry,
    effects,
    ctx: {
      logger: { info() {}, warn() {}, error() {}, debug() {} },
      effect(fn, _label) {
        const dispose = fn()
        effects.push(dispose)
        return dispose
      },
      tools: {
        register(tool) {
          registry.set(tool.name, tool)
          return () => registry.delete(tool.name)
        },
      },
    },
  }
}

/** Resolve true when a TCP connect succeeds. */
function canConnect(port, timeoutMs = 300) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' })
    const done = (value) => {
      socket.destroy()
      resolve(value)
    }
    socket.setTimeout(timeoutMs, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

/** Resolve true when the port can be bound right now. */
function canBind(port) {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.once('error', () => resolve(false))
    server.listen(port, '127.0.0.1', () => {
      server.close(() => resolve(true))
    })
  })
}

/** Poll until a connect succeeds. */
async function waitListening(port, timeoutMs = 2000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await canConnect(port)) return true
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return false
}

describe('resolveConfig', () => {
  it('applies the documented defaults', () => {
    const config = resolveConfig({})
    assert.equal(config.engine, 'auto')
    assert.equal(config.wsPort, 18765)
    assert.equal(config.timeoutMs, 60_000)
    assert.equal(config.maxUploadBytes, 25 * 1024 * 1024)
    assert.deepEqual(config.allowedExtensionIds, [])
    assert.deepEqual(config.uploadRoots, [])
    assert.equal(config.token, '')
    assert.match(config.scriptPath, /bctl\.ps1$/)
  })

  it('rejects a bad engine, port, timeout or token', () => {
    assert.throws(() => resolveConfig({ engine: 'playwright' }), /engine must be one of/)
    assert.throws(() => resolveConfig({ wsPort: 0 }), /wsPort must be an integer/)
    assert.throws(() => resolveConfig({ wsPort: 70000 }), /wsPort must be an integer/)
    assert.throws(() => resolveConfig({ timeoutMs: 10 }), /timeoutMs must be an integer/)
    assert.throws(() => resolveConfig({ token: 'abc' }), /64 hex characters/)
  })

  it('trims, dedupes and drops non-string list items', () => {
    const config = resolveConfig({
      allowedExtensionIds: [' abc ', 'abc', '', 42, 'def'],
      uploadRoots: ['C:/a', ' C:/a ', 'C:/b'],
    })
    assert.deepEqual(config.allowedExtensionIds, ['abc', 'def'])
    assert.deepEqual(config.uploadRoots, ['C:/a', 'C:/b'])
  })

  it('accepts a 64-hex token override', () => {
    const token = 'ab'.repeat(32)
    assert.equal(resolveConfig({ token }).token, token)
  })

  it('unwraps a volatile reference from the settings runtime', () => {
    const config = resolveConfig({ engine: { get: () => 'extension' } })
    assert.equal(config.engine, 'extension')
  })
})

describe('apply', () => {
  it('registers the tools and releases the port on teardown', async () => {
    assert.equal(await canBind(PORT), true, `port ${PORT} must be free before the test`)

    const { ctx, registry, effects } = makeCtx()
    await apply(ctx, { engine: 'extension', wsPort: PORT, timeoutMs: 5000 })
    assert.equal(registry.size, 22)
    assert.equal(await waitListening(PORT), true, 'the server should accept a connection')

    // Teardown is what a remount calls.
    for (const dispose of effects) dispose()
    assert.equal(registry.size, 0)

    const released = await (async () => {
      const started = Date.now()
      while (Date.now() - started < 2000) {
        if (await canBind(PORT)) return true
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      return false
    })()
    assert.equal(released, true, 'dispose() must close the listener')
  })

  it('keeps the control socket open under engine uia', async () => {
    const { ctx, registry, effects } = makeCtx()
    await apply(ctx, { engine: 'uia', wsPort: PORT, timeoutMs: 5000 })
    assert.equal(registry.size, 22)
    // The server is the settings page's control surface: pairing, rotation and
    // engine switching must work even when the tools route to UIA.
    assert.equal(await waitListening(PORT), true, 'the control socket should listen under uia')
    const status = await registry.get('browser_status').execute({}, {})
    assert.match(status.text, /engine: uia/)
    for (const dispose of effects) dispose()
  })

  it('serves one tool call end to end through apply()', async () => {
    const port = PORT + 1
    const token = 'cd'.repeat(32)
    const { ctx, registry, effects } = makeCtx()
    await apply(ctx, {
      engine: 'extension',
      wsPort: port,
      token,
      allowedExtensionIds: [TEST_EXTENSION_ID],
      timeoutMs: 5000,
    })
    assert.equal(await waitListening(port), true, 'apply() should start the server')
    const client = openClient(port, { clientId: 'client-apply-1', token })
    await client.waitFor((frame) => frame.type === 'hello_ack')
    client.onFrame((frame) => {
      if (frame.type !== 'req') return
      client.send({ type: 'res', id: frame.id, ok: true, result: { text: 'hello from the page', chars: 19, truncated: false } })
    })
    const value = await registry.get('browser_get_text').execute({}, {})
    assert.match(value.text, /hello from the page/)
    client.ws.close()
    for (const dispose of effects) dispose()
  })
})

after(() => {
  if (previousStateDir === undefined) delete process.env.DSH_BROWSER_PILOT_STATE_DIR
  else process.env.DSH_BROWSER_PILOT_STATE_DIR = previousStateDir
  try { fs.rmSync(stateDir, { recursive: true, force: true }) } catch { /* best effort */ }
})
