/**
 * Dispatch into the ISOLATED world (content/dom-actions.js).
 *
 * `executeScript` is idempotent by design: the content script installs itself
 * once and keeps its ref table, so every call here is "ensure installed, then
 * call `__DSH__.dispatch`" plus the error translation that turns an injected
 * exception into a catalogued code.
 *
 * @module dsh-browser-pilot/extension/page
 */

import { DOM_SCRIPT } from './config.js'
import { assertInjectable } from './tabs.js'
import { bridgeError, clamp, sleep } from './util.js'
// ------------------------------------------------------------ in-page bridge

export function dispatchInPage(method, params) {
  const dsh = globalThis.__DSH__
  if (!dsh || typeof dsh.dispatch !== 'function') {
    return {
      __error: {
        code: 'FRAME_MISSING',
        message: 'dom-actions.js did not install __DSH__',
        hint: 'Reload the tab and retry.',
        retryable: true,
      },
    }
  }
  return dsh.dispatch(method, params)
}

export function refToSelectorInPage(ref) {
  const dsh = globalThis.__DSH__
  if (!dsh || typeof dsh.refToSelector !== 'function') return null
  return dsh.refToSelector(ref)
}

export function readyStateInPage() {
  return { readyState: document.readyState, timeOrigin: performance.timeOrigin, href: location.href }
}

export function mapScriptError(e) {
  const message = String((e && e.message) || e || 'script injection failed')
  if (/No tab with id|Invalid tab ID/i.test(message)) return bridgeError('TAB_NOT_FOUND', message, 'Run tabs.list to pick a live tabId.')
  if (/Cannot access contents of|extensions gallery cannot be scripted|Cannot access a chrome|Missing host permission/i.test(message)) {
    return bridgeError(
      'UNSUPPORTED_PAGE',
      message,
      'This page refuses injection (chrome://, the Web Store, file://, or a site you removed access from).',
    )
  }
  if (
    /Frame with ID .* was removed|The frame was removed|No frame with id|document is not ready|Extension context invalidated/i.test(message)
  ) {
    return bridgeError('FRAME_MISSING', message, 'The page navigated mid-call; retry once it settles.')
  }
  return bridgeError('INTERNAL', message, 'Retry the call; if it repeats, reload the tab.')
}

export async function ensureContentScript(tabId) {
  // UNVERIFIED: Q4 — whether re-running executeScript({files}) replaces or merges
  // globalThis.__DSH__ in the ISOLATED world. The file guards on
  // `__DSH__.version === 3`, so either behaviour keeps one instance alive.
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: [DOM_SCRIPT], world: 'ISOLATED' })
  } catch (e) {
    throw mapScriptError(e)
  }
}

export async function runInPage(tabId, method, params) {
  await assertInjectable(tabId)
  await ensureContentScript(tabId)
  let results
  try {
    results = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'ISOLATED',
      func: dispatchInPage,
      args: [method, params || {}],
    })
  } catch (e) {
    throw mapScriptError(e)
  }
  const value = Array.isArray(results) && results[0] ? results[0].result : undefined
  if (value && typeof value === 'object' && value.__error) {
    const body = value.__error
    throw bridgeError(body.code, body.message, body.hint, typeof body.retryable === 'boolean' ? body.retryable : undefined)
  }
  return value
}

/** page.wait survives a navigation: the frame is gone for a moment, then back. */
export async function runWaitResilient(tabId, params) {
  const timeoutMs = clamp(params.timeoutMs, 0, 120_000, 10_000)
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      return await runInPage(tabId, 'page.wait', { ...params, timeoutMs: Math.max(0, deadline - Date.now()) })
    } catch (e) {
      const code = e && e.code
      if (code !== 'FRAME_MISSING') throw e
      if (Date.now() >= deadline) {
        throw bridgeError(
          'TIMEOUT',
          `page.wait timed out after ${timeoutMs} ms`,
          'The page kept navigating; wait for it to settle, then retry.',
        )
      }
      await sleep(100)
    }
  }
}

export async function refToSelector(tabId, ref) {
  let results
  try {
    results = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'ISOLATED',
      func: refToSelectorInPage,
      args: [ref],
    })
  } catch (e) {
    throw mapScriptError(e)
  }
  const selector = Array.isArray(results) && results[0] ? results[0].result : null
  if (typeof selector !== 'string' || !selector) {
    throw bridgeError(
      'ELEMENT_NOT_FOUND',
      `ref ${ref} is not bound in this page`,
      'Take a fresh page.snapshot; refs do not survive a navigation.',
    )
  }
  return selector
}
