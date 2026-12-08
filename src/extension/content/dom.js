/**
 * DOM reading primitives: visibility, text, selectors, accessible names, snapshots.
 *
 * Everything is computed, nothing is marked: refs stay in `state.js`, and a
 * snapshot never writes an attribute, class or data-* marker into the page — a
 * MutationObserver or a framework diff would see it, and a stale marker would
 * outlive the snapshot.
 *
 * @module dsh-browser-pilot/extension/content/dom
 */

import { DEFAULT_SNAPSHOT_LIMIT, MAX_DEEP_SCAN_ELEMENTS, MAX_SHADOW_DEPTH } from './constants.js'
import { CLOSED_SHADOW_HINT, fail, REF_HINT } from './errors.js'
import { generation, nextGeneration, refs } from './state.js'
// ---------------------------------------------------------------- primitives

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)))

export const clamp = (value, min, max, fallback) => {
  if (!Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.round(value)))
}

/** maxChars follows the "0 or absent means the hard ceiling" convention. */
export const limitChars = (value, hardCeiling) => {
  if (!Number.isFinite(value) || value <= 0) return hardCeiling
  return Math.min(Math.round(value), hardCeiling)
}

export const collapse = (text) =>
  String(text == null ? '' : text)
    .replace(/\s+/g, ' ')
    .trim()

export const round = (n) => Math.round((Number(n) || 0) * 100) / 100

export function cssEscape(value) {
  const raw = String(value)
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(raw)
  return raw.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`)
}

export function isDisabled(el) {
  try {
    if (el.disabled === true) return true
    if (el.getAttribute && el.getAttribute('aria-disabled') === 'true') return true
    const fieldset = el.closest && el.closest('fieldset[disabled]')
    return Boolean(fieldset)
  } catch {
    return false
  }
}

export function rectOf(el) {
  try {
    const r = el.getBoundingClientRect()
    return { x: round(r.x), y: round(r.y), w: round(r.width), h: round(r.height) }
  } catch {
    return { x: 0, y: 0, w: 0, h: 0 }
  }
}

export function isVisible(el) {
  try {
    if (!el || !el.isConnected) return false
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 && rect.height <= 0) return false
    const style = getComputedStyle(el)
    if (style.display === 'none') return false
    if (style.visibility === 'hidden' || style.visibility === 'collapse') return false
    if (Number(style.opacity) === 0) return false
    if (style.contentVisibility === 'hidden') return false
    return true
  } catch {
    return false
  }
}

export function isPointerBlocked(el) {
  try {
    const style = getComputedStyle(el)
    if (style.pointerEvents === 'none') return true
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return true
    const x = rect.left + rect.width / 2
    const y = rect.top + rect.height / 2
    if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) return false
    const top = document.elementFromPoint(x, y)
    if (!top) return false
    if (top === el || el.contains(top) || top.contains(el)) return false
    return true
  } catch {
    return false
  }
}

export function bodyText() {
  try {
    const body = document.body
    return body ? String(body.innerText || body.textContent || '') : ''
  } catch {
    return ''
  }
}

// ----------------------------------------------------------------- selectors

export function safeQueryAll(root, selector) {
  try {
    return Array.from(root.querySelectorAll(selector))
  } catch {
    return []
  }
}

export function selectorIsValid(selector) {
  const text = String(selector || '')
  // A `>>>` path is validated segment by segment: no single CSS engine call can
  // parse it, but each segment still has to be a legal selector.
  const parts = text.includes('>>>')
    ? text
        .split('>>>')
        .map((part) => part.trim())
        .filter(Boolean)
    : [text]
  for (const part of parts) {
    try {
      document.querySelector(part)
    } catch (e) {
      return String((e && e.message) || e)
    }
  }
  return null
}

/**
 * Query that understands `a >>> b` shadow paths and, for a plain selector that
 * misses in the light DOM, walks open shadow roots breadth-first (≤5 levels).
 * Closed shadow roots are unreachable by design and never touched.
 */
export function deepQueryAll(selector) {
  const text = String(selector || '').trim()
  if (!text) return []
  if (text.includes('>>>')) {
    const parts = text
      .split('>>>')
      .map((part) => part.trim())
      .filter(Boolean)
    let roots = [document]
    let found = []
    for (let index = 0; index < parts.length; index += 1) {
      found = []
      for (const root of roots) found.push(...safeQueryAll(root, parts[index]))
      if (index < parts.length - 1) roots = found.map((el) => el.shadowRoot).filter(Boolean)
    }
    return found
  }
  const direct = safeQueryAll(document, text)
  if (direct.length) return direct
  const out = []
  const queue = [{ root: document, level: 0 }]
  let scanned = 0
  while (queue.length) {
    const { root, level } = queue.shift()
    out.push(...safeQueryAll(root, text))
    if (level >= MAX_SHADOW_DEPTH) continue
    const all = safeQueryAll(root, '*')
    for (const el of all) {
      if (el.shadowRoot) queue.push({ root: el.shadowRoot, level: level + 1 })
      scanned += 1
      if (scanned > MAX_DEEP_SCAN_ELEMENTS) break
    }
    if (scanned > MAX_DEEP_SCAN_ELEMENTS) break
  }
  return out
}

export function uniqueIdIn(root, id) {
  try {
    return safeQueryAll(root, `#${cssEscape(id)}`).length === 1
  } catch {
    return false
  }
}

