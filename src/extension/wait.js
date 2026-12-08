/**
 * Waiting for a navigation or a readyState, without being fooled by the old page.
 *
 * A document being left is already `complete`, so `page.navigate` records its
 * `timeOrigin` first and this module rejects samples from it. That identity
 * check is the fix for "navigation reported the previous page".
 *
 * @module dsh-browser-pilot/extension/wait
 */

import { readyStateInPage } from './page.js'
import { bridgeError, sleep } from './util.js'
/**
 * How long `page.navigate` waits for the new navigation to become visible
 * before it trusts the current document. Same-document navigations (a hash
 * change) and instant cache hits never fire `status: 'loading'`, so this is a
 * grace period, not an error.
 */
export const NAV_START_GRACE_MS = 4_000

/**
 * Resolve as soon as `tabId` starts a navigation away from `beforeUrl`.
 *
 * The listener must exist before `chrome.tabs.update` is awaited: the update
 * promise resolves before the new document commits, and a listener attached
 * afterwards misses the event entirely.
 *
 * @returns `'loading' | 'url' | 'timeout' | 'unavailable'`.
 */
export function watchNavigationStart(tabId, beforeUrl, graceMs) {
  return new Promise((resolve) => {
    let settled = false
    let timer = null
    const finish = (reason) => {
      if (settled) return
      settled = true
      try {
        chrome.tabs.onUpdated.removeListener(onUpdated)
      } catch {
        /* worker torn down */
      }
      if (timer) clearTimeout(timer)
      resolve(reason)
    }
    const onUpdated = (id, info, tab) => {
      if (id !== tabId) return
      if (info && info.status === 'loading') return finish('loading')
      const next = (info && info.url) || (tab && (tab.url || tab.pendingUrl)) || ''
      if (next && next !== beforeUrl) finish('url')
    }
    try {
      chrome.tabs.onUpdated.addListener(onUpdated)
    } catch {
      return finish('unavailable')
    }
    timer = setTimeout(() => finish('timeout'), Math.max(200, graceMs))
  })
}

/**
 * One scriptable sample of the tab's current document.
 *
 * `timeOrigin` identifies the document itself: the one being replaced keeps
 * answering `complete` while the new navigation commits, and only its origin
 * value tells the two apart (a URL comparison cannot — a reload keeps the URL).
 *
 * @returns `{ readyState, timeOrigin, href }`, or null when the tab is not
 * scriptable right now.
 */
export async function samplePage(tabId) {
  try {
    const results = await chrome.scripting.executeScript({ target: { tabId }, world: 'ISOLATED', func: readyStateInPage })
    const sample = Array.isArray(results) && results[0] ? results[0].result : null
    if (!sample || typeof sample !== 'object') return null
    return sample
  } catch {
    return null
  }
}

/**
 * Poll until the tab reaches `waitUntil`.
 *
 * @param staleOrigin - `timeOrigin` of the document that was showing when the
 *   navigation started; samples from it are the *previous* page and are ignored.
 */
export async function waitForReadyState(tabId, waitUntil, timeoutMs, staleOrigin) {
  const started = Date.now()
  for (;;) {
    const sample = await samplePage(tabId)
    if (sample) {
      const settled = waitUntil === 'domcontentloaded' ? sample.readyState !== 'loading' : sample.readyState === 'complete'
      const sameDocument = Number.isFinite(staleOrigin) && sample.timeOrigin === staleOrigin
      if (settled && !sameDocument) return sample.readyState
    }
    if (Date.now() - started >= timeoutMs) {
      throw bridgeError(
        'TIMEOUT',
        `page.navigate did not reach ${waitUntil} within ${timeoutMs} ms`,
        'Pass waitUntil:"none" and poll page.wait instead.',
      )
    }
    await sleep(150)
  }
}
