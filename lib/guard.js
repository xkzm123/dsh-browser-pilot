/**
 * dsh-browser-pilot — policy layer.
 *
 * Everything a caller is not allowed to do is refused here, before a frame
 * reaches the browser: restricted pages, credential reads without an explicit
 * acknowledgement, arbitrary JavaScript without `allowCdp`, and file uploads
 * outside a configured root.
 *
 * Keeping this in one module has two payoffs. The rules are testable without a
 * browser (`tests/guard.test.js`), and a new tool cannot accidentally skip a
 * check by talking to the engine directly — it goes through `guardRequest`.
 *
 * @module dsh-browser-pilot/guard
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { bridgeError, needsCdp, needsSensitive } from './protocol.js'

/** Schemes a browser will not let an extension inject into. */
const RESTRICTED_SCHEMES = [
  'chrome:',
  'edge:',
  'about:',
  'chrome-extension:',
  'moz-extension:',
  'view-source:',
  'devtools:',
  'chrome-search:',
  'chrome-untrusted:',
  'data:',
  'javascript:',
]

/** Store and settings hosts that no automation should touch. */
const RESTRICTED_HOSTS = [
  'chromewebstore.google.com',
  'chrome.google.com',
  'microsoftedge.microsoft.com',
  'addons.mozilla.org',
  'chrome.google.com/webstore',
]

/** Schemes that may be navigated to. Everything else is refused. */
const NAVIGABLE_SCHEMES = ['http:', 'https:']

/** Directory names whose contents never leave the machine, whatever the root. */
const SENSITIVE_DIRS = ['.ssh', '.gnupg', '.aws', '.dsh', '.config', 'AppData', 'Cookies', 'Login Data']

/** File extensions that are credentials rather than documents. */
const SENSITIVE_EXTENSIONS = ['.pem', '.key', '.p12', '.pfx', '.kdbx', '.env', '.ovpn', '.ppk', '.jks', '.keystore']

/** Methods whose result is a credential and therefore needs an acknowledgement. */
const SENSITIVE_METHODS = new Set(['page.cookies', 'page.storage'])

/** Methods that execute caller-supplied JavaScript in the page. */
const CDP_SCRIPT_METHODS = new Set(['page.runJs'])

/**
 * Classify a URL.
 *
 * @param raw - candidate URL.
 * @returns `{ ok, kind, reason }` where kind is 'page' | 'restricted'.
 */
export function classifyUrl(raw) {
  const text = String(raw ?? '').trim()
  if (text === '') return { ok: false, kind: 'restricted', reason: 'empty URL' }
  let url
  try {
    url = new URL(text)
  } catch {
    return { ok: false, kind: 'restricted', reason: 'not an absolute URL' }
  }
  if (RESTRICTED_SCHEMES.includes(url.protocol)) {
    return { ok: false, kind: 'restricted', reason: `${url.protocol} pages cannot be scripted` }
  }
  const host = url.hostname.toLowerCase()
  if (RESTRICTED_HOSTS.some((blocked) => host === blocked || text.includes(blocked))) {
    return { ok: false, kind: 'restricted', reason: 'browser add-on stores are off limits' }
  }
  return { ok: true, kind: 'page', reason: '' }
}

/** True when a tab on this URL can be injected into. */
export function isScriptableUrl(raw) {
  return classifyUrl(raw).ok
}

/**
 * Refuse a URL that may not be navigated to.
 *
 * @param raw - target URL.
 * @returns the normalised URL.
 */
export function assertNavigable(raw) {
  const text = String(raw ?? '').trim()
  let url
  try {
    url = new URL(text)
  } catch {
    throw bridgeError('GUARD_BLOCKED', `not an absolute URL: ${text.slice(0, 200)}`, 'Pass a full http:// or https:// URL.')
  }
  if (!NAVIGABLE_SCHEMES.includes(url.protocol)) {
    throw bridgeError('GUARD_BLOCKED', `${url.protocol} navigation is refused`, 'Only http:// and https:// URLs are opened.')
  }
  if (classifyUrl(text).kind === 'restricted') {
    throw bridgeError('GUARD_BLOCKED', classifyUrl(text).reason, 'Pick a normal web page instead.')
  }
  return url.toString()
}

/**
 * Refuse a page-level call on a URL no extension can script.
 *
 * @param raw - the tab's current URL.
 */
