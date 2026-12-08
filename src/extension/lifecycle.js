/**
 * Service-worker lifecycle: listeners, the watchdog alarm, debugger events.
 *
 * Two rules are load-bearing. Debugger listeners are bound only when the
 * namespace exists — 2.0.x declared `debugger` optional, so touching
 * `chrome.debugger.onEvent` at boot threw and silently skipped every listener
 * after it, including `runtime.onMessage`. And every listener is registered in
 * one place so a boot regression is visible in `tests/extension-boot.test.js`.
 *
 * @module dsh-browser-pilot/extension/lifecycle
 */

import { appendCapture } from './capture.js'
import { clearIdle, describeRemoteObject, ensureBuffers, normalizeTimestamp, pushRing } from './cdp.js'
import { BUFFER_LIMIT, WATCHDOG_ALARM } from './config.js'
import { handlePopupMessage } from './popup.js'
import { connect, sendEvent, setLastError } from './socket.js'
import { state } from './state.js'
import { currentCaps, persistHeld, readAttachedTabs, writeAttachedTabs } from './storage.js'
// -------------------------------------------------------------- lifecycle

export async function ensureWatchdog() {
  try {
    const existing = await chrome.alarms.get(WATCHDOG_ALARM)
    if (existing) return
    await chrome.alarms.create(WATCHDOG_ALARM, { periodInMinutes: 1 })
  } catch (e) {
    setLastError(`alarm setup failed: ${String((e && e.message) || e)}`)
  }
}

export let debuggerListenersBound = false

/**
 * Bind the debugger event listeners only when the namespace really exists.
 *
 * History: 2.0.x declared `debugger` under `optional_permissions`, so before the
 * grant the whole namespace was absent; touching `chrome.debugger.onEvent` at boot
 * threw inside registerListeners() and silently skipped every listener registered
 * after it — including runtime.onMessage, so the popup never got a reply.
 *
 * 2.2.0 declares `debugger` as a required permission, because Chromium refuses to
 * hand it out at runtime: `chrome.permissions.request({permissions:['debugger']})`
 * rejects with "Only permissions specified in the manifest may be requested" even
 * when the key is in `optional_permissions`. The guard stays anyway — it costs one
 * `typeof` check and keeps boot alive on any browser/profile where the namespace
 * is still missing.
 */
