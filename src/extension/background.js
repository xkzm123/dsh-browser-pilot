/**
 * dsh-browser-pilot — MV3 service worker (ES module, zero eval).
 *
 * Built by `npm run build` into `extension/background.js`; this entry only wires
 * the modules together. Responsibilities, one module each:
 *
 *   socket.js      one WebSocket to ws://<host>:<port>/, backoff, ping, hello
 *   router.js      frame router: `req` in, `res`/`event` out, ping/pong, cancel
 *   cdp.js         lazy chrome.debugger attach, getTargets reconciliation, idle detach
 *   page.js        in-page dispatch through content/dom-actions.js (ISOLATED world)
 *   handlers/*.js  the RPC surface, grouped by task
 *
 * Result shapes (the tool layer in lib/tools.js reads these):
 *   tabs.list        { tabs: [{tabId, windowId, url, title, active, audible, status, discarded, pinned}], count }
 *   tabs.get         Tab (as returned by chrome.tabs.get)
 *   tabs.open        Tab
 *   tabs.activate    { tabId, active: true }
 *   tabs.close       { tabId, closed: true }
 *   tabs.reload      { tabId, reloaded: true, bypassCache }
 *   tabs.goBack      { tabId, navigated: boolean }
 *   tabs.goForward   { tabId, navigated: boolean }
 *   page.navigate    { tabId, url, title, readyState, waited }
 *   page.screenshot  { format, width, height, bytes, dataUrl, fullPage, via, file }
 *   page.cookies     { cookies: [...], count }
 *   page.upload      { uploaded, selector, files }
 *   page.runJs       { value, type, truncated, bytes, exception }
 *   page.consoleErrors / page.networkErrors   { errors: [...], count, note? }
 *   debugger.*       see handlers/debugger.js
 *
 * State split (spec §3.2.2): pairing/clientId in storage.local, attached tabs and
 * hold mode in storage.session, socket/pending/refs in memory (rebuildable).
 *
 * @module dsh-browser-pilot/extension/background
 */

import { ensureWatchdog, registerListeners } from './lifecycle.js'
import { handleFrame } from './router.js'
import { connect, setFrameHandler } from './socket.js'
import { ensureHeldLoaded } from './storage.js'

// The socket owns the transport, the router owns frame semantics: hand the
// router over instead of letting socket.js import it (that would be a cycle).
setFrameHandler(handleFrame)

registerListeners()
void ensureWatchdog()
void ensureHeldLoaded().then(() => connect('boot'))
