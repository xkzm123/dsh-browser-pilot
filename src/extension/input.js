/**
 * Raw CDP input: trusted clicks, typing and key combos.
 *
 * `trusted: true` exists for pages that ignore synthetic events (some canvas
 * apps, some bot checks). It moves the real cursor through Input.dispatchMouseEvent
 * / dispatchKeyEvent, which is why it needs the element's viewport point first.
 *
 * @module dsh-browser-pilot/extension/input
 */

import { cdp, ensureDebugger } from './cdp.js'
import { runInPage } from './page.js'
import { bridgeError, clamp } from './util.js'
export async function trustedClick(tabId, params) {
  await ensureDebugger(tabId)
  const point = await elementPoint(tabId, params)
  const button = params.button === 'right' ? 'right' : params.button === 'middle' ? 'middle' : 'left'
  const clickCount = clamp(params.count, 1, 3, 1)
  await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, button: 'none' })
  await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button, clickCount })
  await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button, clickCount })
  return { clicked: true, trusted: true, x: point.x, y: point.y, button, count: clickCount, selector: point.selector }
}

export async function trustedType(tabId, params) {
  await ensureDebugger(tabId)
  const point = await elementPoint(tabId, params)
  await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 })
  await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 })
  if (params.clear === true) {
    await cdp(tabId, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65 })
    await cdp(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65 })
    await cdp(tabId, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 })
    await cdp(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 })
  }
  const text = String(params.text || '')
  if (text) await cdp(tabId, 'Input.insertText', { text })
  return { typed: text.length, chars: text.length, trusted: true, x: point.x, y: point.y, selector: point.selector }
}

export async function trustedKey(tabId, params) {
  await ensureDebugger(tabId)
  const combo = parseKeyCombo(String(params.combo || ''))
  if (!combo)
    throw bridgeError('BAD_REQUEST', `cannot parse combo: ${String(params.combo || '')}`, 'Use "CTRL+SHIFT+I", "Enter" or "Escape".')
  if (params.ref || params.selector) {
    const point = await elementPoint(tabId, params)
    await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 })
    await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 })
  }
  const base = {
    key: combo.key,
    code: combo.code,
    windowsVirtualKeyCode: combo.keyCode,
    nativeVirtualKeyCode: combo.keyCode,
    modifiers: combo.modifiers,
  }
  await cdp(tabId, 'Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base })
  await cdp(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', ...base })
  return { combo: String(params.combo), key: combo.key, code: combo.code, trusted: true }
}

/** Centre of the target element in CSS pixels, resolved through the page. */
export async function elementPoint(tabId, params) {
  if (!params.selector && !params.ref) {
    throw bridgeError(
      'BAD_REQUEST',
      'a trusted event needs selector or ref',
      'Trusted clicks go through CDP at the element centre, so the target must be addressable.',
    )
  }
  const located = await runInPage(tabId, 'page.query', {
    op: 'styles',
    selector: params.selector,
    ref: params.ref,
    props: ['display', 'visibility'],
  })
  if (!located || !located.rect || located.rect.w <= 0 || located.rect.h <= 0) {
    throw bridgeError('ELEMENT_NOT_VISIBLE', 'the target has no box to click', 'Scroll it into view first, then retry.')
  }
  return {
    x: Math.round(located.rect.x + located.rect.w / 2),
    y: Math.round(located.rect.y + located.rect.h / 2),
    selector: located.selector,
  }
}

export const KEY_ALIASES = {
  enter: { key: 'Enter', code: 'Enter', keyCode: 13 },
  tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  pageup: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
}

export function parseKeyCombo(combo) {
  const parts = String(combo || '')
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
  if (!parts.length) return null
  let modifiers = 0
  let keyPart = null
  for (const part of parts) {
    const lower = part.toLowerCase()
    if (lower === 'ctrl' || lower === 'control') modifiers |= 2
    else if (lower === 'shift') modifiers |= 8
    else if (lower === 'alt' || lower === 'option') modifiers |= 1
    else if (lower === 'meta' || lower === 'cmd' || lower === 'command') modifiers |= 4
    else keyPart = part
  }
  if (!keyPart) return null
  const named = KEY_ALIASES[keyPart.toLowerCase()]
  if (named) return { ...named, modifiers }
  if (/^[a-zA-Z]$/.test(keyPart)) {
    const upper = keyPart.toUpperCase()
    return { key: modifiers & 8 ? upper : upper.toLowerCase(), code: `Key${upper}`, keyCode: upper.charCodeAt(0), modifiers }
  }
  if (/^[0-9]$/.test(keyPart)) return { key: keyPart, code: `Digit${keyPart}`, keyCode: keyPart.charCodeAt(0), modifiers }
  return null
}
