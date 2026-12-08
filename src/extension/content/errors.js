/**
 * In-page error plumbing: one `fail()` shape, catalogue-derived retryability.
 *
 * The page side answers the same error codes as the worker. 2.2.2 kept a
 * hand-copied retry table here that had already lost CDP_DETACHED and
 * CDP_TIMEOUT; the table is now derived from `lib/protocol.js` at build time.
 *
 * @module dsh-browser-pilot/extension/content/errors
 */

import { ERROR_CODES } from './protocol.js'
// ------------------------------------------------------------- error plumbing

/** retryable is a property of the code; lib/protocol.js owns the catalogue. */
export const RETRYABLE = Object.fromEntries(Object.entries(ERROR_CODES).map(([code, meta]) => [code, meta.retryable === true]))

export const fail = (code, message, hint) => ({
  __error: {
    code: Object.hasOwn(RETRYABLE, code) ? code : 'INTERNAL',
    message: String(message || code),
    hint: String(hint || ''),
    retryable: RETRYABLE[code] === true,
  },
})

export const CLOSED_SHADOW_HINT =
  'The element may be inside a closed shadow root, which no script can reach. Try a selector on a light-DOM ancestor, or page.text on the host.'
export const REF_HINT = 'refs are bound to the last page.snapshot generation; take a fresh snapshot.'
