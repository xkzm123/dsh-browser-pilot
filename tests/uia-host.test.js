/**
 * UIA host manager tests: correlation, error mapping, crash, timeout, idle exit.
 *
 * Nothing here needs PowerShell or a browser. `tests/helpers/fake-uia-host.mjs`
 * speaks the same JSON-line protocol as `scripts/uia-host.ps1`, and the manager's
 * documented injection point (`hostCommand` / `hostArgs` / `hostScript`, or the
 * matching `DSH_UIA_HOST_*` variables) makes it run that file under node instead.
 * The cases worth testing are the ones a process boundary owns: two answers
 * overtaking each other, an error envelope becoming the protocol's BridgeError, a
 * dying host leaving nobody waiting, and an idle host not living forever.
 */

import assert from 'node:assert/strict'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createUiaEngine, createUiaHost } from '../lib/engine/uia.js'
import { BridgeError, ERROR_CODES } from '../lib/protocol.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FAKE_HOST = path.join(HERE, 'helpers', 'fake-uia-host.mjs')

/** Injection point under test: run the fake host with this node binary, no PowerShell. */
const FAKE_LAUNCH = { hostCommand: process.execPath, hostArgs: [], hostScript: FAKE_HOST }

/**
 * Build a manager around the fake host.
 *
 * @param overrides - config overrides for one test.
 */
function makeHost(overrides = {}) {
  return createUiaHost({ timeoutMs: 5_000, idleShutdownMs: 60_000, ...FAKE_LAUNCH, ...overrides })
}

/**
 * Poll until `check()` holds.
 *
 * @param check - predicate.
 * @param label - what is being waited for, for the failure message.
 * @param timeoutMs - give up after this long.
 */
async function until(check, label, timeoutMs = 3_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`timed out waiting for ${label}`)
}

/** True when `code` is a key of the protocol's catalogue. */
function isCatalogueCode(code) {
  return Object.hasOwn(ERROR_CODES, code)
}

describe('uia host: request correlation', () => {
  it('answers two concurrent requests out of order to the right caller', async (t) => {
    const host = makeHost()
    t.after(() => host.dispose())
    const order = []
    // `delay` never replies before <ms>: 150 vs 10 forces the second answer first.
    const slow = host.rpc('bctl', { argv: ['delay', '150', 'slow-one'] }).then((value) => {
      order.push('slow')
      return value
    })
    const fast = host.rpc('bctl', { argv: ['delay', '10', 'fast-two'] }).then((value) => {
      order.push('fast')
      return value
    })
    await until(() => host.status().pending === 2, 'both requests to be in flight')
    const [slowResult, fastResult] = await Promise.all([slow, fast])
    assert.deepEqual(order, ['fast', 'slow'])
    assert.equal(slowResult.marker, 'slow-one')
    assert.equal(fastResult.marker, 'fast-two')
    // One process served both: that is the point of the host.
    assert.equal(host.status().calls, 2)
    assert.equal(host.status().spawns, 1)
    assert.equal(host.status().running, true)
  })

  it('keeps a multi-line, non-ASCII payload inside one frame', async (t) => {
    const host = makeHost()
    t.after(() => host.dispose())
    // A request is one write() of one line, so newlines in the payload must be
    // escaped rather than ending the frame, and UTF-8 must survive both ways.
    const text = `${'中文 与 a newline\n'.repeat(2_000)}tail`
    const [first, second] = await Promise.all([
      host.rpc('bctl', { argv: ['echo', 'one'], text }),
      host.rpc('bctl', { argv: ['echo', 'two'], text: text.slice(-20) }),
    ])
    assert.equal(first.text, text)
    assert.equal(first.chars, text.length)
    assert.equal(second.text, text.slice(-20))
    assert.equal(host.status().spawns, 1)
  })
})

