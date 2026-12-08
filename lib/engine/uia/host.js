/**
 * The warm transport — one long-lived `scripts/uia-host.ps1` per engine.
 *
 * Starting powershell.exe, dot-sourcing BctlLib.ps1, Add-Type'ing the P/Invoke
 * shim and loading WPF's UI Automation assemblies is what a bctl call spends most
 * of its time on, and one tool call issues several of them. The host loads all of
 * that once and then answers one JSON object per line on stdin/stdout:
 *
 *   in   {"id":7,"method":"bctl","params":{"argv":["tabs","4242:7"]}}
 *   out  {"id":7,"ok":true,"result":[...]}
 *   out  {"id":7,"ok":false,"error":{"code":"BCTL_FAILED","message":"...","hint":""}}
 *
 * This module is that process's manager: lazy spawn, id-keyed queue, per-request
 * timeout, idle shutdown, crash detection and transparent respawn. Requests are
 * multiplexed, and concurrent calls cannot interleave — each request is one
 * `write()` of one complete line.
 *
 * @module dsh-browser-pilot/engine/uia/host
 */

import { spawn } from 'node:child_process'
import { BridgeError, bridgeError } from '../../protocol.js'
import { DEFAULT_TIMEOUT_MS, mapBctlError, resolveLaunch } from './bctl.js'

/** How long an unused host process is kept warm. */
const DEFAULT_IDLE_SHUTDOWN_MS = 120_000

/**
 * Wire code for "bctl threw".
 *
 * It is internal to the parent/child conversation and is always translated to a
 * catalogue code by {@link createUiaHost} before a caller can see it — the host
 * reports the same message the one-shot path reported, so both transports end up
 * in {@link mapBctlError}.
 */
const WIRE_BCTL_FAILED = 'BCTL_FAILED'

/** How much of the host's stderr is kept, to explain a crash without unbounded growth. */
const STDERR_TAIL_CHARS = 2_000

/** A finite positive number, or null. */
function positiveNumber(value) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : null
}

/**
 * Manage the long-lived UIA host process.
 *
 * One process per engine. Requests are multiplexed over its stdin/stdout and
 * correlated by a monotonic id; nothing is ever left hanging — in-flight calls
 * are rejected when the process dies, overruns its budget, or is disposed, and
 * the next call starts a fresh host. Concurrent calls cannot interleave: each
 * request is one `write()` of one complete line, and node never splits a queued
 * chunk from one writer.
 *
 * @param config - `{ scriptPath, timeoutMs, idleShutdownMs, hostCommand, hostArgs, hostScript }`.
 * @returns `{ rpc, kill, dispose, status }`.
 */