/** Stable-ish CSS path, `>>>`-joined across open shadow boundaries. */
export function cssPath(el) {
  const segments = []
  let node = el
  let guard = 0
  while (node && node.nodeType === 1 && guard < 100) {
    guard += 1
    const root = typeof node.getRootNode === 'function' ? node.getRootNode() : document
    if (node.id && uniqueIdIn(root, node.id)) {
      segments.unshift(`#${cssEscape(node.id)}`)
      break
    }
    let part = node.localName || String(node.tagName || '').toLowerCase()
    const parent = node.parentNode
    if (parent && parent.children) {
      const sameTag = Array.from(parent.children).filter((child) => child.localName === node.localName)
      if (sameTag.length > 1) part += `:nth-of-type(${sameTag.indexOf(node) + 1})`
    }
    segments.unshift(part)
    if (root && root.host) {
      segments.unshift('>>>')
      node = root.host
      continue
    }
    node = parent && parent.nodeType === 1 ? parent : null
  }
  return segments
    .join(' ')
    .replace(/\s*>>>\s*/g, ' >>> ')
    .trim()
}

export function byText(text, exactly) {
  const needle = exactly ? collapse(text) : collapse(text).toLowerCase()
  if (!needle) return null
  const roots = [document]
  let guard = 0
  const matches = []
  while (roots.length && guard < MAX_DEEP_SCAN_ELEMENTS) {
    const root = roots.shift()
    const scope = root === document ? 'body *, [role]' : '*, [role]'
    for (const el of safeQueryAll(root, scope)) {
      guard += 1
      if (guard > MAX_DEEP_SCAN_ELEMENTS) break
      if (el.shadowRoot) roots.push(el.shadowRoot)
      const own = collapse(el.innerText || el.textContent || '')
      if (!own) continue
      const haystack = exactly ? own : own.toLowerCase()
      const hit = exactly ? haystack === needle : haystack.includes(needle)
      if (!hit) continue
      matches.push(el)
    }
  }
  if (!matches.length) return null
  // The smallest match is the one a human would click.
  matches.sort((a, b) => {
    const ra = a.getBoundingClientRect()
    const rb = b.getBoundingClientRect()
    return ra.width * ra.height - rb.width * rb.height
  })
  return matches[0]
}