export function bindDebuggerListeners() {
  const api = typeof chrome !== 'undefined' ? chrome.debugger : undefined
  if (debuggerListenersBound) return true
  if (!api || typeof api.onEvent?.addListener !== 'function' || typeof api.onDetach?.addListener !== 'function') return false
  /** @type {(source: chrome.debugger.Debuggee, method: string, params: any) => void} */
  const onDebuggerEvent = (source, method, params) => {
    const tabId = source && Number.isInteger(source.tabId) ? source.tabId : null
    if (tabId === null) return
    ensureBuffers(tabId)
    if (method === 'Runtime.consoleAPICalled') {
      const args = Array.isArray(params && params.args) ? params.args : []
      pushRing(state.consoleBuf, tabId, {
        ts: normalizeTimestamp(params && params.timestamp),
        level: String((params && params.type) || 'log'),
        source: 'runtime',
        text: args.map(describeRemoteObject).join(' ').slice(0, 4000),
        url: '',
        line: 0,
      })
      return
    }
    if (method === 'Log.entryAdded') {
      const entry = (params && params.entry) || {}
      pushRing(state.consoleBuf, tabId, {
        ts: normalizeTimestamp(entry.timestamp),
        level: String(entry.level || 'info'),
        source: String(entry.source || 'log'),
        text: String(entry.text || '').slice(0, 4000),
        url: String(entry.url || ''),
        line: Number.isInteger(entry.lineNumber) ? entry.lineNumber : 0,
      })
      return
    }
    if (method === 'Network.requestWillBeSent') {
      const request = (params && params.request) || {}
      if (params && params.requestId) {
        state.requestUrls.set(params.requestId, { url: String(request.url || ''), method: String(request.method || 'GET') })
        if (state.requestUrls.size > BUFFER_LIMIT * 2) {
          const oldest = state.requestUrls.keys().next()
          if (!oldest.done) state.requestUrls.delete(oldest.value)
        }
      }
      return
    }
    if (method === 'Network.loadingFailed') {
      const known = (params && params.requestId && state.requestUrls.get(params.requestId)) || {}
      pushRing(state.netBuf, tabId, {
        ts: Date.now(),
        url: String(known.url || ''),
        method: String(known.method || ''),
        status: 0,
        type: String((params && params.type) || ''),
        errorText: String((params && (params.errorText || params.blockedReason)) || 'loadingFailed'),
      })
      return
    }
    if (method === 'Network.responseReceived') {
      const response = (params && params.response) || {}
      const status = Number(response.status) || 0
      if (status >= 400) {
        pushRing(state.netBuf, tabId, {
          ts: Date.now(),
          url: String(response.url || ''),
          method: String(((params && params.requestId && state.requestUrls.get(params.requestId)) || {}).method || ''),
          status,
          type: String((params && params.type) || ''),
          errorText: String(response.statusText || `HTTP ${status}`),
        })
      }
    }
  }
  api.onEvent.addListener(onDebuggerEvent)

  /** @type {(source: chrome.debugger.Debuggee, reason: string) => void} */
  const onDebuggerDetach = (source, reason) => {
    const tabId = source && Number.isInteger(source.tabId) ? source.tabId : null
    if (tabId === null) return
    clearIdle(tabId)
    state.held.delete(tabId)
    void (async () => {
      const attachedTabs = await readAttachedTabs()
      await writeAttachedTabs(attachedTabs.filter((id) => id !== tabId))
      await persistHeld()
      sendEvent('debugger.detached', { tabId, reason: String(reason || 'unknown') })
    })()
  }
  api.onDetach.addListener(onDebuggerDetach)
  debuggerListenersBound = true
  return true
}

export function registerListeners() {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== WATCHDOG_ALARM) return
    void connect('watchdog')
  })

  for (const event of [chrome.permissions.onAdded, chrome.permissions.onRemoved]) {
    if (!event || typeof event.addListener !== 'function') continue
    event.addListener(() => {
      void (async () => {
        const capabilities = await currentCaps()
        sendEvent('capabilities.updated', { capabilities })
        if (capabilities.includes('debugger')) {
          bindDebuggerListeners()
          void connect('permissions')
        }
      })()
    })
  }

  bindDebuggerListeners()

  chrome.tabs.onRemoved.addListener((tabId, removeInfo) => {
    if (state.lastTabId === tabId) state.lastTabId = null
    clearIdle(tabId)
    state.held.delete(tabId)
    state.consoleBuf.delete(tabId)
    state.netBuf.delete(tabId)
    state.captureBuf.delete(tabId)
    sendEvent('tab.closed', {
      tabId,
      windowId: removeInfo ? removeInfo.windowId : null,
      isWindowClosing: Boolean(removeInfo && removeInfo.isWindowClosing),
    })
  })

  chrome.runtime.onInstalled.addListener(() => {
    void ensureWatchdog()
    void connect('installed')
  })

  chrome.runtime.onStartup.addListener(() => {
    void connect('startup')
  })

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== 'object' || typeof message.type !== 'string') return false
    // Capture entries arrive from the ISOLATED bridge on every captured
    // request; answering them would cost a round trip per request and the
    // sender never reads the reply. `sender.tab` is the tab the content script
    // runs in, which is the key the read uses.
    if (message.type === 'cap') {
      appendCapture(_sender && _sender.tab ? _sender.tab.id : null, message.entry)
      return false
    }
    handlePopupMessage(message).then(sendResponse, (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }))
    return true
  })
}
