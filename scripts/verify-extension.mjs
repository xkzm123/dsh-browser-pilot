#!/usr/bin/env node
/**
 * dsh-browser-pilot — static verifier for the built extension.
 *
 * It never launches a browser. It answers one question: could Chrome load this
 * extension, and could the server call every method it promises?
 *
 * Why this file got shorter: 2.2.2 shipped a hand-copied protocol table in the
 * worker and another in the content script, so the verifier had to diff
 * constants with regular expressions — and even sliced `background.js` by
 * indentation to read one handler. Both copies are gone: the extension now
 * imports `lib/protocol.js` and `scripts/build.mjs` emits the shipped files.
 * What is left to check is the part a compiler cannot see:
 *
 *   1. the committed artifacts are exactly what the sources produce (`build --check`)
 *   2. the manifest still carries the MV3 contract (permissions, CSP, worker)
 *   3. every method in `METHODS` has a handler, and every handler has a method
 *   4. every in-page method the worker asks for exists in the content script
 *   5. every error code used is catalogued, and no retry table was hand-copied
 *   6. no eval / new Function / string timer / remote script / inline handler
 *   7. `ref` bookkeeping never writes to the page DOM
 *   8. the popup still reports the debugger grant outcome
 *   9. the capture bridge crosses worlds with a `CustomEvent`, never
 *      `window.postMessage`, and the shipped collector is a classic script
 *  10. the non-CDP paths (`page.fetch`, `page.capture`) never touch
 *      `chrome.debugger`
 *
 * Exit 0 prints `verify-extension: OK (N checks)`; exit 1 lists every failure.
 * The manifest `key` placeholder is a WARN, not a failure: a human generates the
 * real SPKI key (ADR-003) and the source stays loadable until then.
 *
 * @module dsh-browser-pilot/scripts/verify-extension
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, extname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const EXT = join(ROOT, 'extension')
const SRC_EXT = join(ROOT, 'src', 'extension')
const KEY_PLACEHOLDER = '<BASE64_SPKI_PUBLIC_KEY>'

const failures = []
const warnings = []
let checks = 0

/** Run one named check; a throw becomes a failure line, never a crash. */
function check(name, fn) {
  checks += 1
  try {
    fn()
  } catch (e) {
    failures.push(`${name}: ${e && e.message ? e.message : String(e)}`)
  }
}

/** Assert a condition with a readable message. */
function assert(condition, message) {
  if (!condition) throw new Error(message)
}

