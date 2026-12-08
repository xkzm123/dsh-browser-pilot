/**
 * The shipped bundle must keep the injected functions self-contained.
 *
 * `chrome.scripting.executeScript({ func })` does not ship a closure: Chrome
 * serialises the function with `Function.prototype.toString()` and evaluates
 * that text in another realm. A bundler is free to rename a binding, and it is
 * exactly that freedom which makes this worth asserting — the source can be
 * self-contained while the *bundle* is not, if esbuild ever hoists a constant or
 * wraps the body.
 *
 * These tests read `extension/background.js` (the committed artifact, rebuilt
 * by `npm run build`) and evaluate the extracted text in a bare `vm` context.
 * A `ReferenceError` there is the failure a real page would report as
 * `SCRIPT_ERROR`, with no hint about which identifier was missing.
 *
 * Same trade-off as `client-bundle.test.js`: run `npm run build` after changing
 * `src/` — `npm run verify` fails on a stale artifact anyway.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const here = path.dirname(fileURLToPath(import.meta.url))
const WORKER = path.join(here, '..', 'extension', 'background.js')

/**
 * Cut one top-level function out of the built bundle.
 *
 * Brace counting skips braces inside quotes and template literals. The injected
 * functions carry no regular-expression literal, which is the one case a
 * counter like this cannot follow; keep it that way or teach the matcher.
 */
function extractFunction(source, name) {
  const start = source.includes(`async function ${name}(`) ? source.indexOf(`async function ${name}(`) : source.indexOf(`function ${name}(`)
  assert.notEqual(start, -1, `${name} is missing from extension/background.js — run npm run build`)
  let depth = 0
  let quote = null
  let escaped = false
  for (let index = source.indexOf('{', start); index < source.length; index += 1) {
    const char = source[index]
    if (quote) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === quote) quote = null
      continue
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char
      continue
    }
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, index + 1)
    }
  }
  throw new Error(`${name} is not balanced in extension/background.js`)
}

/** Evaluate serialised function text in a realm that has nothing else. */
function inject(bundle, name, sandbox) {
  return vm.runInNewContext(`(${extractFunction(bundle, name)})`, sandbox)
}

const bundle = fs.readFileSync(WORKER, 'utf8')

/** A `Response`-shaped object, the subset `pageFetch` reads. */
function fakeResponse(body) {
  return {
    url: 'https://app.test/api/items',
    status: 200,
    statusText: 'OK',
    ok: true,
    redirected: false,
    type: 'basic',
    headers: { forEach: (visit) => visit('application/json', 'content-type') },
    async text() {
      return body
    },
    clone() {
      return this
    },
  }
}

test('the bundled pageFetch runs in a bare page realm', async () => {
  const sandbox = {
    location: { href: 'https://app.test/dashboard', origin: 'https://app.test' },
    URL,
    TextEncoder,
    AbortController,
    setTimeout,
    clearTimeout,
    fetch: async () => fakeResponse('你好'),
  }
  const pageFetch = inject(bundle, 'pageFetch', sandbox)

  const main = await pageFetch({ url: '/api/items', world: 'main' })
  assert.equal(main.via, 'scripting-main')
  assert.equal(main.status, 200)
  assert.equal(main.body, '你好')
  assert.equal(main.bytes, 6)

  const isolated = await pageFetch({ url: '/api/items' })
  assert.equal(isolated.via, 'content-script')
  assert.deepEqual(Object.keys(isolated).sort(), Object.keys(main).sort())
})

test('the bundled capture readers run in a bare page realm', () => {
  const entries = [{ ts: 1, kind: 'fetch', url: 'https://app.test/api' }]
  const sandbox = { __DSH_CAP: { entries, paused: false } }
  const readRing = inject(bundle, 'readCaptureRing', sandbox)
  const pauseRing = inject(bundle, 'pauseCaptureRing', sandbox)

  // No `__DSH_CAP` on a page the collector never reached: the reader must answer
  // an empty list rather than throw inside the page.
  const emptyRealm = vm.runInNewContext(`(${extractFunction(bundle, 'readCaptureRing')})`, {})
  assert.deepEqual([...emptyRealm()], [])

  assert.deepEqual([...readRing()], entries)
  assert.equal(pauseRing(), true)
  assert.equal(sandbox.__DSH_CAP.paused, true)
})

test('the collector bundle is a classic script that installs the ring', () => {
  const collector = fs.readFileSync(path.join(here, '..', 'extension', 'content', 'capture-main.js'), 'utf8')
  assert.match(collector, /__DSH_CAP/)
  assert.match(collector, /new CustomEvent/)
  assert.equal(/^\s*import\s/m.test(collector), false, 'capture-main.js must not use import')
  assert.equal(/^\s*export\s/m.test(collector), false, 'capture-main.js must not use export')
})
