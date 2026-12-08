/**
 * In-page actions: click, type, press key, scroll, select, computed styles.
 *
 * Typing goes through the native value setter and fires `input`, which is what
 * makes React-controlled inputs actually update. Clicks are dispatched with the
 * pointer/mouse sequence a real click produces, and a blocked element is
 * reported as ELEMENT_NOT_INTERACTABLE instead of being clicked anyway.
 *
 * @module dsh-browser-pilot/extension/content/actions
 */

import { POLL_MS } from './constants.js'
import { clamp, collapse, cssPath, isDisabled, isPointerBlocked, isVisible, rectOf, resolveElement, round, sleep } from './dom.js'
import { fail, REF_HINT } from './errors.js'
export const BUTTON_INDEX = { left: 0, middle: 1, right: 2 }

export function pointerInit(el, button, count) {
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

export function firePointer(el, type, init) {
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

export function checkInteractable(el, needVisible) {
  if (!el || !el.isConnected) return fail('ELEMENT_NOT_FOUND', 'element is detached', REF_HINT)
  if (needVisible && !isVisible(el)) {
    return fail(
      'ELEMENT_NOT_VISIBLE',
      `${el.localName || 'element'} has no visible box`,
      'Scroll it into view, open the menu that contains it, or wait for the animation to finish.',
    )
  }
  if (isDisabled(el))
    return fail('ELEMENT_NOT_INTERACTABLE', `${el.localName || 'element'} is disabled`, 'Enable the control, or pick another target.')
  if (isPointerBlocked(el))
    return fail(
      'ELEMENT_NOT_INTERACTABLE',
      `${el.localName || 'element'} is covered by another element`,
      'Close the overlay/dialog above it, or use page.query{op:"elementAt"} to see what is on top.',
    )
  return null
}

export async function click(params) {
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

export const nativeValueSetter = (() => {
  const proto = typeof HTMLInputElement !== 'undefined' ? HTMLInputElement.prototype : null
  const area = typeof HTMLTextAreaElement !== 'undefined' ? HTMLTextAreaElement.prototype : null
  return {
    input: proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null,
    textarea: area ? Object.getOwnPropertyDescriptor(area, 'value') : null,
  }
})()

export function setNativeValue(el, value) {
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

export function fireInput(el, data, inputType) {
  try {
    el.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        composed: true,
        data: data == null ? null : String(data),
        inputType: inputType || 'insertText',
      }),
    )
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

export function isEditable(el) {
  if (!el) return false
  const tag = String(el.localName || '').toLowerCase()
  if (tag === 'input' || tag === 'textarea') return true
  return Boolean(el.isContentEditable)
}

export async function typeInto(params) {
  const p = params || {}
  const text = typeof p.text === 'string' ? p.text : ''
  const resolved = resolveElement(p)
  if (resolved.error) return resolved.error
  const el = resolved.el

  if (!isEditable(el)) {
    return fail(
      'ELEMENT_NOT_INTERACTABLE',
      `${el.localName || 'element'} is not an input, textarea or contenteditable`,
      'page.type only writes into editable controls.',
    )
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

export const NAMED_KEYS = {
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

export function parseCombo(combo) {
  const raw = String(combo || '').trim()
  if (!raw) return null
  const parts = raw
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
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

export function defineLegacyKeyProps(event, keyCode) {
  try {
    Object.defineProperty(event, 'keyCode', { get: () => keyCode, configurable: true })
    Object.defineProperty(event, 'which', { get: () => keyCode, configurable: true })
    Object.defineProperty(event, 'charCode', { get: () => (event.type === 'keypress' ? keyCode : 0), configurable: true })
  } catch {
    /* a frozen event object is not worth failing the call over */
  }
}

export function pressKey(params) {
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

export function scrollToOrBy(params) {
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

export function selectOption(params) {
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
  else if (typeof p.label === 'string')
    index = options.findIndex((option) => collapse(option.label || option.text || '') === collapse(p.label))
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

export const DEFAULT_STYLE_PROPS = ['color', 'backgroundColor', 'borderTopColor', 'display', 'visibility', 'opacity']

export function sampleStyles(params) {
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
