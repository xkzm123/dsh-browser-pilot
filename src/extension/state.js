/**
 * Mutable worker state that outlives one request.
 *
 * Pairing/clientId live in storage, but everything here is rebuildable memory:
 * the socket, the pending frame map, per-tab locks and idle timers, the
 * console/network ring buffers, and the captured page traffic. Keeping it in
 * one module is what lets the rest of the worker stay stateless.
 *
 * `captureBuf` is the one buffer that is rebuildable from outside: the page
 * keeps its own ring in `window.__DSH_CAP.entries`, so an evicted worker
 * recovers what it missed instead of reporting an empty capture.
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
  captureBuf: new Map(),
  requestUrls: new Map(),
  held: new Set(),
  heldLoaded: false,
}