/** Assert strict equality with both sides printed. */
function assertEqual(actual, expected, label) {
  assert(actual === expected, `${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
}

/** Assert two name sets are identical, not merely overlapping. */
function sameSet(actual, expected, label) {
  const a = [...new Set(actual)].sort()
  const b = [...new Set(expected)].sort()
  const missing = b.filter((item) => !a.includes(item))
  const extra = a.filter((item) => !b.includes(item))
  assert(missing.length === 0 && extra.length === 0, `${label}: missing ${JSON.stringify(missing)}, unexpected ${JSON.stringify(extra)}`)
}

/** Path with `/` separators, so a check never depends on the host separator. */
function slash(file) {
  return file.split(sep).join('/')
}

/** True when `file` has `segment` as a path component (a directory or file name). */
function hasSegment(file, segment) {
  return slash(file).split('/').includes(segment)
}

/** Read a UTF-8 file, throwing a message the report can show. */
function readText(file) {
  return readFileSync(file, 'utf8')
}

/** Every file below `dir`, recursively. */
function walk(dir) {
  const out = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...walk(full))
    else out.push(full)
  }
  return out
}

/** Extract `'name':` keys from a handler table, at any indentation. */
function tableKeys(text) {
  return [...text.matchAll(/^\s*'([a-z][a-zA-Z]*\.[a-zA-Z]+)':\s/gm)].map((match) => match[1])
}

/** Protocol and version modules are the sources of truth, so import them. */
let protocol
let version
try {
  protocol = await import(pathToFileURL(join(ROOT, 'lib', 'protocol.js')).href)
  version = await import(pathToFileURL(join(ROOT, 'lib', 'version.js')).href)
} catch (e) {
  console.error(`verify-extension: FAIL cannot import lib/protocol.js: ${(e && e.message) || e}`)
  process.exit(1)
}

if (!existsSync(EXT)) {
  console.error(`verify-extension: FAIL extension directory is missing: ${EXT}`)
  process.exit(1)
}

// --------------------------------------------------------- generated artifacts

check('extension/ and lib/client.js are exactly what src/ builds', () => {
  const result = spawnSync(process.execPath, [join(HERE, 'build.mjs'), '--check'], { encoding: 'utf8' })
  const output = `${result.stdout || ''}${result.stderr || ''}`.trim()
  assert(result.status === 0, output || 'build --check failed')
})

// ------------------------------------------------------------------- manifest

const manifestPath = join(EXT, 'manifest.json')
const manifest = JSON.parse(readText(manifestPath))

check('manifest is MV3 with the pinned capability set', () => {
  assertEqual(manifest.manifest_version, 3, 'manifest_version')
  assertEqual(manifest.minimum_chrome_version, '116', 'minimum_chrome_version')
  sameSet(manifest.permissions, ['tabs', 'scripting', 'storage', 'alarms', 'debugger'], 'permissions')
  assert(Array.isArray(manifest.host_permissions), 'host_permissions must be an array')
  assert(manifest.host_permissions.includes('<all_urls>'), 'host_permissions must include "<all_urls>"')
})

check('debugger is a required permission, not an unreachable optional one', () => {
  const optional = Array.isArray(manifest.optional_permissions) ? manifest.optional_permissions : []
  assert(!optional.includes('debugger'), 'debugger must not appear in optional_permissions: Chromium refuses the runtime request')
})

check('CSP, worker and popup follow the plan', () => {
  assertEqual(
    manifest.content_security_policy?.extension_pages,
    "script-src 'self'; object-src 'self'",
    'content_security_policy.extension_pages',
  )
  assertEqual(manifest.background?.service_worker, 'background.js', 'background.service_worker')
  assertEqual(manifest.background?.type, 'module', 'background.type')
  assertEqual(manifest.action?.default_popup, 'popup/popup.html', 'action.default_popup')
})

check('manifest version is the package version', () => {
  assertEqual(manifest.version, version.VERSION, 'manifest.version vs lib/version.js')
  assertEqual(protocol.SERVER_VERSION, version.VERSION, 'SERVER_VERSION vs lib/version.js')
})

check('manifest key is present', () => {
  assert(typeof manifest.key === 'string' && manifest.key.trim().length > 0, 'key must be a non-empty string')
  if (manifest.key.trim() === KEY_PLACEHOLDER) {
    warnings.push(
      `manifest key is still the placeholder ${KEY_PLACEHOLDER}; generate the SPKI key before shipping (ADR-003: openssl genrsa -out extension-key.pem 2048 && openssl rsa -in extension-key.pem -pubout -outform DER | base64 -w0)`,
    )
  }
})

check('referenced files exist', () => {
  const required = [
    'background.js',
    'content/dom-actions.js',
    'content/capture-main.js',
    'popup/popup.html',
    'popup/popup.js',
    'popup/popup.css',
  ]
  const missing = required.filter((rel) => !existsSync(join(EXT, rel)))
  assert(missing.length === 0, `missing files: ${missing.join(', ')}`)
})

check('popup html links the popup assets', () => {
  const html = readText(join(EXT, 'popup/popup.html'))
  assert(/<script\s+src="popup\.js"/.test(html), 'popup.html must load popup.js with a relative src')
  assert(/href="popup\.css"/.test(html), 'popup.html must link popup.css')
})

// ---------------------------------------------------------------- source tree

/** Every extension source file, so the checks below read the tree, not a bundle. */
const sourceFiles = walk(SRC_EXT).filter((file) => extname(file) === '.js')
const sourceText = new Map(sourceFiles.map((file) => [file, readText(file)]))
const handlerSources = sourceFiles.filter((file) => hasSegment(file, 'handlers'))

check('the protocol has one source, not a per-file copy', () => {
  for (const [file, text] of sourceText) {
    if (file.endsWith('protocol.js')) continue
    assert(!/const\s+PROTOCOL_VERSION\s*=/.test(text), `${relative(ROOT, file)} declares its own PROTOCOL_VERSION`)
    assert(!/const\s+ERROR_CODES\s*=\s*\{/.test(text), `${relative(ROOT, file)} declares its own ERROR_CODES table`)
  }
  const shared = sourceText.get(join(SRC_EXT, 'protocol.js')) || ''
  assert(shared.includes('lib/protocol.js'), 'src/extension/protocol.js must re-export lib/protocol.js')
})

check(`every METHODS entry is handled, and every handler has a method (${protocol.METHOD_NAMES.length})`, () => {
  const handled = handlerSources.flatMap((file) => tableKeys(sourceText.get(file)))
  assert(handled.length > 0, 'no handler keys found under src/extension/handlers')
  sameSet(handled, protocol.METHOD_NAMES, 'handler table vs METHODS')
})

check('the content script derives retryability from the catalogue', () => {
  const errors = sourceText.get(join(SRC_EXT, 'content', 'errors.js')) || ''
  assert(errors.includes('ERROR_CODES'), 'content/errors.js must import ERROR_CODES')
  assert(!/CDP_DISABLED:\s*(true|false)/.test(errors), 'content/errors.js still carries a hand-copied code table')
})

check('every page.* method the worker dispatches in-page exists there', () => {
  const workerSources = sourceFiles
    .filter((file) => hasSegment(file, 'handlers') || slash(file).endsWith('/page.js'))
    .map((file) => sourceText.get(file))
  const contentKeys = tableKeys(sourceText.get(join(SRC_EXT, 'content', 'handlers.js')) || '')
  const dispatched = new Set()
  for (const text of workerSources) {
    for (const match of text.matchAll(/runInPage\([^,]+,\s*'([^']+)'/g)) dispatched.add(match[1])
  }
  assert(dispatched.size > 0, "no runInPage(..., 'page.x') call found in the worker sources")
  const missing = [...dispatched].filter((name) => !contentKeys.includes(name))
  assert(missing.length === 0, `dispatched in-page but absent from content/handlers.js: ${missing.join(', ')}`)
})

check('every error code used is in the protocol catalogue', () => {
  const used = new Set()
  for (const text of sourceText.values()) {
    for (const match of text.matchAll(/\b(?:bridgeError|fail)\(\s*['"]([A-Z][A-Z0-9_]+)['"]/g)) used.add(match[1])
  }
  assert(used.size > 0, 'no bridgeError/fail call with a literal code was found')
  const unknown = [...used].filter((code) => !Object.hasOwn(protocol.ERROR_CODES, code))
  assert(unknown.length === 0, `codes outside lib/protocol.js ERROR_CODES: ${unknown.join(', ')}`)
})

check('the capture bridge crosses worlds with a CustomEvent, not window.postMessage', () => {
  const collector = sourceText.get(join(SRC_EXT, 'content', 'capture-main.js')) || ''
  const isolated = sourceText.get(join(SRC_EXT, 'content', 'main.js')) || ''
  assert(/document\.dispatchEvent\(\s*new CustomEvent/.test(collector), 'capture-main.js must dispatch a CustomEvent on document')
  assert(!/window\.postMessage\s*\(/.test(collector), 'capture-main.js must not use window.postMessage')
  assert(isolated.includes('CAP_EVENT'), 'content/main.js must subscribe to the capture event')
  assert(!/window\.postMessage\s*\(/.test(isolated), 'content/main.js must not use window.postMessage')
})

check('the non-CDP paths never touch chrome.debugger', () => {
  // capture and fetch are the "no debugger attached" alternatives to the CDP
  // buffers; the moment either imports the debugger, DevTools ownership of a tab
  // becomes a precondition for a plain request. Comments may name it — the
  // modules explain what they deliberately avoid — so strip them first.
  const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  const offenders = []
  for (const rel of ['capture.js', 'page.js', 'content/fetch.js', 'content/capture-main.js', 'handlers/capture.js']) {
    const text = sourceText.get(join(SRC_EXT, rel))
    if (text === undefined) continue
    if (/chrome\.debugger/.test(stripComments(text))) offenders.push(rel)
  }
  assert(offenders.length === 0, `chrome.debugger referenced in ${offenders.join(', ')}`)
})

check('ref bookkeeping never writes to the page DOM', () => {
  const hits = []
  for (const file of walk(EXT)) {
    if (!['.js', '.html', '.css'].includes(extname(file))) continue
    if (/data-dsh-ref|dsh-ref/.test(readText(file))) hits.push(relative(ROOT, file))
  }
  assert(hits.length === 0, `ref markers found in ${hits.join(', ')}; refs must stay in globalThis.__DSH__.refs`)
})

// ---------------------------------------------------------------- shipped JS

const shippedJs = walk(EXT).filter((file) => extname(file) === '.js')

check('every shipped js file parses', () => {
  assert(shippedJs.length > 0, 'no JS files found under extension/')
  const broken = []
  for (const file of shippedJs) {
    checks += 1
    const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
    if (result.status !== 0) {
      const lines = String(result.stderr || result.stdout || '')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
      broken.push(`${relative(ROOT, file)}: ${lines.slice(1, 3).join(' | ') || 'node --check failed'}`)
    }
  }
  assert(broken.length === 0, broken.join(' ;; '))
})

check('no eval / new Function / string timers in the shipped js', () => {
  const banned = [
    { label: 'eval(', pattern: /(?<![\w$.])eval\s*\(/ },
    { label: 'new Function(', pattern: /new\s+Function\s*\(/ },
    { label: 'setTimeout("...")', pattern: /setTimeout\s*\(\s*["']/ },
    { label: 'setInterval("...")', pattern: /setInterval\s*\(\s*["']/ },
  ]
  const hits = []
  for (const file of shippedJs) {
    const text = readText(file)
    for (const rule of banned) {
      if (rule.pattern.test(text)) hits.push(`${relative(ROOT, file)} uses ${rule.label}`)
    }
  }
  assert(hits.length === 0, hits.join('; '))
})

check('no inline event handlers or remote scripts in HTML', () => {
  const hits = []
  for (const file of walk(EXT).filter((entry) => extname(entry) === '.html')) {
    const text = readText(file)
    if (/\son[a-z]+\s*=\s*["']/i.test(text)) hits.push(`${relative(ROOT, file)} has an inline on*="" attribute`)
    if (/<script[^>]+src\s*=\s*["']https?:/i.test(text)) hits.push(`${relative(ROOT, file)} loads a remote script`)
    if (/<link[^>]+href\s*=\s*["']https?:/i.test(text)) hits.push(`${relative(ROOT, file)} loads a remote stylesheet`)
  }
  assert(hits.length === 0, hits.join('; '))
})

check('the content script ships as a classic script (no import/export)', () => {
  const built = readText(join(EXT, 'content/dom-actions.js'))
  assert(built.length > 0, 'content/dom-actions.js is empty')
  assert(!/^\s*import\s/m.test(built), 'dom-actions.js must not use import (it is injected as a classic file)')
  assert(!/^\s*export\s/m.test(built), 'dom-actions.js must not use export (it is injected as a classic file)')
})

check('popup reports the debugger grant outcome', () => {
  const text = readText(join(SRC_EXT, 'popup', 'popup.js'))
  assert(text.includes('debuggerReady()'), 'popup.js never checks permissions.contains before requesting')
  assert(/chrome\.permissions\.request\(\{\s*permissions:\s*\['debugger'\]/.test(text), 'popup.js never requests the debugger permission')
  assert(text.includes('等待 Edge 确认'), 'no in-flight label while the permission bubble is open')
  const branch = text.indexOf('if (granted)')
  assert(branch >= 0, 'no granted/denied branch after the permission request')
  const tail = text.slice(branch)
  assert(/toast\([^\n]*已授权/.test(tail), 'the granted branch must confirm success')
  assert(/toast\([^\n]*(授权没有完成|取消)/.test(tail), 'the denied branch must explain the refusal')
  assert(
    /only permissions specified in the manifest/i.test(text),
    'a rejected request must be explained as Chromium\'s "debugger cannot be requested at runtime" limitation',
  )
})

// --------------------------------------------------------------------- report

function report() {
  for (const warning of warnings) console.warn(`verify-extension: WARN ${warning}`)
  if (failures.length) {
    for (const failure of failures) console.error(`verify-extension: FAIL ${failure}`)
    console.error(`verify-extension: ${failures.length} check(s) failed out of ${checks}`)
    process.exit(1)
  }
  console.log(`verify-extension: OK (${checks} checks)`)
  process.exit(0)
}

report()
