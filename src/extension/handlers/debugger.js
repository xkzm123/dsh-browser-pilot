/**
 * Handlers for `debugger.*`: attach (optionally held), status, detach.
 *
 * `status` is the honest one: it reports the permission, the targets Chromium
 * knows about, which of them this extension owns, and which tabs are held.
 *
 * @module dsh-browser-pilot/extension/handlers/debugger
 */

import { clearIdle, detachDebugger, ensureDebugger } from '../cdp.js'
import { DEBUGGER_IDLE_MS, DEBUGGER_PROTOCOL } from '../config.js'
import { state } from '../state.js'
import { ensureHeldLoaded, persistHeld, readAttachedTabs, readHoldDefault } from '../storage.js'
import { assertInjectable } from '../tabs.js'
export const debuggerHandlers = {
  'debugger.attach': async (ctx) => {
    const tabId = await ctx.tabId()
    await ensureHeldLoaded()
    // An explicit hold wins; otherwise the popup's persisted default applies.
    const hold = typeof ctx.params.hold === 'boolean' ? ctx.params.hold : await readHoldDefault()
    if (hold) state.held.add(tabId)
    else state.held.delete(tabId)
    await persistHeld()
    await assertInjectable(tabId)
    await ensureDebugger(tabId)
    return { tabId, attached: true, hold: state.held.has(tabId), protocol: DEBUGGER_PROTOCOL, idleDetachMs: DEBUGGER_IDLE_MS }
  },

  'debugger.status': async () => {
    await ensureHeldLoaded()
    let granted = false
    try {
      granted = await chrome.permissions.contains({ permissions: ['debugger'] })
    } catch {
      granted = false
    }
    const attachedTabs = await readAttachedTabs()
    let targets = []
    if (granted) {
      try {
        targets = await chrome.debugger.getTargets()
      } catch {
        targets = []
      }
    }
    return {
      permission: granted,
      protocol: DEBUGGER_PROTOCOL,
      attached: attachedTabs,
      held: Array.from(state.held),
      targets: targets
        .filter((entry) => entry.type === 'page' || entry.attached === true)
        .map((entry) => ({
          tabId: Number.isInteger(entry.tabId) ? entry.tabId : null,
          type: entry.type || '',
          url: entry.url || '',
          title: entry.title || '',
          attached: entry.attached === true,
          owned: Number.isInteger(entry.tabId) && attachedTabs.includes(entry.tabId),
        })),
    }
  },

  'debugger.detach': async (ctx) => {
    const tabId = await ctx.tabId()
    await ensureHeldLoaded()
    const targets = await chrome.debugger.getTargets().catch(() => [])
    const target = targets.find((entry) => entry.tabId === tabId)
    if (!target || target.attached !== true) {
      clearIdle(tabId)
      state.held.delete(tabId)
      await persistHeld()
      return { tabId, detached: false, note: 'the debugger was not attached to that tab' }
    }
    return detachDebugger(tabId, 'explicit')
  },
}
