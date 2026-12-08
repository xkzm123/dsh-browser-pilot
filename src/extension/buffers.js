/**
 * Read back the console/network ring buffers for one tab.
 *
 * The buffers are filled by the debugger listeners in lifecycle.js and trimmed
 * to `BUFFER_LIMIT` entries; this module only filters by timestamp and limit.
 *
 * @module dsh-browser-pilot/extension/buffers
 */

import { state } from './state.js'
import { clamp } from './util.js'
export function readBuffer(kind, tabId, params) {
  const p = params || {}
  const limit = clamp(p.limit, 1, 1000, 100)
  const since = Number.isFinite(p.since) ? p.since : 0
  const list = kind === 'console' ? state.consoleBuf.get(tabId) || [] : state.netBuf.get(tabId) || []
  const filtered = list.filter((entry) => entry.ts >= since)
  const errors = filtered.slice(Math.max(0, filtered.length - limit))
  const result = {
    errors,
    count: errors.length,
    total: list.length,
    tabId,
    held: state.held.has(tabId),
  }
  if (!state.held.has(tabId)) {
    result.note = 'only events since attach; use debugger.attach({hold:true}) to capture'
  }
  return result
}