export function createUiaHost(config = {}) {
  const launch = resolveLaunch(config)
  const defaultTimeoutMs = positiveNumber(config.timeoutMs) ?? DEFAULT_TIMEOUT_MS
  const idleShutdownMs =
    positiveNumber(config.idleShutdownMs) ?? positiveNumber(process.env.DSH_UIA_HOST_IDLE_MS) ?? DEFAULT_IDLE_SHUTDOWN_MS

  /** @type {import('node:child_process').ChildProcess | null} */
  let child = null
  let idleTimer = null
  let exitHookBound = false
  let disposed = false
  let nextId = 0
  let calls = 0
  let spawns = 0
  let stderrTail = ''
  let lastExit = null
  /** @type {Map<number, { id: number, resolve: Function, reject: Function, done: boolean, timer: any, detachAbort: Function | null }>} */
  const pending = new Map()

  /** Keep only the tail of a chatty stream: the reason matters, the volume does not. */
  function keepTail(text) {
    return text.length > STDERR_TAIL_CHARS ? text.slice(-STDERR_TAIL_CHARS) : text
  }

  /**
   * The last non-empty stderr line, short enough to sit inside a tool result.
   *
   * @param text - accumulated stderr.
   */
  function brief(text) {
    const lines = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== '')
    const last = lines.length > 0 ? lines[lines.length - 1] : ''
    return last.length > 300 ? `${last.slice(0, 300)}…` : last
  }

  /** Kill the host if node exits before dispose() runs (Ctrl+C, plugin reload). */
  function onProcessExit() {
    if (!child) return
    try {
      child.kill()
    } catch {
      /* already gone */
    }
  }

  function clearIdle() {
    if (idleTimer) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
  }

  /** Arm the idle timer. Unref'd, so a warm host never keeps node alive by itself. */
  function touchIdle() {
    clearIdle()
    if (disposed || !child) return
    idleTimer = setTimeout(() => {
      idleTimer = null
      // A request still in flight owns the process; its own timeout will decide.
      if (!child || pending.size > 0) return
      kill('the UIA host was stopped after being idle')
    }, idleShutdownMs)
    idleTimer.unref?.()
  }

  /** Resolve or reject one queued request exactly once and drop it from the queue. */
  function settle(entry, error, value) {
    if (entry.done) return
    entry.done = true
    clearTimeout(entry.timer)
    if (entry.detachAbort) entry.detachAbort()
    pending.delete(entry.id)
    if (error) entry.reject(error)
    else entry.resolve(value)
    touchIdle()
  }

  /** Reject everything still queued, each with its own error instance (own stack). */
  function rejectAll(makeError) {
    for (const entry of [...pending.values()]) settle(entry, makeError())
  }

  /**
   * Stop the host and reject whatever it was still working on.
   *
   * Shared by dispose(), the idle timer and the timeout path: a host that hung,
   * idled out or was shut down must never leave a caller waiting, and a live
   * engine respawns it on the next request.
   *
   * @param reason - what to tell the callers that were dropped.
   */
  function kill(reason, hint = 'Retry the call: the next one starts a new UIA host.') {
    const proc = child
    child = null
    clearIdle()
    if (proc) {
      lastExit = { label: 'stopped by the engine', at: Date.now() }
      try {
        proc.stdin.end()
      } catch {
        /* already closed */
      }
      try {
        proc.kill()
      } catch {
        /* already gone */
      }
    }
    rejectAll(() => new BridgeError('SERVER_NOT_READY', reason, true, hint))
  }

  /**
   * The host exited on its own — crash, killed by the OS, or a failed spawn.
   *
   * A stale process (already replaced by a respawn) is ignored so it cannot
   * reject requests that belong to the current one.
   */
  function onGone(proc, label) {
    if (proc !== child) return
    child = null
    clearIdle()
    lastExit = { label, at: Date.now() }
    const detail = brief(stderrTail)
    rejectAll(
      () =>
        new BridgeError(
          'SERVER_NOT_READY',
          `the UIA host ${label}${detail ? `: ${detail}` : ''}`,
          true,
          'Retry the call: it starts a new host. If the host keeps exiting, run powershell.exe -File scripts/uia-host.ps1 by hand, or set DSH_UIA_ONESHOT=1.',
        ),
    )
  }

  /** Handle one response line; a line that is not ours is kept as diagnostics. */
  function acceptLine(line) {
    let message = null
    try {
      message = JSON.parse(line)
    } catch {
      stderrTail = keepTail(`${stderrTail}${line}\n`)
      return
    }
    const entry = pending.get(message?.id)
    if (!entry) {
      // The host reports its own start-up failure with a null id.
      if (message?.ok === false) {
        stderrTail = keepTail(`${stderrTail}${String(message.error?.message ?? message.error ?? '')}\n`)
      }
      return
    }
    if (message.ok === true) settle(entry, null, message.result)
    else settle(entry, hostError(message.error))
  }

  /**
   * Map the host's error envelope onto the protocol's vocabulary.
   *
   * @param payload - `{ code, message, hint }` from the host.
   */
  function hostError(payload) {
    const body = payload && typeof payload === 'object' ? payload : {}
    if (body.code === WIRE_BCTL_FAILED) return mapBctlError(String(body.message ?? 'bctl failed'))
    // Everything else is already a catalogue code (BAD_REQUEST, TIMEOUT, …);
    // BridgeError.from keeps unknown codes INTERNAL instead of leaking them.
    return BridgeError.from(body)
  }

  /** Spawn the host if it is not running. */
  function ensureHost() {
    if (child) return child
    if (disposed) {
      throw bridgeError('SERVER_NOT_READY', 'the UIA engine was disposed', 'Re-enable the plugin to get a new engine.')
    }
    let proc
    try {
      proc = spawn(launch.command, [...launch.args, launch.script], {
        // A console window flashing on every click is worse than the latency.
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      throw new BridgeError(
        'SERVER_NOT_READY',
        `could not start the UIA host: ${error.message}`,
        true,
        'Set DSH_UIA_ONESHOT=1 to fall back to one powershell.exe per call.',
      )
    }
    child = proc
    spawns += 1
    stderrTail = ''
    let buffered = ''
    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', (chunk) => {
      buffered += chunk
      for (;;) {
        const newline = buffered.indexOf('\n')
        if (newline < 0) break
        const line = buffered.slice(0, newline).replace(/\r$/, '')
        buffered = buffered.slice(newline + 1)
        if (line.trim() !== '') acceptLine(line)
      }
    })
    proc.stderr.setEncoding('utf8')
    proc.stderr.on('data', (chunk) => {
      stderrTail = keepTail(stderrTail + chunk)
    })
    // A dead child surfaces as EPIPE on write; the exit handler owns the
    // rejection, so the stream's own error is only noise.
    proc.stdin.on('error', () => {})
    proc.on('error', (error) => onGone(proc, `could not be started (${error.message})`))
    proc.on('exit', (code, signal) => onGone(proc, `exited (${signal ?? `code ${code}`})`))
    if (!exitHookBound) {
      exitHookBound = true
      process.once('exit', onProcessExit)
    }
    return proc
  }

  /**
   * Send one request and resolve with its `result`.
   *
   * @param method - `'bctl'` for a command line, `'ping'` for a liveness check.
   * @param params - `{ argv }` for bctl.
   * @param options - `{ timeoutMs, signal }`; the timeout defaults to the configured budget.
   * @returns the host's `result` value, in bctl's own shape.
   */
  function rpc(method, params = {}, options = {}) {
    const timeoutMs = positiveNumber(options.timeoutMs) ?? defaultTimeoutMs
    return new Promise((resolve, reject) => {
      let proc
      try {
        proc = ensureHost()
      } catch (error) {
        reject(error)
        return
      }
      const id = ++nextId
      calls += 1
      const entry = { id, resolve, reject, done: false, timer: null, detachAbort: null }
      pending.set(id, entry)
      entry.timer = setTimeout(() => {
        settle(
          entry,
          new BridgeError(
            'TIMEOUT',
            `bctl ${params?.argv?.[0] ?? method} timed out after ${timeoutMs}ms`,
            true,
            'Retry, or raise timeoutMs.',
          ),
        )
        // A host that overran its budget is usually wedged inside UI Automation.
        // The one-shot path killed its process on timeout too, and leaving a
        // wedged host alive would fail every later call as well.
        kill('the UIA host was stopped after a request timed out')
      }, timeoutMs)
      if (options.signal) {
        if (options.signal.aborted) {
          settle(entry, new BridgeError('TIMEOUT', 'the call was cancelled', true))
          return
        }
        const onAbort = () => settle(entry, new BridgeError('TIMEOUT', 'the call was cancelled', true))
        options.signal.addEventListener('abort', onAbort, { once: true })
        entry.detachAbort = () => options.signal.removeEventListener('abort', onAbort)
      }
      try {
        // One write per complete line. Cancelling or aborting one call leaves the
        // host alive on purpose: a shared process must not drop another caller's
        // work, and the late answer is discarded as an unknown id.
        proc.stdin.write(`${JSON.stringify({ id, method, params })}\n`, 'utf8')
      } catch (error) {
        settle(
          entry,
          new BridgeError(
            'SERVER_NOT_READY',
            `the UIA host refused the request: ${error.message}`,
            true,
            'Retry the call: it starts a new host.',
          ),
        )
        return
      }
      touchIdle()
    })
  }

  /** Stop the host and refuse further work. */
  function dispose() {
    if (disposed) return
    disposed = true
    kill('the UIA engine was disposed', 'Re-enable the plugin to start a new UIA engine.')
    if (exitHookBound) {
      process.removeListener('exit', onProcessExit)
      exitHookBound = false
    }
  }

  /** What the manager is doing right now. */
  function status() {
    return {
      running: Boolean(child),
      pid: child?.pid ?? null,
      pending: pending.size,
      calls,
      spawns,
      idleShutdownMs,
      lastExit,
    }
  }

  return { rpc, kill, dispose, status }
}
