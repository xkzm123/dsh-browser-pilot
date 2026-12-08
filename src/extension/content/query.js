/**
 * The one `page.query` dispatcher plus storage and cookie reads.
 *
 * `page.query` folds a dozen small read/write operations (items, attrs, text,
 * click, fill, cookies, storage, elementAt, styles…) into one shape so a model
 * can explore a page without a new RPC per idea. The edit ops (setText, setHtml,
 * setAttr, removeAttr, setStyle, remove) are the Elements-panel half: they
 * change the live DOM from the page itself, so they work even when DevTools
 * already owns the tab's debugger session. `page.storage` is separate because
 * the protocol marks it sensitive.
 *
 * @module dsh-browser-pilot/extension/content/query
 */

import { click, sampleStyles, scrollToOrBy, typeInto } from './actions.js'
import { DEFAULT_QUERY_LIMIT, MAX_HTML_CHARS, MAX_TEXT_CHARS } from './constants.js'
import {
  accessibleName,
  clamp,
  collapse,
  cssEscape,
  cssPath,
  deepQueryAll,
  isDisabled,
  isVisible,
  limitChars,
  rectOf,
  resolveElement,
  roleOf,
  selectorIsValid,
} from './dom.js'
import { fail } from './errors.js'
// --------------------------------------------------------------------- query

export function readStorage(params) {
  const p = params || {}
  const which = p.store === 'session' ? sessionStorage : localStorage
  const op = typeof p.op === 'string' ? p.op : 'get'
  try {
    if (op === 'keys') {
      const keys = []
      for (let i = 0; i < which.length; i += 1) keys.push(which.key(i))
      return { store: p.store === 'session' ? 'session' : 'local', keys, count: keys.length }
    }
    if (op === 'clear') {
      which.clear()
      return { store: p.store === 'session' ? 'session' : 'local', cleared: true }
    }
    if (op === 'remove') {
      if (!p.key) return fail('BAD_REQUEST', 'storage remove needs a key', 'Pass key.')
      which.removeItem(p.key)
      return { store: p.store === 'session' ? 'session' : 'local', removed: p.key }
    }
    if (op === 'set') {
      if (!p.key) return fail('BAD_REQUEST', 'storage set needs a key', 'Pass key and value.')
      which.setItem(p.key, p.value == null ? '' : String(p.value))
      return { store: p.store === 'session' ? 'session' : 'local', key: p.key, bytes: String(p.value == null ? '' : p.value).length }
    }
    if (p.key) {
      const value = which.getItem(p.key)
      return { store: p.store === 'session' ? 'session' : 'local', key: p.key, value, found: value !== null }
    }
    const items = {}
    for (let i = 0; i < which.length; i += 1) {
      const key = which.key(i)
      if (key !== null) items[key] = which.getItem(key)
    }
    return { store: p.store === 'session' ? 'session' : 'local', items, count: Object.keys(items).length }
  } catch (e) {
    return fail(
      'PERMISSION_DENIED',
      String((e && e.message) || e),
      'Storage is blocked by the page (sandboxed frame or storage partitioning).',
    )
  }
}

export function parseCookies(raw) {
  return String(raw || '')
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const at = part.indexOf('=')
      if (at < 0) return { name: part, value: '' }
      return { name: part.slice(0, at), value: part.slice(at + 1) }
    })
}

export function ancestorsOf(el, depth) {
  const out = []
  let node = el
  let level = 0
  while (node && level <= depth) {
    out.push({
      depth: level,
      tag: String(node.localName || ''),
      role: roleOf(node),
      name: accessibleName(node).slice(0, 80),
      selector: cssPath(node),
      rect: rectOf(node),
    })
    node = node.parentElement
    level += 1
  }
  return out
}