export function assertScriptable(raw) {
  const verdict = classifyUrl(raw)
  if (verdict.ok) return
  throw bridgeError('UNSUPPORTED_PAGE', `this tab shows ${raw || 'an unknown page'}: ${verdict.reason}`, 'Switch to a normal http(s) tab.')
}

/**
 * Apply the per-method policy to one call.
 *
 * @param method - RPC method name.
 * @param params - caller parameters (carrying the acknowledgements).
 * @param meta - `{ url?, allowSensitive?, allowCdp?, tabCount? }`.
 */
export function guardRequest(method, params = {}, meta = {}) {
  if (meta.url !== undefined && meta.url !== null && meta.url !== '') {
    if (method.startsWith('page.')) assertScriptable(meta.url)
  }
  if (SENSITIVE_METHODS.has(method) && meta.allowSensitive !== true) {
    auditEntry({ action: method, tabId: meta.tabId ?? null, verdict: 'deny', reason: 'needs allowSensitive: true' })
    throw bridgeError(
      'GUARD_BLOCKED',
      `${method} reads credentials; it needs allowSensitive: true`,
      'Set allowSensitive: true only when the user asked for cookies or storage.',
    )
  }
  if (CDP_SCRIPT_METHODS.has(method) && meta.allowCdp !== true) {
    auditEntry({ action: method, tabId: meta.tabId ?? null, verdict: 'deny', reason: 'needs allowCdp: true' })
    throw bridgeError(
      'GUARD_BLOCKED',
      'page.runJs executes arbitrary JavaScript; it needs allowCdp: true',
      'Set allowCdp: true when the user asked for custom JavaScript, otherwise use page.query.',
    )
  }
  if (needsCdp(method, params) && meta.cdpAllowed === false) {
    throw bridgeError(
      'CDP_DISABLED',
      `${method} needs the debugger permission`,
      'Open the extension popup and grant debugger access, then retry.',
    )
  }
  return true
}

/** Whether a method needs `allowSensitive` at all (used by tool descriptions). */
export function isSensitiveMethod(method) {
  return needsSensitive(method) || SENSITIVE_METHODS.has(method)
}

/** Whether a method needs `allowCdp`. */
export function isCdpMethod(method) {
  return needsCdp(method, {}) || CDP_SCRIPT_METHODS.has(method)
}

// ------------------------------------------------------------------- uploads

/**
 * Resolve a path through symlinks, tolerating a missing file.
 *
 * @returns the real path, or null when the path does not exist.
 */
function realOrNull(target) {
  try {
    return fs.realpathSync(target)
  } catch {
    return null
  }
}

/**
 * Decide whether one file may be handed to a page's file input.
 *
 * The order matters: resolve first, then compare against the real roots, so a
 * symlink inside an allowed directory cannot point outside it.
 *
 * @param raw - path the caller asked to upload.
 * @param cfg - `{ uploadRoots, maxUploadBytes }`.
 * @returns `{ ok: true, path, size }` or `{ ok: false, reason }`.
 */
export function checkUploadPath(raw, cfg = {}) {
  const roots = Array.isArray(cfg.uploadRoots) ? cfg.uploadRoots.filter((root) => typeof root === 'string' && root !== '') : []
  const maxBytes = Number.isFinite(cfg.maxUploadBytes) && cfg.maxUploadBytes > 0 ? cfg.maxUploadBytes : 25 * 1024 * 1024
  if (typeof raw !== 'string' || raw.trim() === '') return { ok: false, reason: 'empty path' }
  if (roots.length === 0) {
    return { ok: false, reason: 'no uploadRoots are configured, so every upload is refused' }
  }
  const resolved = realOrNull(path.resolve(raw))
  if (resolved === null) return { ok: false, reason: 'file does not exist' }
  const realRoots = roots.map((root) => realOrNull(path.resolve(root))).filter((root) => root !== null)
  if (realRoots.length === 0) return { ok: false, reason: 'none of the configured uploadRoots exist' }
  const inside = realRoots.some((root) => resolved === root || resolved.startsWith(root + path.sep))
  if (!inside) return { ok: false, reason: 'outside every configured uploadRoot' }
  const segments = resolved.split(path.sep)
  const hitDir = segments.find((segment) => SENSITIVE_DIRS.includes(segment))
  if (hitDir) return { ok: false, reason: `inside the sensitive directory ${hitDir}` }
  const extension = path.extname(resolved).toLowerCase()
  if (SENSITIVE_EXTENSIONS.includes(extension)) return { ok: false, reason: `sensitive file type ${extension}` }
  let stat
  try {
    stat = fs.statSync(resolved)
  } catch {
    return { ok: false, reason: 'file cannot be read' }
  }
  if (!stat.isFile()) return { ok: false, reason: 'not a regular file' }
  if (stat.size > maxBytes) return { ok: false, reason: `larger than ${maxBytes} bytes` }
  return { ok: true, path: resolved, size: stat.size }
}

