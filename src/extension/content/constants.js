/**
 * Size and time ceilings for in-page work.
 *
 * These bound what one call may return (`maxChars`, snapshot limits) and how
 * long `page.wait` polls. The wire protocol constants come from
 * `./protocol.js`, not from here.
 *
 * @module dsh-browser-pilot/extension/content/constants
 */

export const VERSION = 3
export const MAX_TEXT_CHARS = 200_000
export const MAX_HTML_CHARS = 200_000
export const MAX_SHADOW_DEPTH = 5
export const DEFAULT_SNAPSHOT_LIMIT = 120
export const DEFAULT_QUERY_LIMIT = 40
export const DEFAULT_WAIT_MS = 10_000
export const POLL_MS = 100
export const MAX_BATCH_STEPS = 200
export const MAX_DEEP_SCAN_ELEMENTS = 4000
