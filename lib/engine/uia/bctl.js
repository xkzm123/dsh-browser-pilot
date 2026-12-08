/**
 * The one-shot bctl transport — one powershell.exe per command.
 *
 * `scripts/bctl.ps1` is the command front-end: it dot-sources `BctlLib.ps1`,
 * Add-Type's the P/Invoke shim, loads WPF's UI Automation assemblies, runs one
 * command and prints one JSON answer. This module is the Node side of that
 * contract — where the script lives, how to launch it, and how to read its
 * failure vocabulary.
 *
 * It serves two callers: the `DSH_UIA_ONESHOT=1` fallback itself, and the warm
 * host in `host.js`, which is started from the launch description resolved here.
 * One place decides which executable, which arguments and which script, so the
 * two transports cannot drift apart.
 *
 * @module dsh-browser-pilot/engine/uia/bctl
 */

import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BridgeError } from '../../protocol.js'

/** The host script that speaks the JSON-line protocol, shipped next to bctl.ps1. */
const HOST_SCRIPT_NAME = 'uia-host.ps1'

/** The packaged host, for callers that supply no scriptPath at all. */
const PACKAGED_HOST_SCRIPT = fileURLToPath(new URL(`../../../scripts/${HOST_SCRIPT_NAME}`, import.meta.url))

/** Arguments that make powershell.exe run a script without the user profile. */
const POWERSHELL_HOST_ARGS = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File']

/** Default budget for one bctl run when the caller names none. */
export const DEFAULT_TIMEOUT_MS = 60_000

/**
 * Run one bctl command in a freshly spawned powershell.exe.
 *
 * This is the original transport and stays the `DSH_UIA_ONESHOT=1` fallback: one
 * process per call, one JSON answer per process. New code should go through the
 * warm host in `host.js`, which pays the start-up cost once.
 *
 * @param args - positional arguments, without `--json`.
 * @param options - `{ scriptPath, timeoutMs, signal }`.
 * @returns the parsed JSON answer.
 */
export function runBctl(args, options) {
  const { scriptPath, timeoutMs = DEFAULT_TIMEOUT_MS, signal } = options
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
      try {
        child.kill()
      } catch {
        /* already gone */
      }
      finish(new BridgeError('TIMEOUT', `bctl ${args[0] ?? ''} timed out after ${timeoutMs}ms`, true, 'Retry, or raise timeoutMs.'))
    }, timeoutMs)
    const onAbort = () => {
      try {
        child.kill()
      } catch {
        /* already gone */
      }
      finish(new BridgeError('TIMEOUT', 'the call was cancelled', true))
    }
    if (signal) {
      if (signal.aborted) return onAbort()
      signal.addEventListener('abort', onAbort, { once: true })
    }
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    child.on('error', (error) => finish(new BridgeError('INTERNAL', `could not run powershell: ${error.message}`)))
    child.on('close', (code) => {
      const lines = stdout.split(/\r?\n/).filter((line) => line.trim() !== '')
      const last = lines.length > 0 ? lines[lines.length - 1] : ''
      let parsed = null
      try {
        parsed = JSON.parse(last)
      } catch {
        /* not json */
      }
      if (parsed && parsed.ok === false) {
        return finish(mapBctlError(String(parsed.error ?? stderr ?? 'bctl failed')))
      }
      if (parsed) return finish(null, parsed)
      if (code !== 0) {
        return finish(new BridgeError('INTERNAL', stderr.trim() || stdout.trim() || `bctl exited with ${code}`))
      }
      return finish(null, { ok: true })
    })
  })
}

/**
 * Turn a bctl failure message into the protocol's vocabulary.
 *
 * Shared by both transports: the one-shot path passes the `error` field of
 * bctl's own `{"ok":false,...}` line, the host passes the exception message it
 * caught. Same text in, same code/retryability/hint out.
 *
 * @param message - what bctl said went wrong.
 */
export function mapBctlError(message) {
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
    return new BridgeError(
      'ELEMENT_NOT_INTERACTABLE',
      message,
      true,
      'The window could not be brought to the front; ask the user to un-minimise it.',
    )
  }
  return new BridgeError('INTERNAL', message)
}

/** A non-blank string, or null. Used to layer option → env → default. */
function nonEmpty(value) {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

/**
 * Parse a JSON string array out of an environment variable.
 *
 * @param value - raw environment value, possibly undefined.
 * @returns the argv, or null when it is unset or not a JSON array.
 */
function envArgv(value) {
  if (!nonEmpty(value)) return null
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.map(String) : null
  } catch {
    return null
  }
}

/**
 * Decide which executable, arguments and script a host process runs.
 *
 * Precedence is option → environment → default. The environment layer is the
 * documented injection point for the test suite (a fake host that needs no
 * PowerShell) and for pointing the engine at a non-default host such as a
 * pwsh build:
 *
 * - `hostCommand` / `DSH_UIA_HOST_COMMAND` — executable, default `powershell.exe`
 * - `hostArgs` / `DSH_UIA_HOST_ARGS` — JSON array placed before the script path
 * - `hostScript` / `DSH_UIA_HOST_SCRIPT` — the script itself, default
 *   `uia-host.ps1` next to `scriptPath`
 *
 * @param config - engine config.
 * @returns `{ command, args, script }`.
 */
export function resolveLaunch(config) {
  const command = nonEmpty(config.hostCommand) ?? nonEmpty(process.env.DSH_UIA_HOST_COMMAND) ?? 'powershell.exe'
  const args = Array.isArray(config.hostArgs)
    ? config.hostArgs.map(String)
    : (envArgv(process.env.DSH_UIA_HOST_ARGS) ?? POWERSHELL_HOST_ARGS)
  const script =
    nonEmpty(config.hostScript) ??
    nonEmpty(process.env.DSH_UIA_HOST_SCRIPT) ??
    (nonEmpty(config.scriptPath) ? path.join(path.dirname(config.scriptPath), HOST_SCRIPT_NAME) : PACKAGED_HOST_SCRIPT)
  return { command, args, script }
}
