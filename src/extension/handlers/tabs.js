/**
 * Handlers for `tabs.*`: list, get, open, activate, close, reload, history.
 *
 * Closing the last tab of a window is the one destructive default: it needs
 * `allowClose: true`, so a model cannot empty the user's window by accident.
 *
 * @module dsh-browser-pilot/extension/handlers/tabs
 */

import { state } from '../state.js'
import { classifyUrl, getTab } from '../tabs.js'
import { bridgeError } from '../util.js'
export const tabHandlers = {
  'tabs.list': async () => {
    const tabs = await chrome.tabs.query({})
    return {
      tabs: tabs.map((tab) => ({
        tabId: tab.id,
        windowId: tab.windowId,
        // 1-based, matching what browser_switch_tab and the UIA engine use.
        index: Number.isInteger(tab.index) ? tab.index + 1 : null,
        url: tab.url || tab.pendingUrl || '',
        title: tab.title || '',
        active: tab.active === true,
        audible: tab.audible === true,
        status: tab.status || '',
        discarded: tab.discarded === true,
        pinned: tab.pinned === true,
        windowFocused: tab.active === true,
      })),
      count: tabs.length,
    }
  },

  'tabs.get': async (ctx) => {
    const tabId = await ctx.tabId()
    const tab = await getTab(tabId)
    if (!tab) throw bridgeError('TAB_NOT_FOUND', `no tab with id ${tabId}`, 'Run tabs.list to pick a live tabId.')
    return tab
  },

  'tabs.open': async (ctx) => {
    const url = String(ctx.params.url || '')
    // A blank tab is a legitimate staging ground; everything else must be http(s).
    if (url !== 'about:blank') {
      const verdict = classifyUrl(url)
      if (!verdict.ok) throw bridgeError('UNSUPPORTED_PAGE', verdict.message, verdict.hint)
    }
    const createInfo = { url, active: ctx.params.active !== false }
    if (Number.isInteger(ctx.params.windowId)) createInfo.windowId = ctx.params.windowId
    const tab = await chrome.tabs.create(createInfo)
    if (Number.isInteger(tab.id)) state.lastTabId = tab.id
    // Normalised on purpose. The raw `chrome.tabs.Tab` carries `id`, but every
    // other handler and the whole tool layer speak `tabId`; returning the raw
    // object made `browser_navigate {newTab:true}` answer "in tab ?" and left the
    // new tab out of the remembered state, so later calls hit the old tab.
    return {
      tabId: Number.isInteger(tab.id) ? tab.id : null,
      windowId: Number.isInteger(tab.windowId) ? tab.windowId : null,
      url: tab.url || tab.pendingUrl || url,
      title: tab.title || '',
      active: tab.active !== false,
    }
  },

  'tabs.activate': async (ctx) => {
    const tabId = await ctx.tabId()
    const tab = await chrome.tabs.update(tabId, { active: true })
    if (Number.isInteger(tab.windowId)) {
      try {
        await chrome.windows.update(tab.windowId, { focused: true })
      } catch {
        /* focusing a window is best effort: Chrome may refuse on a locked profile */
      }
    }
    return { tabId, active: true, windowId: tab.windowId }
  },

  'tabs.close': async (ctx) => {
    const tabId = await ctx.tabId()
    const tab = await getTab(tabId)
    if (!tab) throw bridgeError('TAB_NOT_FOUND', `no tab with id ${tabId}`, 'Run tabs.list to pick a live tabId.')
    if (ctx.params.allowClose === false) {
      throw bridgeError(
        'GUARD_BLOCKED',
        'closing was blocked because allowClose is false',
        'Pass allowClose:true when the close is intentional.',
      )
    }
    const siblings = await chrome.tabs.query({ windowId: tab.windowId })
    if (siblings.length <= 1 && ctx.params.allowClose !== true) {
      throw bridgeError(
        'GUARD_BLOCKED',
        'that is the last tab of its window',
        'Pass allowClose:true to close the window as well, or open another tab first.',
      )
    }
    await chrome.tabs.remove(tabId)
    if (state.lastTabId === tabId) state.lastTabId = null
    return { tabId, closed: true }
  },

  'tabs.reload': async (ctx) => {
    const tabId = await ctx.tabId()
    await chrome.tabs.reload(tabId, { bypassCache: ctx.params.bypassCache === true })
    return { tabId, reloaded: true, bypassCache: ctx.params.bypassCache === true }
  },

  'tabs.goBack': async (ctx) => {
    const tabId = await ctx.tabId()
    try {
      await chrome.tabs.goBack(tabId)
      return { tabId, navigated: true }
    } catch (e) {
      return { tabId, navigated: false, note: String((e && e.message) || e || 'no history entry') }
    }
  },

  'tabs.goForward': async (ctx) => {
    const tabId = await ctx.tabId()
    try {
      await chrome.tabs.goForward(tabId)
      return { tabId, navigated: true }
    } catch (e) {
      return { tabId, navigated: false, note: String((e && e.message) || e || 'no history entry') }
    }
  },
}
