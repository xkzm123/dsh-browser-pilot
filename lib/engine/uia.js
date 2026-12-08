/**
 * Engine B — the Windows UI Automation fallback.
 *
 * This is a *capability subset*, not an equivalent implementation. UIA sees a
 * browser window as a tree of accessibility controls: there is no DOM, no CSS
 * selector, no cookie jar, and no way to run JavaScript. A method that needs any
 * of those fails with ENGINE_UNSUPPORTED and a hint that names the engine that
 * can do it — half-working emulation costs more than an honest refusal.
 *
 * The work itself still happens in `scripts/bctl.ps1` (UI Automation +
 * SendInput). This module only translates RPC methods into bctl command lines
 * and normalises the answers to the shapes the tools render.
 *
 * @module dsh-browser-pilot/engine/uia
 */

import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BridgeError, bridgeError } from '../protocol.js'

/** Browser process names bctl is allowed to drive. */
const BROWSER_PROCESS = /^(msedge|chrome|brave|vivaldi|opera|chromium|thorium|firefox|librewolf|arc)$/i

/** How long a resolved window stays usable. */
const WINDOW_CACHE_MS = 8_000

/**
 * Run one bctl command.
 *
 * @param args - positional arguments, without `--json`.
 * @param options - `{ scriptPath, timeoutMs, signal }`.
 * @returns the parsed JSON answer.
 */
export function runBctl(args, options) {
  const { scriptPath, timeoutMs = 60_000, signal } = options
  const argv = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, ...args, '--json']
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', argv, { windowsHide: true })
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
      if (error) reject(error)
      else resolve(value)
    }
    const timer = setTimeout(() => {
      try { child.kill() } catch { /* already gone */ }
      finish(new BridgeError('TIMEOUT', `bctl ${args[0] ?? ''} timed out after ${timeoutMs}ms`, true, 'Retry, or raise timeoutMs.'))
    }, timeoutMs)
    const onAbort = () => {
      try { child.kill() } catch { /* already gone */ }
      finish(new BridgeError('TIMEOUT', 'the call was cancelled', true))
    }
    if (signal) {
      if (signal.aborted) return onAbort()
      signal.addEventListener('abort', onAbort, { once: true })
    }
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', (error) => finish(new BridgeError('INTERNAL', `could not run powershell: ${error.message}`)))
    child.on('close', (code) => {
      const lines = stdout.split(/\r?\n/).filter((line) => line.trim() !== '')
      const last = lines.length > 0 ? lines[lines.length - 1] : ''
      let parsed = null
      try { parsed = JSON.parse(last) } catch { /* not json */ }
      if (parsed && parsed.ok === false) {
        return finish(mapBctlError(parsed, stderr))
      }
      if (parsed) return finish(null, parsed)
      if (code !== 0) {
        return finish(new BridgeError('INTERNAL', stderr.trim() || stdout.trim() || `bctl exited with ${code}`))
      }
      return finish(null, { ok: true })
    })
  })
}

/** Turn a bctl failure into the protocol's vocabulary. */
function mapBctlError(parsed, stderr) {
  const message = String(parsed.error ?? stderr ?? 'bctl failed')
  if (/no document node|document node not found|page still loading/i.test(message)) {
    // Chromium exposes its accessibility tree for the focused window only, so a
    // background tab reads as "no Document node". That is a retry with a fix,
    // not an internal fault.
    return new BridgeError(
      'FRAME_MISSING',
      message,
      true,
      'Bring the browser window to the front and retry; for DOM reads switch to engine:"extension" — UIA sees no document of a background window.',
    )
  }
  if (/not found|no element|nothing matched|could not find/i.test(message)) {
    return new BridgeError('ELEMENT_NOT_FOUND', message, true, 'Re-run browser_snapshot; UIA names change when the page does.')
  }
  if (/not visible|offscreen|hidden/i.test(message)) {
    return new BridgeError('ELEMENT_NOT_VISIBLE', message, true, 'Scroll the element into view first.')
  }
  if (/front|foreground/i.test(message)) {
    return new BridgeError('ELEMENT_NOT_INTERACTABLE', message, true, 'The window could not be brought to the front; ask the user to un-minimise it.')
  }
  return new BridgeError('INTERNAL', message)
}

