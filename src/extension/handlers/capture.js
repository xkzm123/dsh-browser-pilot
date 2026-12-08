/**
 * Handlers for `page.capture*`: start, read and pause the MAIN-world collector.
 *
 * These are the non-debugger counterparts of `page.networkErrors`, kept separate
 * on purpose so the difference stays visible in the method table: nothing here
 * attaches CDP, so a DevTools session on the tab changes nothing.
 *
 * @module dsh-browser-pilot/extension/handlers/capture
 */

import { captureRead, captureStart, captureStop } from '../capture.js'

export const captureHandlers = {
  'page.captureStart': async (ctx) => captureStart(await ctx.tabId()),
  'page.captureRead': async (ctx) => captureRead(await ctx.tabId(), ctx.params),
  'page.captureStop': async (ctx) => captureStop(await ctx.tabId()),
}
