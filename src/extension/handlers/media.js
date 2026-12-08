/**
 * Screenshots, `page.runJs`, and the console/network error buffers.
 *
 * These are the "inspect what the page actually did" methods: all four need the
 * debugger, and all four truncate what they return so one call cannot blow the
 * model's context.
 *
 * @module dsh-browser-pilot/extension/handlers/media
 */

import { readBuffer } from '../buffers.js'
import { cdp, ensureDebugger, mapCdpError } from '../cdp.js'
import { RUN_JS_LIMIT_BYTES, SCREENSHOT_MAX_EDGE } from '../config.js'
import { runInPage } from '../page.js'
import { DEFAULT_REQUEST_TIMEOUT_MS } from '../protocol.js'
import { truncateRunJs } from '../runjs.js'
import { applyMaxEdge, captureFullPage, captureViewport } from '../screenshot.js'
import { bridgeError, clamp } from '../util.js'
export const mediaHandlers = {
  // -------------------------------------------------------- media / debug
  'page.screenshot': async (ctx) => {
    const tabId = await ctx.tabId()
    const format = ctx.params.format === 'png' ? 'png' : 'jpeg'
    const quality = clamp(ctx.params.quality, 1, 100, 70)
    const fullPage = ctx.params.fullPage === true
    // Plan §0: a screenshot is jpeg/quality 70 with a 4096 px longest edge by
    // default, which is what keeps a full-page capture under the 8 MB ceiling.
    const maxEdge = Number.isFinite(ctx.params.maxEdge) ? clamp(ctx.params.maxEdge, 64, 8192, SCREENSHOT_MAX_EDGE) : SCREENSHOT_MAX_EDGE
    const shot = fullPage ? await captureFullPage(tabId, format, quality) : await captureViewport(tabId, format, quality)
    const final = await applyMaxEdge(shot, maxEdge, format, quality)
    const notes = [fullPage ? 'captured through CDP with captureBeyondViewport' : 'captured from the visible viewport']
    if (final.scaled === true) notes.push(`downscaled to ${final.width}x${final.height} (maxEdge ${maxEdge})`)
    if (final.note) notes.push(final.note)
    return {
      format,
      width: final.width,
      height: final.height,
      bytes: final.bytes,
      dataUrl: final.dataUrl,
      fullPage,
      via: final.via,
      maxEdge,
      scaled: final.scaled === true,
      file: typeof ctx.params.file === 'string' ? ctx.params.file : null,
      note: notes.join('; '),
    }
  },

  'page.pixel': async (ctx) => runInPage(await ctx.tabId(), 'page.pixel', ctx.params),

  'page.runJs': async (ctx) => {
    const tabId = await ctx.tabId()
    await ensureDebugger(tabId)
    const code = String(ctx.params.code || '')
    if (!code) throw bridgeError('BAD_REQUEST', 'page.runJs needs code', 'Pass a JS expression or statement list.')
    const timeoutMs = clamp(ctx.params.timeoutMs, 0, 120_000, DEFAULT_REQUEST_TIMEOUT_MS)
    let evaluated
    try {
      evaluated = await cdp(tabId, 'Runtime.evaluate', {
        expression: code,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
        timeout: timeoutMs,
      })
    } catch (e) {
      if (e && e.code) throw e
      throw mapCdpError(String((e && e.message) || e), 'Runtime.evaluate')
    }
    const details = evaluated && evaluated.exceptionDetails ? evaluated.exceptionDetails : null
    const remote = evaluated && evaluated.result ? evaluated.result : {}
    const exception = details
      ? {
          text: String((details.exception && details.exception.description) || details.text || 'exception'),
          line: Number.isInteger(details.lineNumber) ? details.lineNumber : 0,
          column: Number.isInteger(details.columnNumber) ? details.columnNumber : 0,
        }
      : null
    let value = remote.value
    if (value === undefined && typeof remote.unserializableValue === 'string') value = remote.unserializableValue
    const packed = truncateRunJs(value)
    return {
      value: packed.value,
      type: remote.type || typeof value,
      truncated: packed.truncated,
      bytes: packed.bytes,
      json: packed.json === true,
      exception,
      note: packed.truncated ? `result truncated to ${RUN_JS_LIMIT_BYTES} bytes` : '',
    }
  },

  'page.consoleErrors': async (ctx) => {
    const tabId = await ctx.tabId()
    await ensureDebugger(tabId)
    return readBuffer('console', tabId, ctx.params)
  },

  'page.networkErrors': async (ctx) => {
    const tabId = await ctx.tabId()
    await ensureDebugger(tabId)
    return readBuffer('network', tabId, ctx.params)
  },
}