/** Write a payload to a temp file, run `fn`, always clean up. */
async function withTempText(text, fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsh-uia-'))
  const file = path.join(dir, 'payload.txt')
  writeFileSync(file, text, 'utf8')
  try {
    return await fn(file)
  } finally {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
  }
}

/** `pid:handle` — the handle keeps bctl off a hidden leftover window of the same process. */
function specOf(row) {
  if (!row) return ''
  return row.handle ? `${row.pid}:${row.handle}` : String(row.pid)
}

/**
 * Wrap bctl as an engine.
 *
 * @param config - `{ scriptPath, timeoutMs }`.
 */
export function createUiaEngine(config) {
  let cache = { at: 0, rows: [], chosen: null }

  /** Browser windows bctl can see, filtered to real browsers. */
  async function windows(signal, { fresh = false } = {}) {
    if (!fresh && Date.now() - cache.at < WINDOW_CACHE_MS && cache.rows.length > 0) return cache.rows
    const result = await runBctl(['browsers'], { scriptPath: config.scriptPath, timeoutMs: config.timeoutMs, signal })
    const rows = (Array.isArray(result) ? result : [result]).filter((row) => BROWSER_PROCESS.test(String(row?.process ?? '')))
    cache = { at: Date.now(), rows, chosen: cache.chosen }
    return rows
  }

  /** The window a call means: the frontmost real browser window. */
  async function target(signal) {
    const rows = await windows(signal)
    if (rows.length === 0) {
      throw bridgeError('TAB_NOT_SPECIFIED', 'no browser window is open', 'Ask the user to open a browser window; the UIA engine never launches one.')
    }
    const active = rows.find((row) => row.active && !row.dialog) ?? rows.find((row) => !row.dialog) ?? rows[0]
    cache.chosen = active
    return active
  }

  /** Run a command against the current window. */
  async function onWindow(args, options) {
    const window = await target(options.signal)
    const result = await runBctl([args[0], specOf(window), ...args.slice(1)], {
      scriptPath: config.scriptPath,
      timeoutMs: options.timeoutMs ?? config.timeoutMs,
      signal: options.signal,
    })
    return { window, result }
  }

  /**
   * Honour an explicit tab index before a DOM-ish read.
   *
   * UI Automation has no per-tab handle: `bctl text` reads whichever tab the
   * window currently shows. Silently reading a different tab than the caller
   * asked for is worse than refusing, and an id from the extension engine
   * (564794953) is not an index at all — that used to surface as
   * `INTERNAL: no Document node found` from the PowerShell layer.
   *
   * @returns the index now showing, or null when the caller named no tab.
   */
  async function focusTab(tabArg, signal) {
    if (tabArg === null || tabArg === undefined) return null
    const index = Number(tabArg)
    const { result } = await onWindow(['tabs'], { signal })
    const rows = Array.isArray(result) ? result : [result]
    // The ceiling is however many browser tabs the window really has, capped at 9
    // because switching is a CTRL+n keypress. Hard-coding 9 here used to disagree
    // with tabs.list, which happily returned page-level pagination widgets too.
    const max = Math.min(rows.length > 0 ? rows.length : 9, 9)
    if (!Number.isInteger(index) || index < 1 || index > max) {
      throw bridgeError(
        'TAB_NOT_FOUND',
        `UIA can only reach tabs 1..${max}; got ${String(tabArg)}`,
        "Run browser_tabs for the 1-based index under engine:'uia', or switch to engine:'extension' for the extension's tab ids.",
      )
    }
    const current = rows.find((row) => row.selected)
    if (current && Number(current.index) === index) return index
    await onWindow(['tab', String(index)], { signal })
    return index
  }

  /**
   * Translate one RPC method into bctl.
   *
   * Every branch returns the same shape the extension engine returns, so the
   * tool layer never branches on the engine.
   */
  async function call(method, params = {}, options = {}) {
    const signal = options.signal
    // UIA addresses tabs by 1-based index, never by the extension's tab id. The
    // router passes the target in `options.tabId`; tools that put `tabId` in the
    // params directly are honoured too.
    const tabArg = Number.isInteger(options.tabId)
      ? options.tabId
      : (Number.isInteger(params.tabId) ? params.tabId : null)
    switch (method) {
      case 'tabs.list':
      case 'tabs.get': {
        const { window, result } = await onWindow(['tabs'], { signal })
        const rows = Array.isArray(result) ? result : [result]
        const tabs = rows.map((row) => ({
          tabId: Number(row.index),
          windowId: Number(window.pid),
          url: null,
          title: String(row.name ?? ''),
          active: Boolean(row.selected),
          index: Number(row.index),
        }))
        if (method === 'tabs.get') {
          const wanted = tabArg ?? tabs.find((tab) => tab.active)?.tabId
          const found = tabs.find((tab) => tab.tabId === Number(wanted))
          if (!found) throw bridgeError('TAB_NOT_FOUND', `no tab ${wanted} in this window`, 'Run browser_tabs to list the tabs.')
          return found
        }
        return { tabs }
      }
      case 'tabs.activate': {
        const wanted = Number(tabArg ?? params.tabId)
        if (!Number.isInteger(wanted)) {
          throw bridgeError(
            'TAB_NOT_FOUND',
            "tabs.activate needs a 1-based index under engine:'uia'",
            'Pass the tabId browser_tabs returned, or switch to engine:extension.',
          )
        }
        const index = await focusTab(wanted, signal)
        return { activated: index, note: 'UIA switched by index; tab identity is approximate' }
      }
      case 'tabs.close': {
        if (params.allowClose !== true) {
          throw bridgeError('GUARD_BLOCKED', 'closing a tab needs allowClose: true', 'Set allowClose only when closing is the goal.')
        }
        await onWindow(['closetab', '--allow-close'], { signal })
        return { closed: true }
      }
      case 'tabs.reload': {
        await onWindow(['key', 'F5'], { signal })
        return { reloaded: true, note: 'UIA reloads with F5; the cache is not bypassed' }
      }
      case 'tabs.open': {
        await onWindow(['newtab'], { signal })
        if (params.url) await onWindow(['nav', params.url], { signal })
        return { opened: true, url: params.url ?? 'about:blank', note: 'UIA opened a tab in the existing window' }
      }
      case 'page.navigate': {
        const { result } = await onWindow(['nav', String(params.url)], { signal })
        return { url: result.url ?? params.url, reused: Boolean(result.reused) }
      }
      case 'page.info': {
        await focusTab(tabArg, signal)
        const [title, url] = await Promise.all([
          onWindow(['title'], { signal }),
          onWindow(['url'], { signal }),
        ])
        return {
          url: String(url.result.url ?? ''),
          title: String(title.result.title ?? ''),
          readyState: null,
          viewport: null,
          note: 'UIA exposes title and URL only',
        }
      }
      case 'page.text': {
        await focusTab(tabArg, signal)
        const { result } = await onWindow(['text'], { signal })
        const text = String(result.text ?? '')
        return { text, chars: text.length, truncated: false }
      }
      case 'page.snapshot': {
        await focusTab(tabArg, signal)
        const argv = ['uia']
        if (params.type) argv.push('--type', String(params.type))
        if (params.pattern) argv.push('--pattern', String(params.pattern))
        argv.push('--limit', String(params.limit ?? 120))
        const { result } = await onWindow(argv, { signal })
        const rows = Array.isArray(result) ? result : [result]
        const nodes = rows.map((row) => ({
          ref: null,
          role: String(row.type ?? ''),
          name: String(row.name ?? ''),
          tag: null,
          rect: row.cx === -1 ? null : { x: Number(row.cx), y: Number(row.cy), w: 0, h: 0 },
          visible: row.cx !== -1,
          disabled: null,
          selector: null,
        }))
        return { generation: 0, nodes, note: 'UIA nodes carry screen coordinates, not refs or selectors' }
      }
      case 'page.click': {
        if (params.text) {
          await focusTab(tabArg, signal)
          const argv = ['clickel', String(params.text)]
          if (params.type) argv.push('--type', String(params.type))
          await onWindow(argv, { signal })
          return { clicked: true, by: 'name' }
        }
        if (Number.isFinite(params.x) && Number.isFinite(params.y)) {
          await runBctl(['click', String(params.x), String(params.y)], { scriptPath: config.scriptPath, timeoutMs: config.timeoutMs, signal })
          return { clicked: true, by: 'coordinate' }
        }
        throw bridgeError('ELEMENT_NOT_FOUND', 'UIA cannot use a CSS selector', 'Pass text (an accessible name) or x/y coordinates, or switch to engine:extension.')
      }
      case 'page.type': {
        const text = String(params.text ?? '')
        await withTempText(text, async (file) => {
          const window = await target(signal)
          await runBctl(['type', '--file', file, '--pid', specOf(window)], { scriptPath: config.scriptPath, timeoutMs: config.timeoutMs, signal })
        })
        return { typed: text.length, chars: text.length }
      }
      case 'page.pressKey': {
        await onWindow(['key', String(params.combo)], { signal })
        return { combo: params.combo }
      }
      case 'page.scroll': {
        const x = Number.isFinite(params.x) ? params.x : 0
        const y = Number.isFinite(params.y) ? params.y : 0
        const delta = Number.isFinite(params.deltaY) ? -params.deltaY : 0
        await runBctl(['scroll', String(x), String(y), String(delta)], { scriptPath: config.scriptPath, timeoutMs: config.timeoutMs, signal })
        return { x, y, deltaY: delta }
      }
      case 'page.wait': {
        if (params.selector || params.readyState || params.gone) {
          throw bridgeError('ENGINE_UNSUPPORTED', 'UIA waits on title, URL or visible text only', "Use engine:'extension' for selector or readyState waits.")
        }
        const argv = ['wait']
        if (params.text) argv.push('--text', String(params.text))
        else if (params.urlMatch) argv.push('--url', String(params.urlMatch))
        argv.push('--timeout', String(params.timeoutMs ?? 10_000))
        const { result } = await onWindow(argv, { signal })
        if (result.matched === false) {
          throw new BridgeError('TIMEOUT', String(result.error ?? 'condition not met'), true, String(result.hint ?? ''))
        }
        return { matched: true, elapsedMs: Number(result.elapsedMs ?? 0) }
      }
      case 'page.screenshot': {
        const argv = ['shot']
        if (params.file) argv.push('--file', String(params.file))
        const result = await runBctl(argv, { scriptPath: config.scriptPath, timeoutMs: config.timeoutMs, signal })
        return { path: result.file ?? params.file ?? 'shot.png', note: 'UIA captures the window, not the page' }
      }
      case 'page.batch': {
        const steps = Array.isArray(params.steps) ? params.steps : []
        const results = []
        for (const [index, step] of steps.entries()) {
          const started = Date.now()
          try {
            if (!step || typeof step !== 'object') throw bridgeError('BAD_REQUEST', 'each step needs a method')
            const value = await call(step.method, step.params ?? {}, options)
            results.push({ n: index + 1, ok: true, ms: Date.now() - started, result: value })
          } catch (error) {
            results.push({ n: index + 1, ok: false, ms: Date.now() - started, error: error instanceof BridgeError ? error.toJSON() : { code: 'INTERNAL', message: String(error?.message ?? error) } })
            if (params.stopOnError !== false) break
          }
        }
        return { steps: results }
      }
      default:
        throw bridgeError('ENGINE_UNSUPPORTED', `${method} needs the extension engine`, "Set engine:'extension' (the UIA fallback has no DOM).")
    }
  }

  return {
    name: 'uia',
    call,
    status() {
      return {
        engine: 'uia',
        connected: cache.rows.length > 0,
        platform: process.platform,
        windows: cache.rows.map((row) => ({ pid: row.pid, process: row.process, title: row.title, active: row.active })),
        note: 'UIA is a capability subset: no DOM, no cookies, no JavaScript.',
      }
    },
  }
}

export default { createUiaEngine, runBctl }