export function queryOp(params) {
  const p = params || {}
  const op = typeof p.op === 'string' ? p.op : ''
  const limit = clamp(p.limit, 1, 1000, DEFAULT_QUERY_LIMIT)

  switch (op) {
    case 'title':
      return { title: document.title, url: location.href }
    case 'url':
      return { url: location.href, title: document.title }
    case 'cookies': {
      const raw = String(document.cookie || '')
      return { cookies: parseCookies(raw), raw, count: parseCookies(raw).length }
    }
    case 'storage':
      return readStorage(p)
    case 'meta': {
      if (!p.name) return fail('BAD_REQUEST', 'meta needs a name', 'Pass name, e.g. "description" or "og:title".')
      const escaped = cssEscape(p.name)
      const el = document.querySelector(`meta[name="${escaped}"]`) || document.querySelector(`meta[property="${escaped}"]`)
      if (!el) return fail('ELEMENT_NOT_FOUND', `no <meta> named ${p.name}`, 'page.query{op:"meta"} reads <meta name|property="...">.')
      return { name: p.name, content: el.getAttribute('content') || '' }
    }
    case 'links': {
      const links = []
      for (const el of deepQueryAll('a[href]')) {
        if (links.length >= limit) break
        links.push({ text: collapse(el.innerText || el.textContent || '').slice(0, 160), href: el.href, selector: cssPath(el) })
      }
      return { links, count: links.length, truncated: links.length >= limit }
    }
    case 'elementAt': {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y))
        return fail('BAD_REQUEST', 'elementAt needs x and y', 'Coordinates are CSS pixels in the viewport.')
      const el = document.elementFromPoint(p.x, p.y)
      if (!el)
        return fail('ELEMENT_NOT_FOUND', `nothing at (${p.x}, ${p.y})`, 'The point may be outside the viewport or covered by nothing.')
      return {
        element: {
          tag: String(el.localName || ''),
          role: roleOf(el),
          name: accessibleName(el).slice(0, 80),
          selector: cssPath(el),
          rect: rectOf(el),
        },
        ancestors: ancestorsOf(el, clamp(p.depth, 0, 32, 3)),
      }
    }
    case 'styles':
      return sampleStyles(p)
    case 'count': {
      if (!p.selector) return fail('BAD_REQUEST', 'count needs a selector', 'Pass selector.')
      const invalid = selectorIsValid(p.selector)
      if (invalid) return fail('BAD_REQUEST', `invalid selector: ${invalid}`, 'Pass a valid CSS selector.')
      const count = deepQueryAll(p.selector).length
      return { selector: p.selector, count }
    }
    case 'items': {
      if (!p.selector) return fail('BAD_REQUEST', 'items needs a selector', 'Pass the row selector, e.g. "li.result" or "table tbody tr".')
      const invalid = selectorIsValid(p.selector)
      if (invalid) return fail('BAD_REQUEST', `invalid selector: ${invalid}`, 'Pass a valid CSS selector.')
      const rows = deepQueryAll(p.selector)
      const items = []
      for (let index = 0; index < rows.length && items.length < limit; index += 1) {
        const el = rows[index]
        const anchor = el.matches('a[href]') ? el : el.querySelector('a[href]')
        items.push({
          index,
          text: collapse(el.innerText || el.textContent || '').slice(0, 400),
          href: anchor ? anchor.href : null,
          selector: cssPath(el),
        })
      }
      return { items, count: items.length, total: rows.length, truncated: rows.length > items.length }
    }
    case 'click':
      return click(p)
    case 'fill': {
      const merged = { ...p, text: typeof p.value === 'string' ? p.value : '' }
      return typeInto({ ...merged, clear: true })
    }
    // ---------------------------------------------------------------- editing
    // The DevTools Elements panel, minus the panel. These run in the page, so
    // they keep working while DevTools owns the tab's debugger session — which
    // is exactly when page.runJs cannot attach.
    case 'setText': {
      const target = resolveElement(p)
      if (target.error) return target.error
      const el = target.el
      const before = collapse(el.innerText || el.textContent || '').slice(0, 200)
      el.textContent = typeof p.value === 'string' ? p.value : ''
      return { op, selector: cssPath(el), before, changed: true }
    }
    case 'setHtml': {
      const target = resolveElement(p)
      if (target.error) return target.error
      const el = target.el
      const before = String(el.innerHTML || '').slice(0, 200)
      const html = typeof p.value === 'string' ? p.value : ''
      el.innerHTML = html
      return { op, selector: cssPath(el), before, chars: html.length, changed: true }
    }
    case 'setAttr': {
      if (typeof p.attr !== 'string' || !p.attr)
        return fail('BAD_REQUEST', 'setAttr needs attr', 'Pass attr, e.g. "aria-expanded" or "data-state".')
      const target = resolveElement(p)
      if (target.error) return target.error
      const el = target.el
      const before = el.getAttribute(p.attr)
      el.setAttribute(p.attr, typeof p.value === 'string' ? p.value : '')
      return { op, selector: cssPath(el), attr: p.attr, before, value: el.getAttribute(p.attr), changed: true }
    }
    case 'removeAttr': {
      if (typeof p.attr !== 'string' || !p.attr)
        return fail('BAD_REQUEST', 'removeAttr needs attr', 'Pass attr, e.g. "disabled" or "aria-hidden".')
      const target = resolveElement(p)
      if (target.error) return target.error
      const el = target.el
      const before = el.getAttribute(p.attr)
      el.removeAttribute(p.attr)
      return { op, selector: cssPath(el), attr: p.attr, before, removed: before !== null, changed: before !== null }
    }
    case 'setStyle': {
      if (typeof p.prop !== 'string' || !p.prop)
        return fail('BAD_REQUEST', 'setStyle needs prop', 'Pass prop, e.g. "color", "display" or "opacity".')
      const target = resolveElement(p)
      if (target.error) return target.error
      const el = target.el
      const style = /** @type {HTMLElement} */ (el).style
      const before = style.getPropertyValue(p.prop) || ''
      style.setProperty(p.prop, typeof p.value === 'string' ? p.value : '')
      return { op, selector: cssPath(el), prop: p.prop, before, value: style.getPropertyValue(p.prop), changed: true }
    }
    case 'remove': {
      const target = resolveElement(p)
      if (target.error) return target.error
      const el = target.el
      const selector = cssPath(el)
      const tag = String(el.localName || '')
      el.remove()
      return { op, selector, tag, removed: !el.isConnected, changed: true }
    }
    case 'submit': {
      const resolved = resolveElement(p)
      if (resolved.error) return resolved.error
      const el = resolved.el
      const form = el.tagName && String(el.tagName).toLowerCase() === 'form' ? el : el.closest && el.closest('form')
      if (!form) return fail('ELEMENT_NOT_FOUND', 'no <form> ancestor', 'Pass a selector that resolves inside a form.')
      if (typeof form.requestSubmit === 'function') form.requestSubmit()
      else form.submit()
      return { submitted: true, selector: cssPath(form) }
    }
    case 'html': {
      const resolved = resolveElement(p, { optional: true })
      if (resolved.error) return resolved.error
      const el = resolved.el || document.documentElement
      const html = String(el.innerHTML || '')
      const maxChars = limitChars(p.maxChars, MAX_HTML_CHARS)
      return { html: html.slice(0, maxChars), chars: html.length, truncated: html.length > maxChars, selector: cssPath(el) }
    }
    case 'text': {
      const resolved = resolveElement(p, { optional: true })
      if (resolved.error) return resolved.error
      const el = resolved.el || document.body
      const text = String(el ? el.innerText || el.textContent || '' : '')
      const maxChars = limitChars(p.maxChars, MAX_TEXT_CHARS)
      return { text: text.slice(0, maxChars), chars: text.length, truncated: text.length > maxChars }
    }
    case 'query': {
      const resolved = resolveElement(p)
      if (resolved.error) return resolved.error
      const el = resolved.el
      if (p.attr) return { tag: String(el.localName || ''), attr: p.attr, value: el.getAttribute(p.attr) }
      if (p.prop) return { tag: String(el.localName || ''), prop: p.prop, value: el[p.prop] }
      return { tag: String(el.localName || ''), text: String(el.textContent || '').slice(0, MAX_TEXT_CHARS) }
    }
    case 'attrs': {
      const resolved = resolveElement(p)
      if (resolved.error) return resolved.error
      const el = resolved.el
      const attrs = {}
      try {
        for (const attr of Array.from(el.attributes || [])) attrs[attr.name] = attr.value
      } catch {
        /* ignore */
      }
      return {
        tag: String(el.localName || ''),
        id: el.id || '',
        className: typeof el.className === 'string' ? el.className : '',
        attrs,
        text: collapse(el.innerText || el.textContent || '').slice(0, 400),
        rect: rectOf(el),
        visible: isVisible(el),
        disabled: isDisabled(el),
      }
    }
    case 'scrollTo':
    case 'scrollBy':
      return scrollToOrBy({
        ...p,
        x: op === 'scrollTo' ? p.x : undefined,
        y: op === 'scrollTo' ? p.y : undefined,
        deltaX: op === 'scrollBy' ? p.deltaX : undefined,
        deltaY: op === 'scrollBy' ? p.deltaY : undefined,
      })
    default:
      return fail(
        'BAD_REQUEST',
        `unknown page.query op: ${op || '(missing)'}`,
        'See lib/protocol.js METHODS["page.query"].params.op for the supported list.',
      )
  }
}
