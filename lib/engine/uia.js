/**
 * Engine B — the Windows UI Automation fallback.
 *
 * This is a *capability subset*, not an equivalent implementation. UIA sees a
 * browser window as a tree of accessibility controls: there is no DOM, no CSS
 * selector, no cookie jar, and no way to run JavaScript. A method that needs any
 * of those fails with ENGINE_UNSUPPORTED and a hint that names the engine that
 * can do it — half-working emulation costs more than an honest refusal.
 *
 * The work itself happens in `scripts/bctl.ps1`, reached through one of the two
 * transports next to this file: the warm host in `./uia/host.js` (default), or
 * the spawn-per-command path in `./uia/bctl.js`. Both are escape-hatchable, see
 * {@link createUiaEngine}: `DSH_UIA_ONESHOT=1` restores the one-shot path, and
 * `DSH_UIA_HOST_SCRIPT` / `DSH_UIA_HOST_COMMAND` point the manager at another
 * host script or executable.
 *
 * @module dsh-browser-pilot/engine/uia
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BridgeError, bridgeError } from '../protocol.js'
import { runBctl } from './uia/bctl.js'
import { createUiaHost } from './uia/host.js'

/** Browser process names bctl is allowed to drive. */
const BROWSER_PROCESS = /^(msedge|chrome|brave|vivaldi|opera|chromium|thorium|firefox|librewolf|arc)$/i

/** How long a resolved window stays usable. */
const WINDOW_CACHE_MS = 8_000

/** Write a payload to a temp file, run `fn`, always clean up. */
async function withTempText(text, fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsh-uia-'))
  const file = path.join(dir, 'payload.txt')
  writeFileSync(file, text, 'utf8')
  try {
    return await fn(file)
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      /* best effort */
    }
  }
}

/** `pid:handle` — the handle keeps bctl off a hidden leftover window of the same process. */
function specOf(row) {
  if (!row) return ''
  return row.handle ? `${row.pid}:${row.handle}` : String(row.pid)
}

/**
 * Whether an engine config asks for the spawn-per-call transport.
 *
 * `DSH_UIA_ONESHOT=1` is the documented escape hatch for a machine where the
 * host misbehaves: it restores exactly the pre-host code path — one
 * powershell.exe per bctl command, via {@link runBctl}.
 *
 * @param config - engine config; `oneshot: true` beats the environment.
 */
function oneShotEnabled(config) {
  if (config.oneshot === true) return true
  const flag = String(process.env.DSH_UIA_ONESHOT ?? '').toLowerCase()
  return flag === '1' || flag === 'true'
}

/**
 * Wrap bctl as an engine.
 *
 * @param config - `{ scriptPath, timeoutMs }`, plus the host options
 *   `{ hostCommand, hostArgs, hostScript, idleShutdownMs, oneshot }` documented
 *   at {@link createUiaHost} and `./uia/bctl.js` (`resolveLaunch`).
 */
export function createUiaEngine(config) {
  let cache = { at: 0, rows: [], chosen: null }
  // One host for the lifetime of the engine; null means one-shot mode.
  const host = oneShotEnabled(config) ? null : createUiaHost(config)

  /**
   * Run one bctl command line through the active transport.
   *
   * @param args - positional bctl arguments, without `--json`.
   * @param options - `{ timeoutMs, signal }`.
   * @returns the parsed JSON answer, in the shape the one-shot path returned.
   */
  function run(args, options = {}) {
    const timeoutMs = options.timeoutMs ?? config.timeoutMs
    if (host) return host.rpc('bctl', { argv: args }, { timeoutMs, signal: options.signal })
    return runBctl(args, { scriptPath: config.scriptPath, timeoutMs, signal: options.signal })
  }

  /** Browser windows bctl can see, filtered to real browsers. */
  async function windows(signal, { fresh = false } = {}) {
    if (!fresh && Date.now() - cache.at < WINDOW_CACHE_MS && cache.rows.length > 0) return cache.rows
    const result = await run(['browsers'], { signal })
    const rows = (Array.isArray(result) ? result : [result]).filter((row) => BROWSER_PROCESS.test(String(row?.process ?? '')))
    cache = { at: Date.now(), rows, chosen: cache.chosen }
    return rows
  }

  /** The window a call means: the frontmost real browser window. */
  async function target(signal) {
    const rows = await windows(signal)
    if (rows.length === 0) {
      throw bridgeError(
        'TAB_NOT_SPECIFIED',
        'no browser window is open',
        'Ask the user to open a browser window; the UIA engine never launches one.',
      )
    }
    const active = rows.find((row) => row.active && !row.dialog) ?? rows.find((row) => !row.dialog) ?? rows[0]
    cache.chosen = active
    return active
  }

  /** Run a command against the current window. */
  async function onWindow(args, options) {
    const window = await target(options.signal)
    const result = await run([args[0], specOf(window), ...args.slice(1)], {
      timeoutMs: options.timeoutMs,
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
    const tabArg = Number.isInteger(options.tabId) ? options.tabId : Number.isInteger(params.tabId) ? params.tabId : null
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
        const [title, url] = await Promise.all([onWindow(['title'], { signal }), onWindow(['url'], { signal })])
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
          await run(['click', String(params.x), String(params.y)], { signal })
          return { clicked: true, by: 'coordinate' }
        }
        throw bridgeError(
          'ELEMENT_NOT_FOUND',
          'UIA cannot use a CSS selector',
          'Pass text (an accessible name) or x/y coordinates, or switch to engine:extension.',
        )
      }
      case 'page.type': {
        const text = String(params.text ?? '')
        await withTempText(text, async (file) => {
          const window = await target(signal)
          await run(['type', '--file', file, '--pid', specOf(window)], { signal })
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
        await run(['scroll', String(x), String(y), String(delta)], { signal })
        return { x, y, deltaY: delta }
      }
      case 'page.wait': {
        if (params.selector || params.readyState || params.gone) {
          throw bridgeError(
            'ENGINE_UNSUPPORTED',
            'UIA waits on title, URL or visible text only',
            "Use engine:'extension' for selector or readyState waits.",
          )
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
        const result = await run(argv, { signal })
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
            results.push({
              n: index + 1,
              ok: false,
              ms: Date.now() - started,
              error: error instanceof BridgeError ? error.toJSON() : { code: 'INTERNAL', message: String(error?.message ?? error) },
            })
            if (params.stopOnError !== false) break
          }
        }
        return { steps: results }
      }
      default:
        throw bridgeError(
          'ENGINE_UNSUPPORTED',
          `${method} needs the extension engine`,
          "Set engine:'extension' (the UIA fallback has no DOM).",
        )
    }
  }

  return {
    name: 'uia',
    call,
    /** Stop the warm host; the UIA path stays usable and respawns on the next call. */
    dispose() {
      host?.dispose()
    },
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

export { createUiaHost, runBctl }

export default { createUiaEngine, createUiaHost, runBctl }