/**
 * Directory the plugin keeps its own state in: `~/.dsh/browser-pilot`.
 *
 * The directory was called `browser-bridge` until the dsh-browser-pilot rename.
 * `ws-token` inside it is the secret an already configured extension presents in
 * its `hello` frame, so switching paths without adopting it would silently break
 * every working pairing string. `adoptLegacyStateDir()` copies the old files over
 * once, before anything reads them.
 *
 * `DSH_BROWSER_PILOT_STATE_DIR` exists for tests: they must not read or write the
 * real token, engine choice or audit log of the machine running them. The old
 * variable name is still honoured so an existing shell profile keeps working.
 */
/** Run the legacy adoption at most once per process. */
let legacyStateChecked = false

export function stateDir() {
  const override = process.env.DSH_BROWSER_PILOT_STATE_DIR || process.env.DSH_BROWSER_BRIDGE_STATE_DIR
  if (typeof override === 'string' && override !== '') return override
  const dir = path.join(os.homedir(), '.dsh', 'browser-pilot')
  if (!legacyStateChecked) {
    legacyStateChecked = true
    adoptLegacyStateDir(dir)
  }
  return dir
}

/** Files worth carrying over: the secret, the engine choice, the audit trail. */
const LEGACY_STATE_FILES = ['ws-token', 'engine.json', 'audit.log']

/**
 * Copy `~/.dsh/browser-bridge/*` into the new directory the first time it is used.
 *
 * Never overwrites: if the new directory already has a token, the old one is left
 * alone. Every failure is swallowed — a read-only or locked home must not stop the
 * plugin from booting, it just means the user re-pairs once.
 */
export function adoptLegacyStateDir(dir, legacy = path.join(os.homedir(), '.dsh', 'browser-bridge')) {
  try {
    if (path.resolve(legacy) === path.resolve(dir)) return false
    if (fs.existsSync(path.join(dir, 'ws-token'))) return false
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    let copied = 0
    for (const name of LEGACY_STATE_FILES) {
      const from = path.join(legacy, name)
      if (fs.existsSync(from)) {
        fs.copyFileSync(from, path.join(dir, name))
        copied += 1
      }
    }
    return copied > 0
  } catch {
    /* best effort: the caller will generate a fresh token if adoption failed */
    return false
  }
}

/**
 * Append-only audit log for upload attempts.
 *
 * Every attempt is recorded, allowed or not: the interesting question after an
 * incident is "what was tried", not "what succeeded". A failed write never
 * breaks the call — the log is evidence, not a gate.
 *
 * @param entry - `{ action, tabId, path, verdict, reason }`.
 * @param dir - override for tests.
 */
/**
 * Append one line to the audit trail.
 *
 * The trail is evidence, not a gate: a read-only or locked home must never turn a
 * refusal into a crash. Every guarded refusal is recorded, not just uploads —
 * "what was tried" is the interesting question after an incident, and a blocked
 * `runJs` or cookie read is exactly as interesting as a blocked upload.
 *
 * @param entry - `{ action, tabId?, path?, verdict, reason }`; `ts` is added here.
 * @param dir - override for tests.
 */
export function auditEntry(entry, dir = stateDir()) {
  const line = JSON.stringify({ ts: new Date().toISOString(), ...entry })
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    fs.appendFileSync(path.join(dir, 'audit.log'), line + '\n', { encoding: 'utf8', mode: 0o600 })
  } catch {
    /* the audit log is best effort; a read-only home must not break the call */
  }
  return line
}

/** Upload-specific shorthand for {@link auditEntry}. */
export function auditUpload(entry, dir = stateDir()) {
  return auditEntry({ action: 'upload', ...entry }, dir)
}

export default {
  classifyUrl,
  isScriptableUrl,
  assertNavigable,
  assertScriptable,
  guardRequest,
  checkUploadPath,
  auditUpload,
  auditEntry,
  stateDir,
  isSensitiveMethod,
  isCdpMethod,
}