export function resolveElement(params, options) {
  const opts = options || {}
  const p = params || {}
  if (typeof p.ref === 'string' && p.ref) {
    const el = refs.get(p.ref)
    if (!el) return { error: fail('ELEMENT_NOT_FOUND', `ref ${p.ref} is not bound in this page`, REF_HINT) }
    if (!el.isConnected) return { error: fail('ELEMENT_NOT_FOUND', `ref ${p.ref} points at a detached node`, REF_HINT) }
    return { el }
  }
  if (typeof p.selector === 'string' && p.selector) {
    const invalid = selectorIsValid(p.selector)
    if (invalid) return { error: fail('BAD_REQUEST', `invalid selector: ${invalid}`, 'Pass a valid CSS selector, e.g. "button.submit".') }
    const found = deepQueryAll(p.selector)
    if (!found.length) return { error: fail('ELEMENT_NOT_FOUND', `selector matched nothing: ${p.selector}`, CLOSED_SHADOW_HINT) }
    return { el: found[0], count: found.length }
  }
  if (typeof p.text === 'string' && p.text) {
    const el = byText(p.text, p.exactly === true)
    if (!el) return { error: fail('ELEMENT_NOT_FOUND', `no element contains the text: ${p.text}`, CLOSED_SHADOW_HINT) }
    return { el }
  }
  if (opts.optional === true) return { el: null }
  return { error: fail('BAD_REQUEST', 'pass one of ref, selector or text', 'page.snapshot returns refs you can reuse.') }
}

// ---------------------------------------------------------------- aria names

export function labelTextFor(el) {
  try {
    if (el.id) {
      const escaped = cssEscape(el.id)
      const label = document.querySelector(`label[for="${escaped}"]`)
      if (label) return collapse(/** @type {HTMLElement} */ (label).innerText || label.textContent || '')
    }
    const wrapping = el.closest && el.closest('label')
    if (wrapping) return collapse(/** @type {HTMLElement} */ (wrapping).innerText || wrapping.textContent || '')
  } catch {
    /* fall through */
  }
  return ''
}

export function accessibleName(el) {
  try {
    const aria = el.getAttribute && el.getAttribute('aria-label')
    if (aria) return collapse(aria).slice(0, 160)
    const labelledBy = el.getAttribute && el.getAttribute('aria-labelledby')
    if (labelledBy) {
      const root = typeof el.getRootNode === 'function' ? el.getRootNode() : document
      const parts = labelledBy
        .split(/\s+/)
        .map((id) => {
          const target = (root && typeof root.getElementById === 'function' && root.getElementById(id)) || document.getElementById(id)
          return target ? collapse(target.innerText || target.textContent || '') : ''
        })
        .filter(Boolean)
      if (parts.length) return collapse(parts.join(' ')).slice(0, 160)
    }
    const tag = String(el.localName || '').toLowerCase()
    if (tag === 'input') {
      const type = String(el.getAttribute('type') || 'text').toLowerCase()
      if (type === 'submit' || type === 'button' || type === 'reset') return collapse(el.value || type)
      if (type === 'image') return collapse(el.getAttribute('alt') || '')
      const label = labelTextFor(el)
      if (label) return label.slice(0, 160)
      return collapse(el.getAttribute('placeholder') || el.getAttribute('title') || '').slice(0, 160)
    }
    if (tag === 'img' || tag === 'area') return collapse(el.getAttribute('alt') || '')
    const text = collapse(el.innerText || el.textContent || '')
    if (text) return text.slice(0, 160)
    return collapse(el.getAttribute('title') || '').slice(0, 160)
  } catch {
    return ''
  }
}

export const ROLE_BY_TAG = {
  a: 'link',
  button: 'button',
  select: 'combobox',
  textarea: 'textbox',
  img: 'img',
  h1: 'heading',
  h2: 'heading',
  h3: 'heading',
  h4: 'heading',
  h5: 'heading',
  h6: 'heading',
  nav: 'navigation',
  main: 'main',
  header: 'banner',
  footer: 'contentinfo',
  aside: 'complementary',
  form: 'form',
  table: 'table',
  thead: 'rowgroup',
  tbody: 'rowgroup',
  tr: 'row',
  td: 'cell',
  th: 'columnheader',
  ul: 'list',
  ol: 'list',
  li: 'listitem',
  dialog: 'dialog',
  summary: 'button',
  details: 'group',
  progress: 'progressbar',
  iframe: 'iframe',
  label: 'label',
  fieldset: 'group',
  legend: 'legend',
  option: 'option',
  output: 'status',
  hr: 'separator',
}

