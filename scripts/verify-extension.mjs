#!/usr/bin/env node
/**
 * dsh-browser-pilot — static verifier for the zero-build MV3 extension.
 *
 * It never launches a browser. It answers one question: could Chrome load this
 * extension and could the server call every method it promises?
 *
 * Checks:
 *   1. manifest.json parses and carries the MV3 contract from plan §3.2.5 / A.1
 *   2. referenced files exist (service worker, content script, popup)
 *   3. background.js protocol/client/version constants match lib/protocol.js
 *   4. every JS file passes `node --check`
 *   5. no eval / new Function / string setTimeout, no remote script, no inline handler
 *   6. every METHOD_NAMES entry is dispatched in background.js
 *   7. every page.* method the extension dispatches in-page exists in dom-actions.js
 *   8. every error code used is in the protocol catalogue
 *   9. `ref` bookkeeping never writes to the page DOM (no data-dsh-ref)
 *
 * Exit 0 prints `verify-extension: OK (N checks)`; exit 1 lists every failure.
 * The manifest `key` placeholder is a WARN, not a failure: a human generates the
 * real SPKI key in Phase 0 (ADR-003) and the source stays loadable until then.
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, extname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const EXT = join(ROOT, 'extension')
const PROTOCOL_PATH = join(ROOT, 'lib', 'protocol.js')
const KEY_PLACEHOLDER = '<BASE64_SPKI_PUBLIC_KEY>'

const failures = []
const warnings = []
let checks = 0

function check(name, fn) {
  checks += 1
  try {
    fn()
  } catch (e) {
    failures.push(`${name}: ${e && e.message ? e.message : String(e)}`)
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function assertEqual(actual, expected, label) {
  assert(actual === expected, `${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
}

/**
 * The source of one handler in background.js.
 *
 * Handlers are written as `'method.name': async (ctx) => { … },` inside the
 * HANDLERS object; slicing to the next top-level `', '` key with a four-space
 * indent is enough to keep these checks honest without a parser.
 *
 * @param key - the quoted method name, including quotes.
 * @returns the handler source.
 */
function sliceHandler(key) {
  const start = backgroundText.indexOf(`  ${key}: async (ctx) => {`)
  assert(start >= 0, `handler ${key} not found in background.js`)
  const rest = backgroundText.slice(start + 1)
  const end = rest.search(/\n {2}'[a-zA-Z][\w.]*': /)
  return end < 0 ? rest : rest.slice(0, end)
}

function sameSet(actual, expected, label) {
  assert(Array.isArray(actual), `${label}: expected an array`)
  const a = [...new Set(actual)].sort()
  const b = [...new Set(expected)].sort()
  assert(a.length === b.length && a.every((item, index) => item === b[index]), `${label}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`)
}

function readText(file) {
  return readFileSync(file, 'utf8')
}

function walk(dir) {
  const out = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const info = statSync(full)
    if (info.isDirectory()) out.push(...walk(full))
    else out.push(full)
  }
  return out
}

// ----------------------------------------------------------------- protocol

let protocol
try {
  protocol = await import(pathToFileURL(PROTOCOL_PATH).href)
} catch (e) {
  console.error(`verify-extension: FAIL cannot import lib/protocol.js: ${(e && e.message) || e}`)
  process.exit(1)
}

if (!existsSync(EXT)) {
  console.error(`verify-extension: FAIL extension directory is missing: ${EXT}`)
  process.exit(1)
}

// ----------------------------------------------------------------- manifest

const manifestPath = join(EXT, 'manifest.json')
let manifest = null

check('manifest.json parses', () => {
  assert(existsSync(manifestPath), 'manifest.json does not exist')
  const raw = readText(manifestPath)
  try {
    manifest = JSON.parse(raw)
  } catch (e) {
    throw new Error(`invalid JSON: ${(e && e.message) || e}`)
  }
  assert(manifest && typeof manifest === 'object' && !Array.isArray(manifest), 'manifest must be a JSON object')
})

if (!manifest) {
  report()
}

