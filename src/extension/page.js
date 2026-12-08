/**
 * Dispatch into the ISOLATED world (content/dom-actions.js).
 *
 * `executeScript` is idempotent by design: the content script installs itself
 * once and keeps its ref table, so a repeat injection is only needed when the
 * dispatcher is genuinely absent (a fresh tab, a navigation, an extension
 * reload). `runInPage` therefore asks first and injects on demand — the old
 * unconditional `ensureContentScript` paid for a second IPC on every single
 * call, and re-ran a 478-line bundle each time.
 *
 * @module dsh-browser-pilot/extension/page
 */

import { DOM_SCRIPT } from './config.js'
import { VERSION as PAGE_VERSION } from './content/constants.js'
import { assertInjectable } from './tabs.js'
import { bridgeError, clamp, sleep } from './util.js'
// ------------------------------------------------------------ in-page bridge

/**
 * Runs in the ISOLATED world: hand one method to the installed dispatcher.
 *
 * `version` is passed in rather than imported: this function is serialised with
 * `Function.prototype.toString()`, so it cannot close over a module constant. If
 * it could, a stale dispatcher left over from a previous build would answer
 * forever — the lazy path only re-injects on this exact miss.
 *
 * @param method - page method name.
 * @param params - its parameters.
 * @param version - the dispatcher revision this worker expects.
 */
export function dispatchInPage(method, params, version) {
  const dsh = globalThis.__DSH__
  if (!dsh || typeof dsh.dispatch !== 'function' || dsh.version !== version) {
    return {
      __error: {
        code: 'FRAME_MISSING',
        message: dsh
          ? `dom-actions.js speaks version ${String(dsh.version)}, this worker needs ${String(version)}`
          : 'dom-actions.js did not install __DSH__',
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
  // Lazy injection: the content script usually survives from the previous call,
  // so a missing `__DSH__` is the only reason to pay for a second round trip.
  const first = await dispatchOnce(tabId, method, params)
  if (!isMissingDispatcher(first)) return unwrapInPage(first)
  await ensureContentScript(tabId)
  return unwrapInPage(await dispatchOnce(tabId, method, params))
}

/** One `executeScript` hop into the ISOLATED world; errors become catalogued codes. */
async function dispatchOnce(tabId, method, params) {
  let results
  try {
    results = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'ISOLATED',
      func: dispatchInPage,
      args: [method, params || {}, PAGE_VERSION],
    })
  } catch (e) {
    throw mapScriptError(e)
  }
  return Array.isArray(results) && results[0] ? results[0].result : undefined
}

/** True when the page answered "no dispatcher here" — the one retryable miss. */
function isMissingDispatcher(value) {
  return Boolean(value && typeof value === 'object' && value.__error && value.__error.code === 'FRAME_MISSING')
}

/**
 * Turn an in-page `{__error}` envelope into a thrown catalogue error.
 *
 * Both worlds answer in this envelope — the ISOLATED dispatcher and the
 * MAIN-world functions injected with `executeScript({func})` — so the
 * translation lives in one place. `retryable` stays a property of the code
 * unless the page stated it explicitly.
 *
 * @param value - the value `dispatchInPage` (or a MAIN-world func) returned.
 * @returns the value, when it is not an error envelope.
 */
export function unwrapInPage(value) {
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