export const ROLE_BY_INPUT_TYPE = {
  checkbox: 'checkbox',
  radio: 'radio',
  range: 'slider',
  button: 'button',
  submit: 'button',
  reset: 'button',
  image: 'button',
  file: 'button',
  color: 'button',
  number: 'textbox',
  search: 'textbox',
  email: 'textbox',
  tel: 'textbox',
  url: 'textbox',
  password: 'textbox',
  date: 'textbox',
  'datetime-local': 'textbox',
  month: 'textbox',
  time: 'textbox',
  week: 'textbox',
}

export function roleOf(el) {
  try {
    const explicit = el.getAttribute && el.getAttribute('role')
    if (explicit) return collapse(explicit).toLowerCase()
    const tag = String(el.localName || '').toLowerCase()
    if (tag === 'input') {
      const type = String(el.getAttribute('type') || 'text').toLowerCase()
      return ROLE_BY_INPUT_TYPE[type] || 'textbox'
    }
    return ROLE_BY_TAG[tag] || tag
  } catch {
    return 'unknown'
  }
}

// ------------------------------------------------------------------ snapshot

export const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'svg', 'head', 'meta', 'link', 'template', 'title', 'base'])

export function snapshot(params) {
  const p = params || {}
  const limit = clamp(p.limit, 1, 5000, DEFAULT_SNAPSHOT_LIMIT)
  const maxDepth = clamp(p.maxDepth, 1, 200, 32)
  const typeFilter = typeof p.type === 'string' && p.type ? p.type.toLowerCase() : null

  let pattern = null
  if (typeof p.pattern === 'string' && p.pattern) {
    try {
      pattern = new RegExp(p.pattern, 'i')
    } catch (e) {
      return fail('BAD_REQUEST', `invalid pattern: ${String((e && e.message) || e)}`, 'Pass a valid regular expression, e.g. "^Sign in$".')
    }
  }

  nextGeneration()
  refs.clear()

  const nodes = []
  let truncated = false

  const walk = (root, depth, shadowLevel) => {
    if (!root || nodes.length >= limit) {
      if (nodes.length >= limit) truncated = true
      return
    }
    let children = []
    try {
      children = Array.from(root.children || [])
    } catch {
      children = []
    }
    for (const el of children) {
      if (nodes.length >= limit) {
        truncated = true
        return
      }
      const tag = String(el.localName || '').toLowerCase()
      if (SKIP_TAGS.has(tag)) continue
      const role = roleOf(el)
      const name = accessibleName(el)
      const matched = (!typeFilter || role === typeFilter) && (!pattern || pattern.test(name) || pattern.test(role) || pattern.test(tag))
      if (matched) {
        const ref = `e${nodes.length + 1}`
        refs.set(ref, el)
        nodes.push({
          ref,
          role,
          name,
          tag,
          selector: cssPath(el),
          depth,
          visible: isVisible(el),
          disabled: isDisabled(el),
          rect: rectOf(el),
        })
      }
      if (depth + 1 <= maxDepth) {
        if (el.shadowRoot && shadowLevel < MAX_SHADOW_DEPTH) walk(el.shadowRoot, depth + 1, shadowLevel + 1)
        walk(el, depth + 1, shadowLevel)
      }
    }
  }

  walk(document.body || document.documentElement, 0, 0)

  const result = { nodes, count: nodes.length, generation, truncated, limit, url: location.href, title: document.title }
  if (p.includeIframes === true) {
    result.note = 'iframe elements are listed, but their documents are not entered: cross-frame work needs an explicit frameId'
  }
  return result
}
