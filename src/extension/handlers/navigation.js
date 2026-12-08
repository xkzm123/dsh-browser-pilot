/**
 * Handlers for `page.navigate` and `page.wait`.
 *
 * Navigate arms the `tabs.onUpdated` listener *before* the update and samples
 * the document it is leaving, because `tabs.update` resolves while the old
 * document is still the one on screen — the bug that once reported the previous
 * page's URL as the result of a navigation.
 *
 * @module dsh-browser-pilot/extension/handlers/navigation
 */

import { runWaitResilient } from '../page.js'
import { DEFAULT_REQUEST_TIMEOUT_MS } from '../protocol.js'
import { state } from '../state.js'
import { classifyUrl, getTab } from '../tabs.js'
import { bridgeError, clamp } from '../util.js'
import { NAV_START_GRACE_MS, samplePage, waitForReadyState, watchNavigationStart } from '../wait.js'
export const navigationHandlers = {
  'page.navigate': async (ctx) => {
    const tabId = await ctx.tabId()
    const url = String(ctx.params.url || '')
    const verdict = classifyUrl(url)
    if (!verdict.ok) throw bridgeError('UNSUPPORTED_PAGE', verdict.message, verdict.hint)
    const waitUntil = typeof ctx.params.waitUntil === 'string' ? ctx.params.waitUntil : 'none'
    const timeoutMs = clamp(ctx.params.timeoutMs, 0, 120_000, DEFAULT_REQUEST_TIMEOUT_MS)
    const before = await getTab(tabId)
    const beforeUrl = (before && (before.url || before.pendingUrl)) || ''
    // Identity of the document on screen right now, so the readiness poll can
    // tell it apart from the one the navigation is about to install.
    const staleSample = waitUntil === 'none' ? null : await samplePage(tabId)
    const staleOrigin = staleSample ? staleSample.timeOrigin : undefined
    // Subscribe *before* awaiting the update. `chrome.tabs.update` resolves as
    // soon as the navigation is accepted, while the old document is still the
    // one in the tab — and already `complete`. Waiting on readyState alone
    // therefore sampled the previous page and reported its URL and title as the
    // result of this navigation.
    const started = watchNavigationStart(tabId, beforeUrl, Math.min(timeoutMs || NAV_START_GRACE_MS, NAV_START_GRACE_MS))
    await chrome.tabs.update(tabId, { url })
    state.lastTabId = tabId
    const navigation = await started
    if (waitUntil === 'none') return { tabId, url, navigated: true, waited: 'none', navigation }
    const readyState = await waitForReadyState(tabId, waitUntil, timeoutMs, staleOrigin)
    const tab = await getTab(tabId)
    return {
      tabId,
      // `pendingUrl` first: while a navigation is in flight it names the
      // destination, whereas `url` still names the page being left.
      url: (tab && (tab.pendingUrl || tab.url)) || url,
      title: (tab && tab.title) || '',
      readyState,
      waited: waitUntil,
      navigation,
    }
  },

  'page.wait': async (ctx) => {
    const tabId = await ctx.tabId()
    return runWaitResilient(tabId, ctx.params)
  },
}
