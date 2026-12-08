/**
 * The `page.capture` handler: start, read or stop the MAIN-world collector.
 *
 * All three actions resolve the tab the same way and delegate to `../capture.js`;
 * the split exists so the protocol table, the handler table and the tool layer
 * can be checked against each other (`scripts/verify-extension.mjs`).
 *
 * @module dsh-browser-pilot/extension/handlers/capture
 */

import { captureRead, captureStart, captureStop } from '../capture.js'
import { bridgeError } from '../util.js'
export const captureHandlers = {
  // ---------------------------------------------------------------- capture
  'page.capture': async (ctx) => {
    const tabId = await ctx.tabId()
    const action = ctx.params.action
    if (action === 'start') return captureStart(tabId)
    if (action === 'stop') return captureStop(tabId)
    if (action === 'read') return captureRead(tabId, ctx.params)
    // The protocol enum already refuses anything else; a batch step from an
    // older client is the one path that reaches here with a bad value.
    throw bridgeError('BAD_REQUEST', `unknown page.capture action: ${String(action)}`, "Use 'start', 'read' or 'stop'.")
  },
}
