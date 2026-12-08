/**
 * Network capture, without the debugger.
 *
 * `page.consoleErrors` / `page.networkErrors` read CDP ring buffers, so they die
 * the moment a DevTools session owns the tab. This module is the other half: a
 * MAIN-world collector (`content/capture-main.js`) hooks `fetch`, `XMLHttpRequest`
 * and `WebSocket` inside the page, relays each entry through the ISOLATED content
 * script, and the worker keeps a per-tab ring here.
 *
 * Nothing in this path calls `ensureDebugger`, which is the whole point.
 *
 * The page can forge these messages, so every field is sanitised and capped: a
 * hostile page must not be able to push a 500 MB "body" into the worker.
 *
 * @module dsh-browser-pilot/extension/capture
 */

import { CAPTURE_SCRIPT } from './config.js'
import { ensureContentScript, mapScriptError } from './page.js'
import { state } from './state.js'
import { assertInjectable } from './tabs.js'
import { clamp } from './util.js'

/** Per-tab ring depth kept in the worker. */
const MAX_ENTRIES_PER_TAB = 1500

/** Character ceiling for any single relayed string. */
const MAX_TEXT = 4000

/** Default page size for one `page.captureRead`. */
const DEFAULT_READ = 100

/**
 * Keep only the fields the tool layer documents, with every string capped.
 *
 * @param entry - whatever arrived over `postMessage`.
 * @returns a clean entry, or null when the payload is not an object.
 */
function sanitize(entry) {
  if (!entry || typeof entry !== 'object') return null
  const text = (value) => (typeof value === 'string' ? value.slice(0, MAX_TEXT) : null)
  return {
    t: Number.isFinite(entry.t) ? Math.round(entry.t) : Date.now(),
    kind: typeof entry.kind === 'string' ? entry.kind.slice(0, 24) : 'unknown',
    method: text(entry.method),
    url: text(entry.url),
    status: Number.isFinite(entry.status) ? entry.status : null,
    ms: Number.isFinite(entry.ms) ? Math.round(entry.ms) : null,
    bytes: Number.isFinite(entry.bytes) ? entry.bytes : null,
    error: text(entry.error),
    requestBody: text(entry.requestBody),
    body: text(entry.body),
  }
}

/**
 * Append one relayed entry. Called from the `runtime.onMessage` listener.
 *
 * @param tabId - tab the content script belongs to (from `sender.tab`).
 * @param entry - raw payload.
 */
export function recordCapture(tabId, entry) {
  if (!Number.isInteger(tabId)) return
  const clean = sanitize(entry)
  if (!clean) return
  let ring = state.captureBuf.get(tabId)
  if (!ring) {
    ring = []
    state.captureBuf.set(tabId, ring)
  }
  ring.push(clean)
  if (ring.length > MAX_ENTRIES_PER_TAB) ring.splice(0, ring.length - MAX_ENTRIES_PER_TAB)
}

/**
 * Install the MAIN-world collector and start a fresh ring.
 *
 * @param tabId - target tab.
 * @returns `{ capturing, startedAt, note }`.
 */
export async function captureStart(tabId) {
  await assertInjectable(tabId)
  // The ISOLATED script owns the relay listener; install it before the collector
  // so the first entries are not posted into a page that cannot forward them.
  await ensureContentScript(tabId)
  state.captureBuf.set(tabId, [])
  state.captureStartedAt.set(tabId, Date.now())
  try {
    await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', files: [CAPTURE_SCRIPT] })
  } catch (e) {
    throw mapScriptError(e)
  }
  return {
    tabId,
    capturing: true,
    startedAt: state.captureStartedAt.get(tabId),
    note: 'DevTools may stay open: this path never attaches the debugger.',
  }
}

/**
 * Read what has been captured so far.
 *
 * @param tabId - target tab.
 * @param params - `{ since?, limit? }`; `since` is a millisecond timestamp.
 */
export async function captureRead(tabId, params = {}) {
  const ring = state.captureBuf.get(tabId) || []
  const limit = clamp(params.limit, 1, MAX_ENTRIES_PER_TAB, DEFAULT_READ)
  const since = Number.isFinite(params.since) ? params.since : 0
  const filtered = since > 0 ? ring.filter((entry) => entry.t >= since) : ring
  const entries = filtered.slice(-limit)
  return {
    entries,
    count: entries.length,
    total: ring.length,
    startedAt: state.captureStartedAt.get(tabId) || null,
  }
}

/**
 * Pause collection without unhooking the page.
 *
 * @param tabId - target tab.
 */
export async function captureStop(tabId) {
  let stopped = false
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: () => {
        const api = window.__DSH_CAP
        if (!api) return false
        api.paused = true
        return true
      },
    })
    stopped = Array.isArray(results) && results[0] ? results[0].result === true : false
  } catch (e) {
    throw mapScriptError(e)
  }
  return { tabId, capturing: false, stopped, kept: (state.captureBuf.get(tabId) || []).length }
}
