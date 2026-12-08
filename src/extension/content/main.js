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
 * @module dsh-browser-pilot/extension/content/main
 */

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

// The MAIN-world collector (content/capture-main.js) mirrors each network entry
// here with `postMessage`; this is the only bridge between the two worlds. The
// guard matters because `executeScript({files})` re-runs this file on every
// dispatch, and a second listener would double every entry.
if (!globalThis.__DSH_CAP_BRIDGE__) {
  globalThis.__DSH_CAP_BRIDGE__ = true
  globalThis.addEventListener('message', (event) => {
    if (event.source !== globalThis) return
    const data = event.data
    if (!data || typeof data !== 'object' || !data.__dsh_cap) return
    try {
      chrome.runtime.sendMessage({ type: 'dsh.cap', entry: data.__dsh_cap })
    } catch {
      /* the worker may be asleep; captureRead still answers from the page ring */
    }
  })
}
