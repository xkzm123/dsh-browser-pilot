/**
 * The read-only page methods, all dispatched in-page.
 *
 * They are one-liners on purpose: the interesting code is in the content script
 * (`snapshot`, `query`, `text`), and the worker only resolves the tab.
 *
 * @module dsh-browser-pilot/extension/handlers/reading
 */

import { runInPage } from '../page.js'
export const readingHandlers = {
  // ------------------------------------------------------------ reading
  'page.info': async (ctx) => runInPage(await ctx.tabId(), 'page.info', ctx.params),
  'page.text': async (ctx) => runInPage(await ctx.tabId(), 'page.text', ctx.params),
  'page.html': async (ctx) => runInPage(await ctx.tabId(), 'page.html', ctx.params),
  'page.snapshot': async (ctx) => runInPage(await ctx.tabId(), 'page.snapshot', ctx.params),
  'page.query': async (ctx) => runInPage(await ctx.tabId(), 'page.query', ctx.params),
  'page.meta': async (ctx) => runInPage(await ctx.tabId(), 'page.meta', ctx.params),
}
