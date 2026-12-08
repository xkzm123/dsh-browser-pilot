/**
 * `page.capture` — page traffic observed without the debugger.
 *
 * The collector (`content/capture-main.js`) lives in the page's MAIN world and
 * owns a ring of entries in `window.__DSH_CAP.entries`. This module is the
 * worker half: it injects the collector, keeps a per-tab mirror so a read is
 * one message away, and — the point of the fallback — recovers the ring from
 * the page when that mirror is empty.
 *
 * MV3 evicts an idle service worker after about 30 s. The page ring does not
 * care: it is whatever the tab still has in memory. Reading only `state`
 * therefore turned a live capture into "no entries" after any quiet period,
 * which read as "the page sent nothing" rather than "the worker forgot".
 *
 * Nothing here touches `chrome.debugger`: capture is the non-CDP alternative to
 * `page.networkErrors`, and the two must stay independent.
 *
 * @module dsh-browser-pilot/extension/capture
 */

import { CAP_ENTRY_KEYS, CAP_LIMIT, CAP_PREVIEW_CHARS } from './capture-shared.js'
import { CAPTURE_SCRIPT } from './config.js'
import { mapScriptError } from './page.js'
import { state } from './state.js'
import { assertInjectable } from './tabs.js'
import { clamp } from './util.js'

/** Read ceiling for one call; the tool layer documents the same number. */
const READ_LIMIT_MAX = 1_500

/** Default page read ceiling when the caller names none. */
const READ_LIMIT_DEFAULT = 100

/**
 * Copy one entry into a shape the worker owns.
 *
 * Entries arrive from two untrusted realms — a `CustomEvent` detail the page
 * could fabricate, and an `executeScript` return value the page can influence —
 * so every field is type-checked, unknown keys are dropped, and strings are
 * clipped to the preview ceiling. `ts` is always a number: sorting and `since`
 * filtering depend on it.
 *
 * @param entry - whatever arrived.
 * @returns a clean entry, or null when there is nothing worth keeping.
 */
export function sanitize(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null
  const out = { ts: Number.isFinite(entry.ts) ? Math.round(entry.ts) : Date.now() }
  for (const key of CAP_ENTRY_KEYS) {
    if (key === 'ts') continue
    const value = entry[key]
    if (value === undefined || value === null) continue
    if (typeof value === 'boolean') {
      out[key] = value
      continue
    }
    if (typeof value === 'number') {
      if (Number.isFinite(value)) out[key] = Math.round(value)
      continue
    }
    out[key] = String(value).slice(0, CAP_PREVIEW_CHARS)
  }
  // An entry with neither a URL nor a socket event carries no information.
  if (!out.url && !out.event) return null
  return out
}

/**
 * Append one entry forwarded by the ISOLATED world.
 *
 * @param tabId - sender tab, or a non-integer when the message had no sender.
 * @param entry - raw entry from the bridge.
 * @returns the stored entry, or null when it was rejected.
 */
export function appendCapture(tabId, entry) {
  if (!Number.isInteger(tabId)) return null
  const clean = sanitize(entry)
  if (!clean) return null
  const list = state.captureBuf.get(tabId) || []
  list.push(clean)
  if (list.length > CAP_LIMIT) list.splice(0, list.length - CAP_LIMIT)
  state.captureBuf.set(tabId, list)
  return clean
}

/**
 * Read the collector's ring out of the page's MAIN world.
 *
 * Runs in the page, so it must stay self-contained: no imports, no module
 * constants. An unreadable page (a navigation in flight, a frame that was
 * removed, a restricted tab) answers an empty list rather than throwing — a
 * capture read is never a reason to fail a call the caller can retry.
 *
 * @param tabId - target tab.
 * @returns sanitized entries, oldest first, capped at the ring depth.
 */
async function readPageRing(tabId) {
  let results
  try {
    results = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: readCaptureRing })
  } catch {
    return []
  }
  const raw = Array.isArray(results) && results[0] ? results[0].result : null
  if (!Array.isArray(raw)) return []
  const clean = []
  for (const entry of raw) {
    const item = sanitize(entry)
    if (item) clean.push(item)
  }
  return clean.slice(-CAP_LIMIT)
}

/** Runs in the MAIN world: read the page ring without touching it. */
function readCaptureRing() {
  const cap = globalThis.__DSH_CAP
  return cap && Array.isArray(cap.entries) ? cap.entries : []
}

/**
 * Inject the collector and empty its ring.
 *
 * Re-injecting is the reset: the file installs its hooks once and clears
 * `entries` in place on every later injection, so a started capture begins with
 * an empty ring without reinstalling anything on the page.
 *
 * @param tabId - target tab.
 */
export async function captureStart(tabId) {
  await assertInjectable(tabId)
  try {
    await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', files: [CAPTURE_SCRIPT] })
  } catch (e) {
    throw mapScriptError(e)
  }
  state.captureBuf.set(tabId, [])
  return {
    tabId,
    started: true,
    paused: false,
    limit: CAP_LIMIT,
    note: 'collection runs in the page MAIN world: fetch, XHR and WebSocket are recorded; reloading the tab removes the hooks',
  }
}

/**
 * Stop recording new entries. The ring keeps what was already captured.
 *
 * @param tabId - target tab.
 */
export async function captureStop(tabId) {
  await assertInjectable(tabId)
  let results
  try {
    results = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: pauseCaptureRing })
  } catch (e) {
    throw mapScriptError(e)
  }
  const paused = Boolean(Array.isArray(results) && results[0] ? results[0].result : false)
  const buffered = state.captureBuf.get(tabId) || []
  return { tabId, stopped: true, paused, buffered: buffered.length, total: buffered.length }
}

/** Runs in the MAIN world: flip the collector's pause flag. */
function pauseCaptureRing() {
  const cap = globalThis.__DSH_CAP
  if (cap) cap.paused = true
  return Boolean(cap)
}

/**
 * Read what has been captured for one tab.
 *
 * @param tabId - target tab.
 * @param params - `{ since, limit }`.
 * @returns `{ entries, count, total, tabId, since, limit, source, note? }`.
 */
export async function captureRead(tabId, params) {
  const p = params || {}
  const limit = clamp(p.limit, 1, READ_LIMIT_MAX, READ_LIMIT_DEFAULT)
  const since = Number.isFinite(p.since) ? p.since : 0

  let list = state.captureBuf.get(tabId) || []
  let source = 'worker'
  if (list.length === 0) {
    // Empty here does not mean empty in the page: the worker may have been
    // evicted, or the bridge may be missing while the collector still records.
    const recovered = await readPageRing(tabId)
    if (recovered.length > 0) {
      state.captureBuf.set(tabId, recovered)
      list = recovered
      source = 'page'
    }
  }

  const filtered = list.filter((entry) => entry.ts >= since)
  const entries = filtered.slice(Math.max(0, filtered.length - limit))
  const result = { entries, count: entries.length, total: list.length, tabId, since, limit, source }
  if (source === 'page') {
    result.note = 'the service worker had restarted; entries were recovered from the page ring'
  } else if (entries.length === 0) {
    result.note = 'nothing captured yet: call page.capture {action:"start"} before the traffic you want to observe'
  }
  return result
}

export default { appendCapture, captureRead, captureStart, captureStop, sanitize }
