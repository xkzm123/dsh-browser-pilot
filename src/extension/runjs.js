/**
 * Truncate a `page.runJs` result to a size a model can read.
 *
 * A page can return megabytes from one expression; the byte ceiling and the
 * `json` flag are what turn that into "here is the first 200 KB, and it was an
 * object, not a string".
 *
 * @module dsh-browser-pilot/extension/runjs
 */

import { RUN_JS_LIMIT_BYTES, RUN_JS_LIMIT_CHARS } from './config.js'
import { utf8Bytes } from './util.js'
export function truncateRunJs(value) {
  if (value === undefined) return { value: undefined, truncated: false, bytes: 0 }
  const isString = typeof value === 'string'
  let text
  if (isString) text = value
  else {
    try {
      text = JSON.stringify(value)
    } catch {
      text = String(value)
    }
  }
  if (typeof text !== 'string') return { value, truncated: false, bytes: 0 }
  const bytes = utf8Bytes(text)
  if (bytes <= RUN_JS_LIMIT_BYTES) return { value, truncated: false, bytes }
  return { value: text.slice(0, RUN_JS_LIMIT_CHARS), truncated: true, bytes, json: !isString }
}