check('manifest_version is 3', () => assertEqual(manifest.manifest_version, 3, 'manifest_version'))
check('minimum_chrome_version is 116', () => assertEqual(manifest.minimum_chrome_version, '116', 'minimum_chrome_version'))
check('permissions are exactly the five required, debugger included', () =>
  sameSet(manifest.permissions, ['tabs', 'scripting', 'storage', 'alarms', 'debugger'], 'permissions'),
)
check('debugger is not optional (Chromium cannot grant it at runtime)', () => {
  // 2.1.0 listed debugger under optional_permissions. On Chromium that entry can
  // never be granted: chrome.permissions.request rejects it with "Only permissions
  // specified in the manifest may be requested", so the popup's grant button was
  // dead on arrival. It has to be a required permission.
  const optional = Array.isArray(manifest.optional_permissions) ? manifest.optional_permissions : []
  assert(!optional.includes('debugger'),
    'debugger must not appear in optional_permissions: Chromium refuses the runtime request')
})
check('host_permissions contains <all_urls>', () => {
  assert(Array.isArray(manifest.host_permissions), 'host_permissions must be an array')
  assert(manifest.host_permissions.includes('<all_urls>'), `host_permissions must include "<all_urls>", got ${JSON.stringify(manifest.host_permissions)}`)
})
check('extension_pages CSP is script-src self / object-src self', () => {
  const csp = manifest.content_security_policy
  assert(csp && typeof csp === 'object', 'content_security_policy is missing')
  assertEqual(csp.extension_pages, "script-src 'self'; object-src 'self'", 'content_security_policy.extension_pages')
})
check('background is a module service worker', () => {
  const bg = manifest.background
  assert(bg && typeof bg === 'object', 'background is missing')
  assertEqual(bg.service_worker, 'background.js', 'background.service_worker')
  assertEqual(bg.type, 'module', 'background.type')
})
check('action opens the popup', () => {
  const action = manifest.action
  assert(action && typeof action === 'object', 'action is missing')
  assertEqual(action.default_popup, 'popup/popup.html', 'action.default_popup')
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

// --------------------------------------------------------------- constants

const backgroundPath = join(EXT, 'background.js')
const backgroundText = existsSync(backgroundPath) ? readText(backgroundPath) : ''
const domActionsPath = join(EXT, 'content/dom-actions.js')
const domActionsText = existsSync(domActionsPath) ? readText(domActionsPath) : ''

check('background.js declares PROTOCOL_VERSION', () => {
  const match = /PROTOCOL_VERSION\s*=\s*(\d+)/.exec(backgroundText)
  assert(match, 'no `PROTOCOL_VERSION = <n>` declaration found')
  assertEqual(Number(match[1]), protocol.PROTOCOL_VERSION, 'PROTOCOL_VERSION')
})

check('background.js declares CLIENT_NAME', () => {
  const match = /CLIENT_NAME\s*=\s*'([^']+)'/.exec(backgroundText)
  assert(match, "no `CLIENT_NAME = '...'` declaration found")
  assertEqual(match[1], protocol.CLIENT_NAME, 'CLIENT_NAME')
})

check('background.js declares VERSION matching the manifest', () => {
  const match = /\bVERSION\s*=\s*'([^']+)'/.exec(backgroundText)
  assert(match, "no `VERSION = '...'` declaration found")
  assertEqual(match[1], manifest.version, 'VERSION vs manifest.version')
})

// ------------------------------------------------------------------ files

const extensionFiles = walk(EXT)
const jsFiles = extensionFiles.filter((file) => extname(file) === '.js')
const htmlFiles = extensionFiles.filter((file) => extname(file) === '.html')

