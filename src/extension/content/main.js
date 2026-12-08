/**
 * dsh-browser-pilot — in-page DOM actions (built into content/dom-actions.js).
 *
 * Injected into the ISOLATED world by the service worker:
 *   1. chrome.scripting.executeScript({ files: ['content/dom-actions.js'] })  — idempotent
 *   2. chrome.scripting.executeScript({ func: (m, p) => __DSH__.dispatch(m, p) })
 *
 * The bundle is a classic script on purpose: no import/export at runtime, no
 * eval, no new Function. Every entry point returns a JSON-serialisable value, or
 * `{ __error: {...} }` carrying a code from lib/protocol.js ERROR_CODES. Nothing
 * throws outward.
 *
 * `ref` handles live only in `__DSH__.refs` (a Map). No attribute, class or
 * data-* marker is ever written to the page DOM: a MutationObserver or a
 * framework diff would see it, and a stale marker outlives the snapshot.
 *
 * This file also owns the ISOLATED end of the capture bridge: the MAIN-world
 * collector (`capture-main.js`) dispatches `__dsh_cap_event__` on `document`,
 * and the listener below forwards each entry to the worker. No
 * `window.postMessage` is used, so a page's own `message` listeners never see
 * extension traffic.
 *
 * @module dsh-browser-pilot/extension/content/main
 */

import { CAP_ENTRY_KEYS, CAP_EVENT } from '../capture-shared.js'
import { VERSION } from './constants.js'
import { cssPath } from './dom.js'
import { fail } from './errors.js'
import { HANDLERS } from './handlers.js'
import { generation, refs } from './state.js'

/** Dispatch one in-page method; never throws, always answers a serialisable value. */
export async function dispatch(method, params) {
  try {
    const handler = HANDLERS[method]
    if (typeof handler !== 'function') {
      return fail(
        'BAD_REQUEST',
        `unknown page method: ${String(method)}`,
        'The extension only dispatches methods declared in lib/protocol.js.',
      )
    }
    return await handler(params || {})
  } catch (e) {
    return fail('INTERNAL', String((e && e.message) || e), 'Retry once; if it repeats, reload the tab.')
  }
}

// Re-injection is expected: executeScript({files}) runs the file again on every
// call. Keep the first instance so refs and generation survive.
const existing = globalThis.__DSH__
if (!existing || existing.version !== VERSION || typeof existing.dispatch !== 'function') {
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
}

/**
 * Copy one capture entry out of the page realm.
 *
 * `capture-main.js` dispatches a `CustomEvent` whose `detail` is an object the
 * page world owns. Reading it from here works, but handing that wrapper to
 * `chrome.runtime.sendMessage` does not (structured clone rejects it), so the
 * fields are copied one by one into a plain object this world owns.
 *
 * @param detail - `event.detail` from the page.
 * @returns a structured-cloneable entry, or null when there is nothing usable.
 */
function copyCaptureEntry(detail) {
  const copy = {}
  for (const key of CAP_ENTRY_KEYS) {
    const value = detail[key]
    if (value === undefined || value === null) continue
    if (typeof value === 'boolean') {
      copy[key] = value
      continue
    }
    if (typeof value === 'number') {
      if (Number.isFinite(value)) copy[key] = value
      continue
    }
    copy[key] = String(value)
  }
  return Object.keys(copy).length > 0 ? copy : null
}

/**
 * Forward the MAIN world's capture events to the service worker.
 *
 * Bound once per document: `ensureContentScript` re-runs this file on every
 * injection, and a second listener would double every entry. The guard is the
 * global below, not the `__DSH__` instance — the bridge must survive a version
 * bump that replaces the dispatcher.
 */
function startCaptureBridge() {
  if (globalThis.__DSH_CAP_BRIDGE__ === true) return
  globalThis.__DSH_CAP_BRIDGE__ = true
  document.addEventListener(
    CAP_EVENT,
    (event) => {
      let entry = null
      try {
        const detail = /** @type {CustomEvent} */ (event).detail
        entry = detail ? copyCaptureEntry(detail) : null
      } catch {
        entry = null
      }
      if (!entry) return
      try {
        chrome.runtime.sendMessage({ type: 'cap', entry }, () => {
          // No receiver means the worker is being restarted; the entry is still
          // in the page ring, and page.capture reads from there.
          void chrome.runtime.lastError
        })
      } catch {
        /* the extension context went away mid-navigation */
      }
    },
    true,
  )
}

startCaptureBridge()
