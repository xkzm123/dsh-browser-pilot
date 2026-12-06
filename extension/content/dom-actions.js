/**
 * dsh-browser-pilot — in-page DOM actions.
 *
 * Injected into the ISOLATED world by the service worker:
 *   1. chrome.scripting.executeScript({ files: ['content/dom-actions.js'] })  — idempotent
 *   2. chrome.scripting.executeScript({ func: (m, p) => __DSH__.dispatch(m, p) })
 *
 * Classic script on purpose: no import/export, no eval, no new Function.
 * Every entry point returns a JSON-serialisable value, or `{ __error: {...} }`
 * carrying a code from lib/protocol.js ERROR_CODES. Nothing throws outward.
 *
 * `ref` handles live only in `__DSH__.refs` (a Map). No attribute, class or
 * data-* marker is ever written to the page DOM: a MutationObserver or a
 * framework diff would see it, and a stale marker outlives the snapshot.
 */
(() => {
  'use strict'

  const VERSION = 3
  const MAX_TEXT_CHARS = 200_000
  const MAX_HTML_CHARS = 200_000
  const MAX_SHADOW_DEPTH = 5
  const DEFAULT_SNAPSHOT_LIMIT = 120
  const DEFAULT_QUERY_LIMIT = 40
  const DEFAULT_WAIT_MS = 10_000
  const POLL_MS = 100
  const MAX_BATCH_STEPS = 200
  const MAX_DEEP_SCAN_ELEMENTS = 4000

  // Re-injection is expected: executeScript({files}) runs the file again on every
  // call. Keep the first instance so refs and generation survive.
  const existing = globalThis.__DSH__
  if (existing && existing.version === VERSION && typeof existing.dispatch === 'function') return

  /** Snapshot generation counter; a ref is only valid for the generation that made it. */
  let generation = 0

  /** ref → Element. In memory only: never mirrored onto the page DOM. */
  const refs = new Map()

  // ------------------------------------------------------------- error plumbing

  /** retryable is a property of the code, mirrored from lib/protocol.js. */
  const RETRYABLE = {
    TAB_NOT_FOUND: false,
    TAB_NOT_SPECIFIED: false,
    TAB_DISCARDED: true,
    UNSUPPORTED_PAGE: false,
    ELEMENT_NOT_FOUND: true,
    ELEMENT_NOT_VISIBLE: true,
    ELEMENT_NOT_INTERACTABLE: true,
    FRAME_MISSING: true,
    PERMISSION_DENIED: false,
    DEBUGGER_ATTACH_FAILED: true,
    DEBUGGER_ALREADY_ATTACHED: false,
    CDP_DISABLED: false,
    ENGINE_UNSUPPORTED: false,
    GUARD_BLOCKED: false,
    UPLOAD_DENIED: false,
    PAYLOAD_TOO_LARGE: true,
    PORT_IN_USE: false,
    TIMEOUT: true,
    PROTOCOL_MISMATCH: false,
    SERVER_NOT_READY: true,
    BAD_REQUEST: false,
    INTERNAL: false,
  }

  const fail = (code, message, hint) => ({
    __error: {
      code: Object.prototype.hasOwnProperty.call(RETRYABLE, code) ? code : 'INTERNAL',
      message: String(message || code),
      hint: String(hint || ''),
      retryable: RETRYABLE[code] === true,
    },
  })

  const CLOSED_SHADOW_HINT = 'The element may be inside a closed shadow root, which no script can reach. Try a selector on a light-DOM ancestor, or page.text on the host.'
  const REF_HINT = 'refs are bound to the last page.snapshot generation; take a fresh snapshot.'

  // ---------------------------------------------------------------- primitives

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)))

  const clamp = (value, min, max, fallback) => {
    if (!Number.isFinite(value)) return fallback
    return Math.min(max, Math.max(min, Math.round(value)))
  }

  /** maxChars follows the "0 or absent means the hard ceiling" convention. */
  const limitChars = (value, hardCeiling) => {
    if (!Number.isFinite(value) || value <= 0) return hardCeiling
    return Math.min(Math.round(value), hardCeiling)
  }

  const collapse = (text) => String(text == null ? '' : text).replace(/\s+/g, ' ').trim()

  const round = (n) => Math.round((Number(n) || 0) * 100) / 100

  function cssEscape(value) {
    const raw = String(value)
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(raw)
    return raw.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`)
  }

  function isDisabled(el) {
    try {
      if (el.disabled === true) return true
      if (el.getAttribute && el.getAttribute('aria-disabled') === 'true') return true
      const fieldset = el.closest && el.closest('fieldset[disabled]')
      return Boolean(fieldset)
    } catch {
      return false
    }
  }

  function rectOf(el) {
    try {
      const r = el.getBoundingClientRect()
      return { x: round(r.x), y: round(r.y), w: round(r.width), h: round(r.height) }
    } catch {
      return { x: 0, y: 0, w: 0, h: 0 }
    }
  }

  function isVisible(el) {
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

  function isPointerBlocked(el) {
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

  function bodyText() {
    try {
      const body = document.body
      return body ? String(body.innerText || body.textContent || '') : ''
    } catch {
      return ''
    }
  }

  // ----------------------------------------------------------------- selectors

  function safeQueryAll(root, selector) {
    try {
      return Array.from(root.querySelectorAll(selector))
    } catch {
      return []
    }
  }

  function selectorIsValid(selector) {
    const text = String(selector || '')
    // A `>>>` path is validated segment by segment: no single CSS engine call can
    // parse it, but each segment still has to be a legal selector.
    const parts = text.includes('>>>') ? text.split('>>>').map((part) => part.trim()).filter(Boolean) : [text]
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
  function deepQueryAll(selector) {
    const text = String(selector || '').trim()
    if (!text) return []
    if (text.includes('>>>')) {
      const parts = text.split('>>>').map((part) => part.trim()).filter(Boolean)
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

  function uniqueIdIn(root, id) {
    try {
      return safeQueryAll(root, `#${cssEscape(id)}`).length === 1
    } catch {
      return false
    }
  }

  /** Stable-ish CSS path, `>>>`-joined across open shadow boundaries. */
  function cssPath(el) {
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
    return segments.join(' ').replace(/\s*>>>\s*/g, ' >>> ').trim()
  }

  function byText(text, exactly) {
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

  function resolveElement(params, options) {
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

  function labelTextFor(el) {
    try {
      if (el.id) {
        const escaped = cssEscape(el.id)
        const label = document.querySelector(`label[for="${escaped}"]`)
        if (label) return collapse(label.innerText || label.textContent || '')
      }
      const wrapping = el.closest && el.closest('label')
      if (wrapping) return collapse(wrapping.innerText || wrapping.textContent || '')
    } catch {
      /* fall through */
    }
    return ''
  }

  function accessibleName(el) {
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

  const ROLE_BY_TAG = {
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

  const ROLE_BY_INPUT_TYPE = {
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

  function roleOf(el) {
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

  const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'svg', 'head', 'meta', 'link', 'template', 'title', 'base'])

  function snapshot(params) {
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

    generation += 1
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
        const matched =
          (!typeFilter || role === typeFilter) &&
          (!pattern || pattern.test(name) || pattern.test(role) || pattern.test(tag))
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

  // --------------------------------------------------------------------- click

  const BUTTON_INDEX = { left: 0, middle: 1, right: 2 }

  function pointerInit(el, button, count) {
    const rect = el.getBoundingClientRect()
    const x = rect.left + rect.width / 2
    const y = rect.top + rect.height / 2
    return {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: x,
      clientY: y,
      screenX: x + (window.screenX || 0),
      screenY: y + (window.screenY || 0),
      button: BUTTON_INDEX[button] || 0,
      buttons: button === 'left' ? 1 : 0,
      detail: count,
    }
  }

  function firePointer(el, type, init) {
    try {
      if (type.startsWith('pointer')) {
        // Without PointerEvent the mouse pair below already carries the sequence;
        // re-emitting pointerdown as mousedown would double every handler.
        if (typeof PointerEvent !== 'function') return
        el.dispatchEvent(new PointerEvent(type, { ...init, pointerId: 1, pointerType: 'mouse', isPrimary: true }))
        return
      }
      el.dispatchEvent(new MouseEvent(type, init))
    } catch {
      /* a page that forbids synthetic events must not crash the call */
    }
  }

  function checkInteractable(el, needVisible) {
    if (!el || !el.isConnected) return fail('ELEMENT_NOT_FOUND', 'element is detached', REF_HINT)
    if (needVisible && !isVisible(el)) {
      return fail('ELEMENT_NOT_VISIBLE', `${el.localName || 'element'} has no visible box`, 'Scroll it into view, open the menu that contains it, or wait for the animation to finish.')
    }
    if (isDisabled(el)) return fail('ELEMENT_NOT_INTERACTABLE', `${el.localName || 'element'} is disabled`, 'Enable the control, or pick another target.')
    if (isPointerBlocked(el)) return fail('ELEMENT_NOT_INTERACTABLE', `${el.localName || 'element'} is covered by another element`, 'Close the overlay/dialog above it, or use page.query{op:"elementAt"} to see what is on top.')
    return null
  }

  async function click(params) {
    const p = params || {}
    const button = p.button === 'right' || p.button === 'middle' ? p.button : 'left'
    const count = clamp(p.count, 1, 3, 1)
    const timeoutMs = clamp(p.timeoutMs, 0, 120_000, 0)
    const deadline = Date.now() + timeoutMs

    let resolved = resolveElement(p)
    while (resolved.error && timeoutMs > 0 && Date.now() < deadline) {
      await sleep(POLL_MS)
      resolved = resolveElement(p)
    }
    if (resolved.error) return resolved.error

    const el = resolved.el
    try {
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'auto' })
    } catch {
      /* scrollIntoView can throw on detached nodes */
    }

    const blocked = checkInteractable(el, true)
    if (blocked) return blocked

    const init = pointerInit(el, button, count)
    firePointer(el, 'pointerdown', init)
    firePointer(el, 'mousedown', init)
    firePointer(el, 'pointerup', init)
    firePointer(el, 'mouseup', init)

    if (button === 'left' && count === 1 && typeof el.click === 'function') {
      // el.click() is what runs the activation behaviour (checkbox toggle, form
      // submit, link navigation) and it also fires exactly one bubbling click.
      try {
        el.click()
      } catch {
        firePointer(el, 'click', init)
      }
    } else {
      for (let i = 1; i <= count; i += 1) {
        firePointer(el, 'click', { ...init, detail: i })
        if (count > 1) firePointer(el, 'dblclick', { ...init, detail: i })
      }
      if (button === 'right') firePointer(el, 'contextmenu', init)
    }

    return {
      clicked: true,
      tag: String(el.localName || ''),
      text: collapse(el.innerText || el.textContent || '').slice(0, 120),
      button,
      count,
      selector: cssPath(el),
      rect: rectOf(el),
    }
  }

  // ---------------------------------------------------------------------- type

  const nativeValueSetter = (() => {
    const proto = typeof HTMLInputElement !== 'undefined' ? HTMLInputElement.prototype : null
    const area = typeof HTMLTextAreaElement !== 'undefined' ? HTMLTextAreaElement.prototype : null
    return {
      input: proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null,
      textarea: area ? Object.getOwnPropertyDescriptor(area, 'value') : null,
    }
  })()

  function setNativeValue(el, value) {
    const tag = String(el.localName || '').toLowerCase()
    try {
      if (tag === 'input' && nativeValueSetter.input && nativeValueSetter.input.set) {
        nativeValueSetter.input.set.call(el, value)
        return true
      }
      if (tag === 'textarea' && nativeValueSetter.textarea && nativeValueSetter.textarea.set) {
        nativeValueSetter.textarea.set.call(el, value)
        return true
      }
      if (tag === 'select') {
        el.value = value
        return true
      }
    } catch {
      /* fall back to the plain assignment below */
    }
    try {
      el.value = value
      return true
    } catch {
      return false
    }
  }

  function fireInput(el, data, inputType) {
    try {
      el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, data: data == null ? null : String(data), inputType: inputType || 'insertText' }))
    } catch {
      try {
        el.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
      } catch {
        /* ignore */
      }
    }
    try {
      el.dispatchEvent(new Event('change', { bubbles: true }))
    } catch {
      /* ignore */
    }
  }

  function isEditable(el) {
    if (!el) return false
    const tag = String(el.localName || '').toLowerCase()
    if (tag === 'input' || tag === 'textarea') return true
    return Boolean(el.isContentEditable)
  }

  async function typeInto(params) {
    const p = params || {}
    const text = typeof p.text === 'string' ? p.text : ''
    const resolved = resolveElement(p)
    if (resolved.error) return resolved.error
    const el = resolved.el

    if (!isEditable(el)) {
      return fail('ELEMENT_NOT_INTERACTABLE', `${el.localName || 'element'} is not an input, textarea or contenteditable`, 'page.type only writes into editable controls.')
    }

    const blocked = checkInteractable(el, false)
    if (blocked) return blocked

    try {
      el.focus({ preventScroll: false })
    } catch {
      /* focus may be refused by a sandboxed frame */
    }

    const tag = String(el.localName || '').toLowerCase()
    const delayMs = clamp(p.delayMs, 0, 1000, 0)
    const clear = p.clear === true

    if (tag === 'input' || tag === 'textarea') {
      const current = clear ? '' : String(el.value || '')
      if (delayMs > 0) {
        let typed = ''
        for (const ch of text) {
          typed += ch
          setNativeValue(el, current + typed)
          fireInput(el, ch, 'insertText')
          await sleep(delayMs)
        }
        return { typed: text.length, chars: text.length, value: String(el.value || ''), cleared: clear, selector: cssPath(el) }
      }
      const next = current + text
      const ok = setNativeValue(el, next)
      if (!ok) return fail('ELEMENT_NOT_INTERACTABLE', 'the native value setter refused the write', 'The control may be read-only.')
      fireInput(el, text, 'insertText')
      return { typed: text.length, chars: text.length, value: String(el.value || ''), cleared: clear, selector: cssPath(el) }
    }

    // contenteditable
    const current = clear ? '' : String(el.textContent || '')
    const next = current + text
    try {
      el.textContent = next
    } catch {
      return fail('ELEMENT_NOT_INTERACTABLE', 'the contenteditable refused the write', 'Try page.click then page.pressKey with the text.')
    }
    fireInput(el, text, 'insertText')
    return { typed: text.length, chars: text.length, value: next, cleared: clear, selector: cssPath(el) }
  }

  // ------------------------------------------------------------------ pressKey

  const NAMED_KEYS = {
    enter: { key: 'Enter', code: 'Enter', keyCode: 13 },
    return: { key: 'Enter', code: 'Enter', keyCode: 13 },
    tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
    escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
    esc: { key: 'Escape', code: 'Escape', keyCode: 27 },
    backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
    delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
    del: { key: 'Delete', code: 'Delete', keyCode: 46 },
    space: { key: ' ', code: 'Space', keyCode: 32 },
    arrowup: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
    arrowdown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
    arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
    arrowright: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
    up: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
    down: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
    left: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
    right: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
    home: { key: 'Home', code: 'Home', keyCode: 36 },
    end: { key: 'End', code: 'End', keyCode: 35 },
    pageup: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
    pagedown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
    insert: { key: 'Insert', code: 'Insert', keyCode: 45 },
  }

  for (let i = 1; i <= 12; i += 1) {
    NAMED_KEYS[`f${i}`] = { key: `F${i}`, code: `F${i}`, keyCode: 111 + i }
  }

  function parseCombo(combo) {
    const raw = String(combo || '').trim()
    if (!raw) return null
    const parts = raw.split('+').map((part) => part.trim()).filter(Boolean)
    if (!parts.length) return null
    const mods = { ctrlKey: false, shiftKey: false, altKey: false, metaKey: false }
    let keyPart = null
    for (const part of parts) {
      const lower = part.toLowerCase()
      if (lower === 'ctrl' || lower === 'control') mods.ctrlKey = true
      else if (lower === 'shift') mods.shiftKey = true
      else if (lower === 'alt' || lower === 'option') mods.altKey = true
      else if (lower === 'meta' || lower === 'cmd' || lower === 'command' || lower === 'win') mods.metaKey = true
      else keyPart = part
    }
    if (!keyPart) return null
    const named = NAMED_KEYS[keyPart.toLowerCase()]
    if (named) return { ...named, ...mods }
    if (/^[a-zA-Z]$/.test(keyPart)) {
      const upper = keyPart.toUpperCase()
      return { key: mods.shiftKey ? upper : upper.toLowerCase(), code: `Key${upper}`, keyCode: upper.charCodeAt(0), ...mods }
    }
    if (/^[0-9]$/.test(keyPart)) {
      return { key: keyPart, code: `Digit${keyPart}`, keyCode: keyPart.charCodeAt(0), ...mods }
    }
    const single = Array.from(keyPart)[0]
    return { key: single, code: keyPart, keyCode: single ? single.toUpperCase().charCodeAt(0) : 0, ...mods }
  }

  function defineLegacyKeyProps(event, keyCode) {
    try {
      Object.defineProperty(event, 'keyCode', { get: () => keyCode, configurable: true })
      Object.defineProperty(event, 'which', { get: () => keyCode, configurable: true })
      Object.defineProperty(event, 'charCode', { get: () => (event.type === 'keypress' ? keyCode : 0), configurable: true })
    } catch {
      /* a frozen event object is not worth failing the call over */
    }
  }

  function pressKey(params) {
    const p = params || {}
    const parsed = parseCombo(p.combo)
    if (!parsed) return fail('BAD_REQUEST', `cannot parse combo: ${String(p.combo || '')}`, 'Use "CTRL+SHIFT+I", "Enter" or "Escape".')

    let target = null
    if (p.ref || p.selector) {
      const resolved = resolveElement(p)
      if (resolved.error) return resolved.error
      target = resolved.el
      try {
        target.focus()
      } catch {
        /* ignore */
      }
    } else {
      target = document.activeElement || document.body
    }
    if (!target) target = document.body

    const init = {
      key: parsed.key,
      code: parsed.code,
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      ctrlKey: parsed.ctrlKey,
      shiftKey: parsed.shiftKey,
      altKey: parsed.altKey,
      metaKey: parsed.metaKey,
      location: 0,
      repeat: false,
    }

    const down = new KeyboardEvent('keydown', init)
    defineLegacyKeyProps(down, parsed.keyCode)
    const downOk = target.dispatchEvent(down)

    if (parsed.key.length === 1 && downOk) {
      const press = new KeyboardEvent('keypress', init)
      defineLegacyKeyProps(press, parsed.keyCode)
      target.dispatchEvent(press)
    }

    const up = new KeyboardEvent('keyup', init)
    defineLegacyKeyProps(up, parsed.keyCode)
    target.dispatchEvent(up)

    return {
      combo: String(p.combo),
      key: parsed.key,
      code: parsed.code,
      modifiers: {
        ctrl: parsed.ctrlKey,
        shift: parsed.shiftKey,
        alt: parsed.altKey,
        meta: parsed.metaKey,
      },
      target: target === document.body ? 'body' : String(target.localName || 'element'),
      defaultPrevented: !downOk,
      note: 'Synthetic key events reach page listeners only; they cannot drive browser chrome (address bar, DevTools, extension shortcuts).',
    }
  }

  // -------------------------------------------------------------------- scroll

  function scrollToOrBy(params) {
    const p = params || {}
    const behavior = p.behavior === 'smooth' ? 'smooth' : 'auto'
    const resolved = resolveElement(p, { optional: true })
    if (resolved.error) return resolved.error
    const el = resolved.el

    const hasTo = Number.isFinite(p.x) || Number.isFinite(p.y)
    const deltaX = Number.isFinite(p.deltaX) ? p.deltaX : 0
    const deltaY = Number.isFinite(p.deltaY) ? p.deltaY : 0

    if (el) {
      if (hasTo) {
        el.scrollTo({ left: Number.isFinite(p.x) ? p.x : el.scrollLeft, top: Number.isFinite(p.y) ? p.y : el.scrollTop, behavior })
      } else {
        el.scrollBy({ left: deltaX, top: deltaY, behavior })
      }
      return { x: round(el.scrollLeft), y: round(el.scrollTop), scope: 'element', selector: cssPath(el) }
    }

    if (hasTo) {
      window.scrollTo({ left: Number.isFinite(p.x) ? p.x : window.scrollX, top: Number.isFinite(p.y) ? p.y : window.scrollY, behavior })
    } else {
      window.scrollBy({ left: deltaX, top: deltaY, behavior })
    }
    return { x: round(window.scrollX), y: round(window.scrollY), scope: 'window' }
  }

  // -------------------------------------------------------------------- select

  function selectOption(params) {
    const p = params || {}
    const resolved = resolveElement(p)
    if (resolved.error) return resolved.error
    const el = resolved.el
    if (String(el.localName || '').toLowerCase() !== 'select') {
      return fail('ELEMENT_NOT_INTERACTABLE', `${el.localName || 'element'} is not a <select>`, 'Use page.click for custom dropdowns.')
    }
    const options = Array.from(el.options || [])
    let index = -1
    if (Number.isInteger(p.index)) index = p.index
    else if (typeof p.value === 'string') index = options.findIndex((option) => option.value === p.value)
    else if (typeof p.label === 'string') index = options.findIndex((option) => collapse(option.label || option.text || '') === collapse(p.label))
    if (index < 0 || index >= options.length) {
      return fail('ELEMENT_NOT_FOUND', 'no matching option', 'Pass value, label or index that exists in this <select>.')
    }
    el.selectedIndex = index
    const option = options[index]
    fireInput(el, option.value, 'insertText')
    return {
      selected: { index, value: option.value, label: collapse(option.label || option.text || '') },
      selector: cssPath(el),
    }
  }

  // --------------------------------------------------------------------- pixel

  const DEFAULT_STYLE_PROPS = ['color', 'backgroundColor', 'borderTopColor', 'display', 'visibility', 'opacity']

  function sampleStyles(params) {
    const p = params || {}
    const props = Array.isArray(p.props) && p.props.length ? p.props.slice(0, 64).map(String) : DEFAULT_STYLE_PROPS
    const resolved = resolveElement(p, { optional: true })
    if (resolved.error) return resolved.error
    const el = resolved.el || document.documentElement
    const style = getComputedStyle(el)
    const values = {}
    for (const prop of props) {
      try {
        values[prop] = style.getPropertyValue(prop) || style[prop] || ''
      } catch {
        values[prop] = ''
      }
    }
    return {
      props: values,
      rect: rectOf(el),
      selector: cssPath(el),
      visible: isVisible(el),
      note: 'Computed style, not a screen pixel: unaffected by DPR, theme and animation frames.',
    }
  }

  // ---------------------------------------------------------------------- wait

  function urlMatches(pattern) {
    const text = String(pattern || '')
    if (!text) return true
    const regex = /^\/(.*)\/([a-z]*)$/.exec(text)
    if (regex) {
      try {
        return new RegExp(regex[1], regex[2] || '').test(location.href)
      } catch {
        return location.href.includes(text)
      }
    }
    return location.href.includes(text)
  }

  async function waitFor(params) {
    const p = params || {}
    const timeoutMs = clamp(p.timeoutMs, 0, 120_000, DEFAULT_WAIT_MS)
    const wantGone = p.gone === true
    const hasSelector = typeof p.selector === 'string' && p.selector !== ''
    const hasText = typeof p.text === 'string' && p.text !== ''
    const hasUrl = typeof p.urlMatch === 'string' && p.urlMatch !== ''
    const wantState = typeof p.readyState === 'string' && p.readyState !== ''

    if (!hasSelector && !hasText && !hasUrl && !wantState) {
      return fail('BAD_REQUEST', 'page.wait needs one of selector, text, urlMatch, readyState', 'Pass a condition; otherwise it would return immediately.')
    }

    if (hasSelector) {
      const invalid = selectorIsValid(p.selector)
      if (invalid) return fail('BAD_REQUEST', `invalid selector: ${invalid}`, 'Pass a valid CSS selector.')
    }

    const started = Date.now()
    for (;;) {
      let hit = true
      if (hasSelector) {
        const present = deepQueryAll(p.selector).length > 0
        hit = hit && (wantGone ? !present : present)
      }
      if (hasText) {
        const present = bodyText().includes(p.text)
        hit = hit && (wantGone ? !present : present)
      }
      if (hasUrl) hit = hit && urlMatches(p.urlMatch)
      if (wantState) hit = hit && document.readyState === p.readyState

      if (hit) {
        return {
          matched: true,
          waitedMs: Date.now() - started,
          url: location.href,
          title: document.title,
          readyState: document.readyState,
        }
      }
      if (Date.now() - started >= timeoutMs) {
        return fail(
          'TIMEOUT',
          `page.wait timed out after ${timeoutMs} ms`,
          wantGone ? 'The element is still present; raise timeoutMs or check the selector.' : 'Raise timeoutMs, or take page.snapshot to see what the page actually rendered.',
        )
      }
      await sleep(POLL_MS)
    }
  }

  // --------------------------------------------------------------------- query

  function readStorage(params) {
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
      return fail('PERMISSION_DENIED', String((e && e.message) || e), 'Storage is blocked by the page (sandboxed frame or storage partitioning).')
    }
  }

  function parseCookies(raw) {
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

  function ancestorsOf(el, depth) {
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

  function queryOp(params) {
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
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return fail('BAD_REQUEST', 'elementAt needs x and y', 'Coordinates are CSS pixels in the viewport.')
        const el = document.elementFromPoint(p.x, p.y)
        if (!el) return fail('ELEMENT_NOT_FOUND', `nothing at (${p.x}, ${p.y})`, 'The point may be outside the viewport or covered by nothing.')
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
        return scrollToOrBy({ ...p, x: op === 'scrollTo' ? p.x : undefined, y: op === 'scrollTo' ? p.y : undefined, deltaX: op === 'scrollBy' ? p.deltaX : undefined, deltaY: op === 'scrollBy' ? p.deltaY : undefined })
      default:
        return fail('BAD_REQUEST', `unknown page.query op: ${op || '(missing)'}`, 'See lib/protocol.js METHODS["page.query"].params.op for the supported list.')
    }
  }

  // -------------------------------------------------------------------- batch

  // The RPC method page.batch is dispatched by the service worker so that steps
  // may use CDP and chrome.tabs. This in-page version stays available for callers
  // that already run inside the page; it can only reach page.* DOM methods.
  async function batch(params) {
    const p = params || {}
    const steps = Array.isArray(p.steps) ? p.steps : []
    if (!steps.length) return fail('BAD_REQUEST', 'batch needs a non-empty steps array', 'Each step is { method, params }.')
    if (steps.length > MAX_BATCH_STEPS) return fail('BAD_REQUEST', `batch is limited to ${MAX_BATCH_STEPS} steps`, 'Split the work across several batch calls.')
    const stopOnError = p.stopOnError !== false
    const results = []
    let stopped = false
    let sawTrusted = false
    for (let index = 0; index < steps.length; index += 1) {
      const step = steps[index] || {}
      const method = typeof step.method === 'string' ? step.method : ''
      const stepParams = step.params && typeof step.params === 'object' ? step.params : {}
      if (stepParams.trusted === true) sawTrusted = true
      const started = Date.now()
      const handler = HANDLERS[method]
      if (!handler) {
        results.push({ index, method, ok: false, error: fail('BAD_REQUEST', `unknown batch step method: ${method || '(missing)'}`, 'Only page.* methods can run inside a batch.').__error, ms: Date.now() - started })
        if (stopOnError) {
          stopped = true
          break
        }
        continue
      }
      let outcome
      try {
        outcome = await handler(stepParams)
      } catch (e) {
        outcome = fail('INTERNAL', String((e && e.message) || e), 'The step threw; retry it alone to see the raw failure.')
      }
      if (outcome && outcome.__error) {
        results.push({ index, method, ok: false, error: outcome.__error, ms: Date.now() - started })
        if (stopOnError) {
          stopped = true
          break
        }
      } else {
        results.push({ index, method, ok: true, result: outcome, ms: Date.now() - started })
      }
    }
    const result = { steps: results, count: results.length, stopped, total: steps.length }
    if (sawTrusted) {
      result.note = 'trusted:true is ignored inside a batch; call page.click/page.type/page.pressKey directly for CDP input'
    }
    return result
  }

  // ------------------------------------------------------------------ handlers

  const HANDLERS = {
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
      return { text, chars: raw.length, truncated: raw.length > maxChars, selector: p.selector || null, url: location.href, title: document.title }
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

  // --------------------------------------------------------------------- entry

  async function dispatch(method, params) {
    try {
      const handler = HANDLERS[method]
      if (typeof handler !== 'function') {
        return fail('BAD_REQUEST', `unknown page method: ${String(method)}`, 'The extension only dispatches methods declared in lib/protocol.js.')
      }
      return await handler(params || {})
    } catch (e) {
      return fail('INTERNAL', String((e && e.message) || e), 'Retry once; if it repeats, reload the tab.')
    }
  }

  const api = {
    version: VERSION,
    refs,
    dispatch,
    /** Internal: resolve a ref to a CSS path, used by page.upload over CDP. */
    refToSelector(ref) {
      const el = refs.get(String(ref))
      return el && el.isConnected ? cssPath(el) : null
    },
    /** Internal: read-only diagnostics for the popup and troubleshooting. */
    stats() {
      return { version: VERSION, generation, refs: refs.size, url: location.href, readyState: document.readyState }
    },
  }

  Object.defineProperty(api, 'generation', { get: () => generation, enumerable: true })

  globalThis.__DSH__ = api
})()
