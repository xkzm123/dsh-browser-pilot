/**
 * Mutable worker state that outlives one request.
 *
 * Pairing/clientId live in storage, but everything here is rebuildable memory:
 * the socket, the pending frame map, per-tab locks and idle timers, and the
 * console/network ring buffers. Keeping it in one module is what lets the rest
 * of the worker stay stateless.
 *
 * @module dsh-browser-pilot/extension/state
 */

import { BACKOFF_START_MS } from './config.js'
// ------------------------------------------------------------------- state

export const state = {
  socket: null,
  connecting: false,
  manualClose: false,
  backoff: BACKOFF_START_MS,
  retryTimer: null,
  pingTimer: null,
  pending: new Map(),
  lastTabId: null,
  sessionId: '',
  lastError: '',
  lastPongAt: 0,
  tabLocks: new Map(),
  idleTimers: new Map(),
  consoleBuf: new Map(),
  netBuf: new Map(),
  /** Per-tab network entries relayed from the MAIN-world collector. */
  captureBuf: new Map(),
  /** When the current capture session started, per tab. */
  captureStartedAt: new Map(),
  requestUrls: new Map(),
  held: new Set(),
  heldLoaded: false,
}
