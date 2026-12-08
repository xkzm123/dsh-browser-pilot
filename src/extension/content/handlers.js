/**
 * The in-page method table.
 *
 * Keys are exactly the `page.*` names the worker dispatches; `verify-extension`
 * cross-checks the two sets so a method cannot exist on one side only.
 *
 * @module dsh-browser-pilot/extension/content/handlers
 */

import { click, pressKey, sampleStyles, scrollToOrBy, selectOption, typeInto } from './actions.js'
import { batch } from './batch.js'
import { MAX_HTML_CHARS, MAX_TEXT_CHARS } from './constants.js'
import { accessibleName, clamp, cssPath, deepQueryAll, roleOf, round, selectorIsValid, snapshot } from './dom.js'
import { CLOSED_SHADOW_HINT, fail } from './errors.js'
import { pageFetch } from './fetch.js'
import { queryOp, readStorage } from './query.js'
import { waitFor } from './wait.js'
export const HANDLERS = {
  'page.info': () => ({
    url: location.href,
    title: document.title,
    readyState: document.readyState,
    viewport: {
      width: Math.round(window.innerWidth),
      height: Math.round(window.innerHeight),
      dpr: round(window.devicePixelRatio || 1),
    },
    scroll: { x: round(window.scrollX), y: round(window.scrollY) },
    document: {
      width: Math.round((document.documentElement && document.documentElement.scrollWidth) || 0),
      height: Math.round((document.documentElement && document.documentElement.scrollHeight) || 0),
    },
    activeElement: (() => {
      const el = document.activeElement
      if (!el || el === document.body) return null
      return { tag: String(el.localName || ''), role: roleOf(el), name: accessibleName(el).slice(0, 80), selector: cssPath(el) }
    })(),
  }),

  'page.text': (params) => {
    const p = params || {}
    let el = document.body
    if (p.selector) {
      const invalid = selectorIsValid(p.selector)
      if (invalid) return fail('BAD_REQUEST', `invalid selector: ${invalid}`, 'Pass a valid CSS selector.')
      const found = deepQueryAll(p.selector)
      if (!found.length) return fail('ELEMENT_NOT_FOUND', `selector matched nothing: ${p.selector}`, CLOSED_SHADOW_HINT)
      el = found[0]
    }
    const raw = String(el ? el.innerText || el.textContent || '' : '')
    const maxChars = clamp(p.maxChars, 0, MAX_TEXT_CHARS, MAX_TEXT_CHARS)
    const text = raw.slice(0, maxChars)
    return {
      text,
      chars: raw.length,
      truncated: raw.length > maxChars,
      selector: p.selector || null,
      url: location.href,
      title: document.title,
    }
  },

  'page.html': (params) => {
    const p = params || {}
    let el = document.documentElement
    if (p.selector) {
      const invalid = selectorIsValid(p.selector)
      if (invalid) return fail('BAD_REQUEST', `invalid selector: ${invalid}`, 'Pass a valid CSS selector.')
      const found = deepQueryAll(p.selector)
      if (!found.length) return fail('ELEMENT_NOT_FOUND', `selector matched nothing: ${p.selector}`, CLOSED_SHADOW_HINT)
      el = found[0]
    }
    const outer = p.outer !== false
    const raw = String(outer ? el.outerHTML : el.innerHTML)
    const maxChars = clamp(p.maxChars, 0, MAX_HTML_CHARS, MAX_HTML_CHARS)
    const html = raw.slice(0, maxChars)
    return { html, chars: raw.length, truncated: raw.length > maxChars, outer, selector: p.selector || null }
  },

  'page.snapshot': (params) => snapshot(params),
  'page.query': (params) => queryOp(params),
  'page.meta': (params) => queryOp({ ...(params || {}), op: 'meta' }),
  // `pageFetch` answers `{__error}` with a bare code; `fail` re-derives
  // `retryable` from the catalogue, which the page function cannot import.
  'page.fetch': async (params) => {
    const result = await pageFetch(params)
    if (result && result.__error) {
      const body = result.__error
      return fail(body.code, body.message, body.hint)
    }
    return result
  },
  'page.storage': (params) => readStorage(params),
  'page.click': (params) => click(params),
  'page.type': (params) => typeInto(params),
  'page.pressKey': (params) => pressKey(params),
  'page.scroll': (params) => scrollToOrBy(params),
  'page.select': (params) => selectOption(params),
  'page.pixel': (params) => sampleStyles(params),
  'page.wait': (params) => waitFor(params),
  'page.batch': (params) => batch(params),
}
