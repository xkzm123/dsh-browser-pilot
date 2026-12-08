/**
 * The chrome.debugger layer: attach, command, retry, detach.
 *
 * Everything expensive is deliberate. Attach is lazy, commands time out (a
 * dropped CDP callback used to hang the tool call for the caller's whole
 * budget), a detached session is forgotten and retried after a fresh attach,
 * and an attached tab is released after `DEBUGGER_IDLE_MS` unless held.
 *
 * @module dsh-browser-pilot/extension/cdp
 */

import { BUFFER_LIMIT, CDP_COMMAND_TIMEOUT_MS, CDP_RETRY_ATTEMPTS, DEBUGGER_IDLE_MS, DEBUGGER_PROTOCOL } from './config.js'
import { state } from './state.js'
import { ensureHeldLoaded, persistHeld, readAttachedTabs, writeAttachedTabs } from './storage.js'
import { bridgeError, sleep } from './util.js'
// -------------------------------------------------------------------- CDP

export function mapCdpError(message, method) {
  const text = String(message || 'debugger command failed')
  if (/No target with given id|No tab with id/i.test(text)) return bridgeError('TAB_NOT_FOUND', text, 'Run tabs.list to pick a live tabId.')
  if (/Another debugger|already attached/i.test(text)) {
    return bridgeError('DEBUGGER_ALREADY_ATTACHED', text, 'Close DevTools on that tab first.')
  }
  if (/Detached while handling command|Target closed|Session closed|Inspected target navigated/i.test(text)) {
    return bridgeError(
      'CDP_DETACHED',
      `${method}: ${text}`,
      'The document changed under the command. The call re-attaches and retries automatically; if it still fails, tabs.activate the tab and retry.',
    )
  }
  if (/Not attached|Debugger is not attached/i.test(text)) {
    return bridgeError('DEBUGGER_ATTACH_FAILED', text, 'Call debugger.attach again, then retry.')
  }
  if (/wasn't found|not found|Method not found/i.test(text)) {
    return bridgeError('CDP_DISABLED', `${method}: ${text}`, 'This browser does not expose that CDP domain.')
  }
  return bridgeError('INTERNAL', `${method}: ${text}`, 'Retry the call; if it repeats, detach and attach the debugger.')
}

export function cdp(tabId, method, params, options = {}) {
  touchIdle(tabId)
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : CDP_COMMAND_TIMEOUT_MS
  return new Promise((resolve, reject) => {
    let settled = false
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            if (settled) return
            settled = true
            reject(
              bridgeError(
                'CDP_TIMEOUT',
                `${method} did not answer within ${timeoutMs} ms`,
                'The tab may be frozen or its renderer is being replaced. Activate it (tabs.activate) and retry.',
              ),
            )
          }, timeoutMs)
        : null
    const settle = (fn, value) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      fn(value)
    }
    try {
      chrome.debugger.sendCommand({ tabId }, method, params || {}, (result) => {
        const lastError = chrome.runtime.lastError
        if (lastError) {
          settle(reject, mapCdpError(lastError.message, method))
          return
        }
        settle(resolve, result)
      })
    } catch (e) {
      settle(reject, mapCdpError(String((e && e.message) || e), method))
    }
  })
}

export async function ensureDebugger(tabId) {
  await ensureHeldLoaded()
  let granted = false
  try {
    granted = await chrome.permissions.contains({ permissions: ['debugger'] })
  } catch {
    granted = false
  }
  if (!granted) {
    throw bridgeError(
      'CDP_DISABLED',
      'the debugger permission has not been granted',
      'Open the extension popup and press "授权 debugger", then retry.',
    )
  }

  let targets = []
  try {
    targets = await chrome.debugger.getTargets()
  } catch (e) {
    throw bridgeError('DEBUGGER_ATTACH_FAILED', String((e && e.message) || e), 'Reload the extension, then retry.')
  }
  const target = targets.find((entry) => entry.tabId === tabId)
  const attachedTabs = await readAttachedTabs()

  if (target && target.attached) {
    if (attachedTabs.includes(tabId)) {
      // Ours already: reuse it and push the idle deadline out.
      touchIdle(tabId)
      return
    }
    throw bridgeError(
      'DEBUGGER_ALREADY_ATTACHED',
      'another debugger (DevTools or a different extension) owns this tab',
      'Close DevTools on that tab, then retry.',
    )
  }

  try {
    await chrome.debugger.attach({ tabId }, DEBUGGER_PROTOCOL)
  } catch (e) {
    const message = String((e && e.message) || e)
    if (/Another debugger/i.test(message)) {
      throw bridgeError('DEBUGGER_ALREADY_ATTACHED', message, 'Close DevTools on that tab, then retry.')
    }
    throw bridgeError('DEBUGGER_ATTACH_FAILED', message, 'Retry once; if it repeats, reload the tab.')
  }

  await writeAttachedTabs([...attachedTabs, tabId])
  ensureBuffers(tabId)

  // UNVERIFIED: Q3 — whether an attached debugger keeps the service worker alive.
  // The code assumes it does not: onDetach is treated as a normal event and every
  // CDP call re-attaches lazily through ensureDebugger.

  // Start filling the console/network ring buffers right away: a domain enabled
  // later has already missed everything that happened before.
  for (const domain of ['Runtime.enable', 'Log.enable', 'Network.enable']) {
    try {
      await cdp(tabId, domain, {})
    } catch {
      /* one domain refusing must not fail the attach */
    }
  }
  touchIdle(tabId)
}

