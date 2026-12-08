/**
 * Handlers for the write methods — click, type, pressKey, scroll, select,
 * upload — and for `page.fetch`, which is the one network call the page itself
 * makes.
 *
 * `trusted: true` switches a call to CDP raw input; everything else stays in the
 * page so it works without the debugger permission. Upload is the one action
 * that always needs CDP, because only `DOM.setFileInputFiles` can put a real
 * path into a file input.
 *
 * `page.fetch` has two realms, and the difference is observable: the ISOLATED
 * world's `fetch` (content/fetch.js through the content script) is immune to a
 * page's `connect-src` and cannot be wrapped by the page, while `world:'main'`
 * runs the *same function body* in the page's realm so page interceptors and
 * `capture-main.js` see the request and DevTools files it under the page's own
 * context. Neither path touches `chrome.debugger`.
 *
 * @module dsh-browser-pilot/extension/handlers/acting
 */

import { cdp, ensureDebugger } from '../cdp.js'
import { pageFetch } from '../content/fetch.js'
import { trustedClick, trustedKey, trustedType } from '../input.js'
import { mapScriptError, refToSelector, runInPage, unwrapInPage } from '../page.js'
import { assertInjectable } from '../tabs.js'
import { bridgeError } from '../util.js'
export const actingHandlers = {
  // ------------------------------------------------------------- acting
  'page.click': async (ctx) => {
    const tabId = await ctx.tabId()
    if (ctx.params.trusted === true) return trustedClick(tabId, ctx.params)
    return runInPage(tabId, 'page.click', ctx.params)
  },

  'page.type': async (ctx) => {
    const tabId = await ctx.tabId()
    if (ctx.params.trusted === true) return trustedType(tabId, ctx.params)
    return runInPage(tabId, 'page.type', ctx.params)
  },

  'page.pressKey': async (ctx) => {
    const tabId = await ctx.tabId()
    if (ctx.params.trusted === true) return trustedKey(tabId, ctx.params)
    return runInPage(tabId, 'page.pressKey', ctx.params)
  },

  'page.scroll': async (ctx) => runInPage(await ctx.tabId(), 'page.scroll', ctx.params),
  'page.select': async (ctx) => runInPage(await ctx.tabId(), 'page.select', ctx.params),

  // ---------------------------------------------------------------- network
  'page.fetch': async (ctx) => {
    const tabId = await ctx.tabId()
    if (ctx.params.world === 'main') return fetchInMainWorld(tabId, ctx.params)
    return runInPage(tabId, 'page.fetch', ctx.params)
  },

  'page.upload': async (ctx) => {
    const tabId = await ctx.tabId()
    const files = Array.isArray(ctx.params.files) ? ctx.params.files.map(String) : []
    if (!files.length) throw bridgeError('BAD_REQUEST', 'page.upload needs at least one file path', 'Pass files: ["C:/path/to/input.png"].')
    await assertInjectable(tabId)
    let selector = typeof ctx.params.selector === 'string' ? ctx.params.selector : ''
    if (!selector && typeof ctx.params.ref === 'string' && ctx.params.ref) {
      selector = await refToSelector(tabId, ctx.params.ref)
    }
    if (!selector)
      throw bridgeError(
        'BAD_REQUEST',
        'page.upload needs selector or ref',
        'Take page.snapshot, then pass the ref of the <input type="file">.',
      )

    await ensureDebugger(tabId)
    const document_ = await cdp(tabId, 'DOM.getDocument', { depth: 0, pierce: false })
    const rootNodeId = document_ && document_.root ? document_.root.nodeId : 0
    if (!rootNodeId) throw bridgeError('INTERNAL', 'DOM.getDocument returned no root', 'Detach and attach the debugger, then retry.')
    const found = await cdp(tabId, 'DOM.querySelector', { nodeId: rootNodeId, selector })
    const nodeId = found && Number.isInteger(found.nodeId) ? found.nodeId : 0
    if (!nodeId)
      throw bridgeError(
        'ELEMENT_NOT_FOUND',
        `selector matched nothing: ${selector}`,
        'The element may be inside a closed shadow root, which CDP cannot reach either.',
      )
    try {
      await cdp(tabId, 'DOM.setFileInputFiles', { nodeId, files })
    } catch (e) {
      const message = String((e && e.message) || e)
      if (/not a file input|is not a file/i.test(message)) {
        throw bridgeError('ELEMENT_NOT_INTERACTABLE', message, 'Pass the selector of an <input type="file">.')
      }
      throw e
    }
    return { uploaded: files.length, selector, files }
  },
}

/**
 * Run `page.fetch` in the page's MAIN world.
 *
 * `pageFetch` is the same function body the ISOLATED path calls; `world:'main'`
 * only changes which realm executes it. The args carry `world:'main'` so the
 * answer says `via:'scripting-main'`, and `unwrapInPage` translates the page's
 * `{__error}` envelope exactly as it does for the ISOLATED dispatcher.
 *
 * @param tabId - target tab.
 * @param params - `page.fetch` parameters from the wire.
 */
async function fetchInMainWorld(tabId, params) {
  await assertInjectable(tabId)
  let results
  try {
    results = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: pageFetch,
      args: [{ ...(params || {}), world: 'main' }],
    })
  } catch (e) {
    throw mapScriptError(e)
  }
  return unwrapInPage(Array.isArray(results) && results[0] ? results[0].result : undefined)
}
