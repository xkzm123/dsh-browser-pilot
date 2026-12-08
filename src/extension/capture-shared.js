/**
 * The capture contract both worlds and both bundles agree on.
 *
 * `capture-main.js` runs in the page's MAIN world, `main.js` in the ISOLATED
 * world, `capture.js` in the service worker. Three realms, one shape: the event
 * name, the fields an entry may carry, the ring depth and the preview ceiling
 * live here so a field cannot be added on one side only.
 *
 * Everything in this file is a literal — the collector is bundled standalone
 * and injected as a classic script, so imports are inlined at build time.
 *
 * @module dsh-browser-pilot/extension/capture-shared
 */

/**
 * Event the MAIN-world collector dispatches on `document`.
 *
 * A `CustomEvent` on `document` rather than `window.postMessage`: a page that
 * listens on `message` for its own protocol must never see extension traffic,
 * and a capture entry is not a message between frames.
 */
export const CAP_EVENT = '__dsh_cap_event__'

/** Fields one captured entry may carry; anything else is dropped on the way in. */
export const CAP_ENTRY_KEYS = [
  'ts',
  'kind',
  'event',
  'method',
  'url',
  'status',
  'statusText',
  'ok',
  'responseType',
  'durationMs',
  'bytes',
  'requestBody',
  'preview',
  'error',
]

/** Ring depth kept per tab, in the page and in the worker buffer alike. */
export const CAP_LIMIT = 500

/** Characters of a request or response body kept for one entry. */
export const CAP_PREVIEW_CHARS = 2_000