export function touchIdle(tabId) {
  const timer = state.idleTimers.get(tabId)
  if (timer) {
    clearTimeout(timer)
    state.idleTimers.delete(tabId)
  }
  if (state.held.has(tabId)) return
  // UNVERIFIED: Q2 — whether the "正在调试此浏览器" banner disappears immediately on
  // an idle detach. The timer is 30 s so the banner is not permanent by accident.
  const handle = setTimeout(() => {
    state.idleTimers.delete(tabId)
    void detachDebugger(tabId, 'idle')
  }, DEBUGGER_IDLE_MS)
  state.idleTimers.set(tabId, handle)
}

export function clearIdle(tabId) {
  const timer = state.idleTimers.get(tabId)
  if (timer) clearTimeout(timer)
  state.idleTimers.delete(tabId)
}

export async function detachDebugger(tabId, reason) {
  clearIdle(tabId)
  try {
    await chrome.debugger.detach({ tabId })
  } catch {
    /* not attached any more: onDetach may have fired already */
  }
  const attachedTabs = await readAttachedTabs()
  await writeAttachedTabs(attachedTabs.filter((id) => id !== tabId))
  state.held.delete(tabId)
  await persistHeld()
  return { tabId, detached: true, reason: reason || 'explicit' }
}

/**
 * Drop our own bookkeeping for a tab whose CDP session the browser already tore
 * down. `chrome.debugger.getTargets()` can still report the tab as attached in
 * that window (the record and the reality disagree), and then every later
 * `ensureDebugger()` takes the "we already own it" path and sends commands into a
 * dead session — which is how a capture used to hang instead of failing.
 */
export async function forgetDebugger(tabId) {
  clearIdle(tabId)
  try {
    await chrome.debugger.detach({ tabId })
  } catch {
    /* the session is gone already; the records are what need clearing */
  }
  const attachedTabs = await readAttachedTabs()
  await writeAttachedTabs(attachedTabs.filter((id) => id !== tabId))
  return { tabId }
}

/**
 * Run one CDP-backed operation, re-attaching and retrying when the session is
 * dropped mid-command.
 *
 * A navigation, a frozen renderer and a competing DevTools session all arrive as
 * "Detached while handling command" or as a command that never calls back. Those
 * are transient by nature, so the operation is worth running again — but only
 * after the stale attach is forgotten, otherwise the retry hits the same dead
 * session. Anything else is rethrown untouched.
 *
 * @param tabId - tab the operation targets.
 * @param run - `(attempt) => Promise`; receives the 1-based attempt number.
 * @param attempts - total tries, including the first.
 */
export async function withReattach(tabId, run, attempts = CDP_RETRY_ATTEMPTS) {
  let lastError = null
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await run(attempt)
    } catch (e) {
      lastError = e
      const code = e && e.code
      const retryable = code === 'CDP_DETACHED' || code === 'CDP_TIMEOUT' || code === 'DEBUGGER_ATTACH_FAILED'
      if (!retryable || attempt === attempts) break
      await forgetDebugger(tabId)
      await sleep(80 * attempt)
      try {
        await ensureDebugger(tabId)
      } catch {
        /* the next attempt reports why attaching failed */
      }
    }
  }
  throw lastError
}

export function ensureBuffers(tabId) {
  if (!state.consoleBuf.has(tabId)) state.consoleBuf.set(tabId, [])
  if (!state.netBuf.has(tabId)) state.netBuf.set(tabId, [])
}

export function pushRing(map, tabId, entry) {
  let list = map.get(tabId)
  if (!list) {
    list = []
    map.set(tabId, list)
  }
  list.push(entry)
  if (list.length > BUFFER_LIMIT) list.splice(0, list.length - BUFFER_LIMIT)
}

export function describeRemoteObject(object) {
  if (!object || typeof object !== 'object') return ''
  if (typeof object.value === 'string') return object.value
  if (object.value !== undefined) {
    try {
      return JSON.stringify(object.value)
    } catch {
      return String(object.value)
    }
  }
  if (typeof object.unserializableValue === 'string') return object.unserializableValue
  if (typeof object.description === 'string') return object.description
  return typeof object.type === 'string' ? object.type : ''
}

export function normalizeTimestamp(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return Date.now()
  return n > 1e12 ? Math.round(n) : Math.round(n * 1000)
}
