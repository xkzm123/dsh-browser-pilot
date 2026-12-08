/**
 * The small slice of the wire protocol a content script needs.
 *
 * The page-side `fail()` reports the same codes the service worker reports, and
 * `retryable` is read from the catalogue rather than copied: 2.2.2 shipped a
 * hand-copied table in the content script that had already lost CDP_DETACHED and
 * CDP_TIMEOUT.
 *
 * @module dsh-browser-pilot/extension/content/protocol
 */

export { ERROR_CODES, PROTOCOL_VERSION } from '../protocol.js'