check('every js file parses with node --check', () => {
  assert(jsFiles.length > 0, 'no JS files found under extension/')
  const broken = []
  for (const file of jsFiles) {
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

const JS_BANNED = [
  { label: 'eval(', pattern: /(?<![\w$.])eval\s*\(/ },
  { label: 'new Function(', pattern: /new\s+Function\s*\(/ },
  { label: 'setTimeout("...")', pattern: /setTimeout\s*\(\s*["']/ },
  { label: 'setInterval("...")', pattern: /setInterval\s*\(\s*["']/ },
]

check('no eval / new Function / string timers in JS', () => {
  const hits = []
  for (const file of jsFiles) {
    const text = readText(file)
    for (const rule of JS_BANNED) {
      if (rule.pattern.test(text)) hits.push(`${relative(ROOT, file)} uses ${rule.label}`)
    }
  }
  assert(hits.length === 0, hits.join('; '))
})

check('no inline event handlers or remote scripts in HTML', () => {
  const hits = []
  for (const file of htmlFiles) {
    const text = readText(file)
    if (/\son[a-z]+\s*=\s*["']/i.test(text)) hits.push(`${relative(ROOT, file)} has an inline on*="" attribute`)
    if (/<script[^>]+src\s*=\s*["']https?:/i.test(text)) hits.push(`${relative(ROOT, file)} loads a remote script`)
    if (/<link[^>]+href\s*=\s*["']https?:/i.test(text)) hits.push(`${relative(ROOT, file)} loads a remote stylesheet`)
  }
  assert(hits.length === 0, hits.join('; '))
})

check('dom-actions.js is a classic script (no import/export)', () => {
  assert(domActionsText.length > 0, 'content/dom-actions.js is empty')
  assert(!/^\s*import\s/m.test(domActionsText), 'dom-actions.js must not use import (it is injected as a classic file)')
  assert(!/^\s*export\s/m.test(domActionsText), 'dom-actions.js must not use export (it is injected as a classic file)')
})

check('ref bookkeeping never writes to the page DOM', () => {
  const hits = []
  for (const file of extensionFiles) {
    if (!['.js', '.html', '.css', '.json'].includes(extname(file))) continue
    if (/data-dsh-ref|dsh-ref/.test(readText(file))) hits.push(relative(ROOT, file))
  }
  assert(hits.length === 0, `ref markers found in ${hits.join(', ')}; refs must stay in globalThis.__DSH__.refs`)
})

// ---------------------------------------------------------------- methods

check(`every METHODS entry is dispatched in background.js (${protocol.METHOD_NAMES.length} methods)`, () => {
  // A quoted key (`'page.text': ...`) is a substring check that a stray mention
  // elsewhere in the file cannot satisfy.
  const missing = protocol.METHOD_NAMES.filter((name) => !backgroundText.includes(`'${name}':`))
  assert(missing.length === 0, `not dispatched: ${missing.join(', ')}`)
})

check('background.js answers unknown methods with BAD_REQUEST', () => {
  assert(/unknown method/.test(backgroundText), 'no "unknown method" branch found')
  assert(/BAD_REQUEST/.test(backgroundText), 'unknown-method branch does not use BAD_REQUEST')
})

check('dom-actions.js implements every page.* method background dispatches', () => {
  const dispatched = new Set()
  for (const line of backgroundText.split('\n')) {
    if (!line.includes('runInPage(')) continue
    const pattern = /'(page\.[a-zA-Z]+)'/g
    let match = pattern.exec(line)
    while (match) {
      dispatched.add(match[1])
      match = pattern.exec(line)
    }
  }
  assert(dispatched.size > 0, 'background.js never calls runInPage with a quoted page.* method')
  const missing = [...dispatched].filter((name) => !domActionsText.includes(`'${name}'`))
  assert(missing.length === 0, `dispatched in-page but absent from dom-actions.js: ${missing.join(', ')}`)
})

check('every error code used is in the protocol catalogue', () => {
  const used = new Set()
  for (const text of [backgroundText, domActionsText]) {
    const pattern = /\b(?:bridgeError|fail)\(\s*['"]([A-Z][A-Z0-9_]+)['"]/g
    let match = pattern.exec(text)
    while (match) {
      used.add(match[1])
      match = pattern.exec(text)
    }
  }
  assert(used.size > 0, 'no bridgeError/fail call with a literal code was found')
  const unknown = [...used].filter((code) => !Object.prototype.hasOwnProperty.call(protocol.ERROR_CODES, code))
  assert(unknown.length === 0, `codes outside lib/protocol.js ERROR_CODES: ${unknown.join(', ')}`)
})

check('debugger listeners are bound only when the namespace exists', () => {
  // `chrome.debugger` may be missing (2.0.x declared it optional): without it the
  // namespace does not exist, and a bare `chrome.debugger.onEvent.addListener(...)` at boot
  // threw inside registerListeners(), which skipped runtime.onMessage and left
  // the popup talking to nothing. Every debugger listener must live inside
  // bindDebuggerListeners(), which checks the namespace first.
  const start = backgroundText.indexOf('function bindDebuggerListeners()')
  assert(start >= 0, 'background.js has no bindDebuggerListeners()')
  const close = /\r?\n\}\r?\n/g
  close.lastIndex = start
  const match = close.exec(backgroundText)
  assert(match !== null, 'bindDebuggerListeners() is not closed at top level')
  const end = match.index
  const body = backgroundText.slice(start, end)
  assert(/const api = typeof chrome !== 'undefined' \? chrome\.debugger : undefined/.test(body),
    'bindDebuggerListeners() does not resolve chrome.debugger defensively')
  assert(body.includes('api.onEvent.addListener'), 'bindDebuggerListeners() never binds onEvent')
  assert(body.includes('api.onDetach.addListener'), 'bindDebuggerListeners() never binds onDetach')
  const outside = backgroundText.slice(0, start) + backgroundText.slice(end)
  for (const unsafe of ['chrome.debugger.onEvent.addListener', 'chrome.debugger.onDetach.addListener']) {
    assert(!outside.includes(unsafe), `${unsafe} is called outside bindDebuggerListeners()`)
  }
  assert(backgroundText.includes('  bindDebuggerListeners()'), 'registerListeners() never calls bindDebuggerListeners()')
})

check('popup reports the debugger grant outcome', () => {
  // Clicking 授权 debugger used to be silent: the permission request resolves
  // only after the user answers Edge's own bubble, so the popup must say what
  // happened in both branches.
  const text = readText(join(EXT, 'popup', 'popup.js'))
  assert(text.includes('debuggerReady()'), 'popup.js never checks permissions.contains before requesting')
  assert(/chrome\.permissions\.request\(\{\s*permissions:\s*\['debugger'\]/.test(text),
    'popup.js never requests the debugger permission')
  assert(text.includes('等待 Edge 确认'), 'no in-flight label while the permission bubble is open')
  const branch = text.indexOf('if (granted)')
  assert(branch >= 0, 'no granted/denied branch after the permission request')
  const tail = text.slice(branch)
  assert(/toast\([^\n]*已授权/.test(tail), 'the granted branch must confirm success')
  assert(/toast\([^\n]*(授权没有完成|取消)/.test(tail), 'the denied branch must explain the refusal')
  assert(/only permissions specified in the manifest/i.test(text),
    'a rejected request must be explained as Chromium\'s "debugger cannot be requested at runtime" limitation')
})

// ------------------------------------------------- tab identity regressions

check('tabs.open answers with a tabId, not a raw chrome.tabs.Tab', () => {
  // chrome.tabs.Tab carries `id`; the whole tool layer speaks `tabId`. Returning
  // the raw object printed "in tab ?" and left the new tab out of the remembered
  // target, so every later call without tabId acted on the previous page.
  assert(backgroundText.includes('tabId: Number.isInteger(tab.id) ? tab.id : null'),
    'tabs.open does not normalise tab.id into tabId')
  const block = sliceHandler("'tabs.open'")
  assert(!/\n\s+return tab\b/.test(block), 'tabs.open still returns the raw tab object')
})

check('a per-call tabId outranks the remembered one', () => {
  // tabs.close/activate/reload/goBack declare `tabId` as a param, but the
  // handlers read the envelope only, so `tabs.close {tabId: A}` closed B.
  const occurrences = backgroundText.split('Number.isInteger(params?.tabId)').length - 1
  assert(occurrences >= 2, `ctx.tabId() must read params.tabId (found ${occurrences} sites, expected 2)`)
})

check('page.navigate listens for the new navigation before awaiting tabs.update', () => {
  // tabs.update resolves before the new document commits, and the old document is
  // already `complete`: waiting on readyState alone sampled the *previous* page
  // and reported its URL and title as this navigation's result.
  const block = sliceHandler("'page.navigate'")
  const listen = block.indexOf('watchNavigationStart(')
  const update = block.indexOf('await chrome.tabs.update')
  assert(listen >= 0, 'page.navigate never calls watchNavigationStart')
  assert(update >= 0, 'page.navigate never calls chrome.tabs.update')
  assert(listen < update, 'watchNavigationStart must be armed before the update, or the event is missed')
  assert(backgroundText.includes('function watchNavigationStart'), 'watchNavigationStart is not defined')
  // Readiness alone is not enough: the document being left also reports
  // `complete`, so its identity has to be captured first and rejected later.
  assert(block.includes('await samplePage(tabId)'),
    'page.navigate never samples the document it is about to leave')
  assert(/waitForReadyState\(tabId, waitUntil, timeoutMs, staleOrigin\)/.test(block),
    'the stale document identity is not handed to the readiness poll')
  assert(backgroundText.includes('sample.timeOrigin === staleOrigin'),
    'waitForReadyState does not ignore samples from the previous document')
})

check('a CDP command that never answers fails instead of hanging', () => {
  // 2.2.1 的挂死：session 被撕掉后 captureScreenshot 永远不回调，工具调用就一直
  // 卡到调用方自己的 60 秒超时，模型什么也没学到。
  assert(backgroundText.includes('const CDP_COMMAND_TIMEOUT_MS'), 'no CDP command timeout is defined')
  assert(/function cdp\(tabId, method, params, options = \{\}\)/.test(backgroundText),
    'cdp() does not accept per-command options')
  const start = backgroundText.indexOf('function cdp(tabId')
  const end = backgroundText.indexOf('async function ensureDebugger')
  assert(start >= 0 && end > start, 'cdp() or ensureDebugger() moved; update this check')
  const block = backgroundText.slice(start, end)
  assert(block.includes('setTimeout('), 'cdp() never arms a timeout')
  assert(block.includes("'CDP_TIMEOUT'"), 'cdp() does not report CDP_TIMEOUT')
  assert(/settle\(reject/.test(block), 'cdp() has no settle guard, so a late answer would double-settle the promise')
})

check('a detached CDP session is forgotten and the capture retried', () => {
  assert(backgroundText.includes('function forgetDebugger'), 'forgetDebugger is not defined')
  assert(backgroundText.includes('async function withReattach'), 'withReattach is not defined')
  assert(/Detached while handling command/.test(backgroundText), 'mapCdpError does not recognise a detached session')
  assert(/CDP_DETACHED: true/.test(backgroundText), 'CDP_DETACHED is not catalogued')
  for (const name of ['captureViewport', 'captureFullPage']) {
    const start = backgroundText.indexOf(`async function ${name}`)
    assert(start >= 0, `${name} not found`)
    const block = backgroundText.slice(start, start + 2500)
    assert(block.includes('withReattach(tabId'), `${name} does not retry a detached CDP call`)
  }
})

check("uia's tab ceiling comes from tabs.list, not a hard-coded 9", () => {
  // tabs.list 现在只列真标签页，但 focusTab 仍写死 1..9，于是"列表给你 33 项、
  // 读取只认 9 项"自相矛盾。上限必须来自实际列表（再被 CTRL+n 的 9 截断）。
  const uiaText = readFileSync(join(ROOT, 'lib', 'engine', 'uia.js'), 'utf8')
  assert(!/if \(!Number\.isInteger\(index\) \|\| index < 1 \|\| index > 9\)/.test(uiaText),
    'focusTab still rejects anything above 9 without asking tabs.list')
  assert(uiaText.includes('UIA can only reach tabs 1..${max}'),
    'the TAB_NOT_FOUND message is not derived from the real tab count')
  assert(/const max = Math\.min\(/.test(uiaText), 'focusTab does not compute a ceiling')
})

// ----------------------------------------------------------------- report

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
