/**
 * Protocol contract tests: the frames, the error catalogue, the method table.
 *
 * These run without a socket and without a browser, so a mistake here fails in
 * milliseconds instead of as a mysterious timeout later.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  assertEngineSupport,
  BridgeError,
  bridgeError,
  byteSize,
  CLOSE_CODES,
  decodeFrame,
  ENGINE_SUPPORT,
  encodeFrame,
  errorFrame,
  formatPairing,
  isMethod,
  isWriteMethod,
  METHOD_NAMES,
  METHODS,
  needsCdp,
  needsSensitive,
  PROTOCOL_VERSION,
  parsePairing,
  requestFrame,
  resultFrame,
  SOFT_RESULT_BYTES,
  validateHello,
  validateParams,
} from '../lib/protocol.js'

describe('protocol constants', () => {
  it('pins the wire revision both sides import', () => {
    assert.equal(PROTOCOL_VERSION, 3)
  })

  it('keeps the soft result ceiling below the frame ceiling', () => {
    assert.ok(SOFT_RESULT_BYTES < 16 * 1024 * 1024)
    assert.equal(SOFT_RESULT_BYTES, 8 * 1024 * 1024)
  })

  it('declares every method the plan lists', () => {
    const required = [
      'tabs.list',
      'tabs.get',
      'tabs.open',
      'tabs.activate',
      'tabs.close',
      'tabs.reload',
      'tabs.goBack',
      'tabs.goForward',
      'page.navigate',
      'page.wait',
      'page.info',
      'page.text',
      'page.html',
      'page.snapshot',
      'page.query',
      'page.meta',
      'page.click',
      'page.type',
      'page.pressKey',
      'page.scroll',
      'page.select',
      'page.upload',
      'page.batch',
      'page.cookies',
      'page.storage',
      'page.screenshot',
      'page.pixel',
      'page.fetch',
      'page.capture',
      'page.runJs',
      'page.consoleErrors',
      'page.networkErrors',
      'debugger.attach',
      'debugger.status',
      'debugger.detach',
    ]
    for (const method of required) assert.ok(METHOD_NAMES.includes(method), `missing ${method}`)
  })
})

describe('validateParams', () => {
  it('accepts an empty object for a parameterless method', () => {
    assert.deepEqual(validateParams('tabs.list', {}), [])
    assert.deepEqual(validateParams('tabs.list', undefined), [])
  })

  it('rejects an unknown method', () => {
    assert.deepEqual(validateParams('page.nope', {}), ['unknown method page.nope'])
  })

  it('rejects an unknown parameter instead of ignoring it', () => {
    assert.match(validateParams('page.click', { selctor: '#a' }).join(' '), /unknown parameter/)
  })

  it('rejects a missing required parameter', () => {
    assert.match(validateParams('page.type', { selector: '#a' }).join(' '), /page\.type\.text: required/)
  })

  it('rejects a wrong type', () => {
    assert.match(validateParams('tabs.get', { tabId: '7' }).join(' '), /expected an integer/)
    assert.match(validateParams('page.click', { selector: 5 }).join(' '), /expected a string/)
  })

  it('enforces enum, range and length', () => {
    assert.match(validateParams('page.query', { op: 'nope' }).join(' '), /expected one of/)
    assert.match(validateParams('page.snapshot', { limit: 0 }).join(' '), /expected >= 1/)
    assert.match(validateParams('page.type', { text: 'x', delayMs: 5000 }).join(' '), /expected <= 1000/)
    assert.match(validateParams('tabs.get', { tabId: 2.5 }).join(' '), /expected an integer/)
  })

  it('checks array element types', () => {
    assert.match(validateParams('page.upload', { files: [1] }).join(' '), /array of strings/)
    assert.deepEqual(validateParams('page.upload', { files: ['C:/tmp/a.txt'] }), [])
  })

  it('validates the page.fetch realm and target guard', () => {
    assert.deepEqual(validateParams('page.fetch', { url: '/api/items' }), [])
    assert.deepEqual(validateParams('page.fetch', { url: '/api/items', world: 'main', sameOriginOnly: true }), [])
    assert.match(validateParams('page.fetch', { url: '/api/items', world: 'page' }).join(' '), /expected one of isolated, main/)
    assert.match(validateParams('page.fetch', { url: '/api/items', sameOriginOnly: 'yes' }).join(' '), /expected a boolean/)
    assert.match(validateParams('page.fetch', { url: '/api/items', bodyLimit: 500_000 }).join(' '), /expected <= 200000/)
    assert.match(validateParams('page.fetch', {}).join(' '), /page\.fetch\.url: required/)
  })

  it('validates the page.capture action and read window', () => {
    assert.deepEqual(validateParams('page.capture', { action: 'start' }), [])
    assert.deepEqual(validateParams('page.capture', { action: 'read', since: 10, limit: 50 }), [])
    assert.match(validateParams('page.capture', { action: 'drain' }).join(' '), /expected one of start, read, stop/)
    assert.match(validateParams('page.capture', { action: 'read', limit: 0 }).join(' '), /expected >= 1/)
  })

  it('rejects a non-object parameter payload', () => {
    assert.match(validateParams('tabs.list', [1, 2]).join(' '), /must be an object/)
  })
})

describe('hello handshake', () => {
  const hello = {
    type: 'hello',
    protocol: 3,
    token: 'deadbeef'.repeat(8),
    clientId: 'client-12345678',
    client: 'dsh-browser-pilot-mv3',
    version: '2.0.0',
    browser: 'edge',
    capabilities: ['tabs', 'scripting'],
  }

  it('accepts a matching token and protocol', () => {
    const verdict = validateHello(hello, { token: hello.token })
    assert.equal(verdict.ok, true)
    assert.equal(verdict.hello.clientId, hello.clientId)
    assert.deepEqual(verdict.hello.capabilities, ['tabs', 'scripting'])
  })

  it('closes 4001 on a token mismatch', () => {
    const verdict = validateHello(hello, { token: 'f'.repeat(64) })
    assert.equal(verdict.ok, false)
    assert.equal(verdict.closeCode, CLOSE_CODES.UNAUTHORIZED)
  })

  it('closes 4003 on a protocol mismatch', () => {
    const verdict = validateHello({ ...hello, protocol: 2 }, { token: hello.token })
    assert.equal(verdict.ok, false)
    assert.equal(verdict.closeCode, CLOSE_CODES.PROTOCOL_MISMATCH)
    assert.equal(verdict.error.code, 'PROTOCOL_MISMATCH')
  })

  it('closes 4002 when the first frame is not hello', () => {
    const verdict = validateHello({ type: 'req', id: 'x' }, { token: hello.token })
    assert.equal(verdict.ok, false)
    assert.equal(verdict.closeCode, CLOSE_CODES.BAD_FRAME)
  })

  it('closes 4002 on a missing clientId', () => {
    const verdict = validateHello({ ...hello, clientId: 'x' }, { token: hello.token })
    assert.equal(verdict.ok, false)
    assert.equal(verdict.closeCode, CLOSE_CODES.BAD_FRAME)
  })
})

describe('frames', () => {
  it('round-trips a request', () => {
    const frame = requestFrame('req_1', 'page.click', { selector: '#go' }, { tabId: 7, timeoutMs: 900 })
    assert.deepEqual(JSON.parse(encodeFrame(frame)), {
      type: 'req',
      id: 'req_1',
      method: 'page.click',
      params: { selector: '#go' },
      tabId: 7,
      timeoutMs: 900,
    })
    const decoded = decodeFrame(encodeFrame(frame))
    assert.equal(decoded.ok, true)
    assert.equal(decoded.frame.method, 'page.click')
  })

  it('carries the error body through errorFrame', () => {
    const frame = errorFrame('req_2', new BridgeError('ELEMENT_NOT_FOUND', 'no match', true, 're-snapshot'))
    assert.deepEqual(frame, {
      type: 'res',
      id: 'req_2',
      ok: false,
      error: { code: 'ELEMENT_NOT_FOUND', message: 'no match', retryable: true, hint: 're-snapshot' },
    })
  })

  it('answers with a result and duration', () => {
    assert.deepEqual(resultFrame('req_3', { clicked: true }, 42), { type: 'res', id: 'req_3', ok: true, result: { clicked: true }, ms: 42 })
  })

  it('rejects frames that are not JSON objects', () => {
    assert.equal(decodeFrame('{').ok, false)
    assert.equal(decodeFrame('[]').ok, false)
    assert.equal(decodeFrame('"x"').ok, false)
    assert.equal(decodeFrame('{"no":"type"}').ok, false)
  })
})

describe('error catalogue', () => {
  it('marks a missing element retryable and a missing tab not', () => {
    assert.equal(bridgeError('ELEMENT_NOT_FOUND').retryable, true)
    assert.equal(bridgeError('TAB_NOT_FOUND').retryable, false)
  })

  it('falls back to INTERNAL for an unknown code', () => {
    assert.equal(new BridgeError('NOPE', 'x').code, 'INTERNAL')
  })

  it('rebuilds an error from a frame body', () => {
    const error = BridgeError.from({ code: 'TIMEOUT', message: 'slow', retryable: true })
    assert.equal(error.code, 'TIMEOUT')
    assert.equal(error.retryable, true)
    assert.equal(error.message, 'slow')
  })

  it('keeps an explicit retryable override', () => {
    assert.equal(new BridgeError('TIMEOUT', 'x', false).retryable, false)
  })
})

describe('method policy', () => {
  it('serialises the documented write methods', () => {
    for (const method of ['page.click', 'page.type', 'page.pressKey', 'page.batch', 'page.upload', 'page.select']) {
      assert.equal(isWriteMethod(method), true, `${method} should be a write`)
    }
    assert.equal(isWriteMethod('page.text'), false)
    assert.equal(isWriteMethod('tabs.list'), false)
  })

  it('flags the CDP-only methods', () => {
    assert.equal(needsCdp('page.runJs'), true)
    assert.equal(needsCdp('page.cookies'), true)
    assert.equal(needsCdp('page.upload'), true)
    assert.equal(needsCdp('page.text'), false)
    assert.equal(needsCdp('page.click', {}), false)
    assert.equal(needsCdp('page.click', { trusted: true }), true)
    assert.equal(needsCdp('page.screenshot', { fullPage: true }), true)
  })

  it('flags the sensitive reads', () => {
    assert.equal(needsSensitive('page.cookies'), true)
    assert.equal(needsSensitive('page.storage'), true)
    assert.equal(needsSensitive('page.text'), false)
  })

  it('refuses a method the UIA engine cannot do', () => {
    assert.throws(
      () => assertEngineSupport('uia', 'page.html'),
      (error) => {
        assert.equal(error.code, 'ENGINE_UNSUPPORTED')
        assert.match(error.hint, /extension/)
        return true
      },
    )
    assert.doesNotThrow(() => assertEngineSupport('uia', 'page.text'))
    assert.doesNotThrow(() => assertEngineSupport('extension', 'page.html'))
  })

  it('treats every declared method as known', () => {
    for (const method of METHOD_NAMES) assert.equal(isMethod(method), true)
    assert.equal(isMethod('nope'), false)
    assert.ok(ENGINE_SUPPORT.uia.size > 0)
  })
})

describe('pairing string', () => {
  it('round-trips', () => {
    const token = 'ab'.repeat(32)
    const parsed = parsePairing(formatPairing('127.0.0.1', 18765, token))
    assert.deepEqual(parsed, { host: '127.0.0.1', port: 18765, token })
  })

  it('rejects a truncated or malformed string', () => {
    assert.equal(parsePairing('127.0.0.1:18765'), null)
    assert.equal(parsePairing('127.0.0.1:0#abc'), null)
    assert.equal(parsePairing('127.0.0.1:18765#nothex'), null)
  })
})

describe('byteSize', () => {
  it('counts UTF-8 bytes, not characters', () => {
    // JSON adds the two quote bytes; the character itself is three.
    assert.equal(byteSize('中'), 5)
    assert.ok(byteSize({ a: 'x'.repeat(100) }) > 100)
  })

  it('reports Infinity for something unserialisable', () => {
    const cyclic = {}
    cyclic.self = cyclic
    assert.equal(byteSize(cyclic), Number.POSITIVE_INFINITY)
  })
})

describe('methods table sanity', () => {
  it('declares a parameter schema for every method', () => {
    for (const [name, spec] of Object.entries(METHODS)) {
      assert.equal(typeof spec.params, 'object', `${name} has no params spec`)
      assert.equal(typeof spec.write, 'boolean', `${name} has no write flag`)
    }
  })
})