describe('uia host: errors', () => {
  it('turns a host error into the protocol BridgeError', async (t) => {
    const host = makeHost()
    t.after(() => host.dispose())
    await assert.rejects(host.rpc('bctl', { argv: ['fail', 'no element named "Save"'] }), (error) => {
      assert.ok(error instanceof BridgeError)
      assert.equal(error.code, 'ELEMENT_NOT_FOUND')
      assert.equal(error.retryable, ERROR_CODES.ELEMENT_NOT_FOUND.retryable)
      assert.match(error.hint, /browser_snapshot/)
      assert.deepEqual(Object.keys(error.toJSON()).sort(), ['code', 'hint', 'message', 'retryable'])
      return true
    })
    // A catalogue code travels through untouched, hint included.
    await assert.rejects(host.rpc('bctl', { argv: ['fail-code', 'BAD_REQUEST', 'argv is empty'] }), (error) => {
      assert.equal(error.code, 'BAD_REQUEST')
      assert.equal(error.retryable, false)
      assert.equal(error.hint, 'from the fake host')
      return true
    })
    // A failed request must not poison the process.
    const value = await host.rpc('bctl', { argv: ['delay', '0', 'after-error'] })
    assert.equal(value.marker, 'after-error')
    assert.equal(host.status().spawns, 1)
  })
})

describe('uia host: crash handling', () => {
  it('rejects in-flight work when the host dies and respawns on the next call', async (t) => {
    const host = makeHost()
    t.after(() => host.dispose())
    const inFlight = host.rpc('bctl', { argv: ['hang'] })
    await until(() => host.status().pending === 1, 'the request to reach the host')
    host.kill('the test killed the host')
    await assert.rejects(inFlight, (error) => {
      assert.ok(error instanceof BridgeError)
      assert.ok(isCatalogueCode(error.code), `${error.code} is not in ERROR_CODES`)
      assert.equal(error.retryable, true)
      assert.match(error.hint, /starts a new/i)
      return true
    })
    assert.equal(host.status().running, false)
    assert.equal(host.status().pending, 0)
    const value = await host.rpc('bctl', { argv: ['delay', '0', 'respawned'] })
    assert.equal(value.marker, 'respawned')
    assert.equal(host.status().spawns, 2)
    assert.equal(host.status().running, true)
  })

  it('fails a request that outlives timeoutMs and replaces the host', async (t) => {
    const host = makeHost({ timeoutMs: 200 })
    t.after(() => host.dispose())
    await assert.rejects(host.rpc('bctl', { argv: ['hang'] }), (error) => {
      assert.equal(error.code, 'TIMEOUT')
      assert.equal(error.retryable, true)
      assert.match(error.message, /bctl hang timed out after 200ms/)
      return true
    })
    // A wedged host is dropped, not left to fail every later call.
    assert.equal(host.status().running, false)
    const value = await host.rpc('bctl', { argv: ['delay', '0', 'after-timeout'] })
    assert.equal(value.marker, 'after-timeout')
    assert.equal(host.status().spawns, 2)
  })
})

describe('uia host: idle shutdown', () => {
  it('stops the host after idleShutdownMs and starts a new one on demand', async (t) => {
    const host = makeHost({ idleShutdownMs: 120 })
    t.after(() => host.dispose())
    await host.rpc('bctl', { argv: ['delay', '0', 'warm'] })
    const firstPid = host.status().pid
    assert.equal(host.status().running, true)
    await until(() => host.status().running === false, 'the idle host to exit')
    assert.equal(host.status().pending, 0)
    const value = await host.rpc('bctl', { argv: ['delay', '0', 'again'] })
    assert.equal(value.marker, 'again')
    assert.equal(host.status().spawns, 2)
    assert.notEqual(host.status().pid, firstPid)
  })
})

describe('uia engine over the host', () => {
  it('keeps the extension-shaped results of the one-shot path', async (t) => {
    const engine = createUiaEngine({ scriptPath: 'unused-bctl.ps1', timeoutMs: 5_000, ...FAKE_LAUNCH })
    t.after(() => engine.dispose())
    const listed = await engine.call('tabs.list', {})
    assert.deepEqual(
      listed.tabs.map((tab) => tab.tabId),
      [1, 2],
    )
    assert.deepEqual(
      listed.tabs.map((tab) => tab.title),
      ['Docs', 'Mail'],
    )
    assert.equal(listed.tabs[0].windowId, 4242)
    assert.equal(listed.tabs[0].active, true)
    assert.equal(listed.tabs[1].active, false)
    assert.equal(engine.status().engine, 'uia')
  })
})
