/**
 * `page.cookies`: the one sensitive read that needs CDP.
 *
 * The protocol marks it `sensitive`, so the server has already refused the call
 * unless the model passed `allowSensitive`.
 *
 * @module dsh-browser-pilot/extension/handlers/sensitive
 */

import { cdp, ensureDebugger } from '../cdp.js'
import { runInPage } from '../page.js'
import { getTab } from '../tabs.js'
import { bridgeError } from '../util.js'
export const sensitiveHandlers = {
  // ----------------------------------------------------------- sensitive
  'page.cookies': async (ctx) => {
    const tabId = await ctx.tabId()
    await ensureDebugger(tabId)
    const tab = await getTab(tabId)
    const urls =
      Array.isArray(ctx.params.urls) && ctx.params.urls.length
        ? ctx.params.urls.map(String)
        : [((tab && (tab.url || tab.pendingUrl)) || '').trim()].filter(Boolean)
    if (!urls.length)
      throw bridgeError('UNSUPPORTED_PAGE', 'the tab has no http(s) URL to read cookies for', 'Navigate the tab to a normal page first.')
    const result = await cdp(tabId, 'Network.getCookies', { urls })
    const cookies = Array.isArray(result && result.cookies) ? result.cookies : []
    return { cookies, count: cookies.length, urls }
  },

  'page.storage': async (ctx) => runInPage(await ctx.tabId(), 'page.storage', ctx.params),
}
