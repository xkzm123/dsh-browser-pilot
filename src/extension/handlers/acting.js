/**
 * Handlers for the write methods: click, type, pressKey, scroll, select, upload.
 *
 * `trusted: true` switches a call to CDP raw input; everything else stays in the
 * page so it works without the debugger permission. Upload is the one action
 * that always needs CDP, because only `DOM.setFileInputFiles` can put a real
 * path into a file input.
 *
 * @module dsh-browser-pilot/extension/handlers/acting
 */

import { cdp, ensureDebugger } from '../cdp.js'
import { trustedClick, trustedKey, trustedType } from '../input.js'
import { refToSelector, runInPage } from '../page.js'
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

  // Sending a request stays in the content-script channel: `page.runJs` would
  // need the debugger, and a DevTools session on the tab already owns it.
  'page.fetch': async (ctx) => runInPage(await ctx.tabId(), 'page.fetch', ctx.params),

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
