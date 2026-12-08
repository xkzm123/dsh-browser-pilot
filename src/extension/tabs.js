/**
 * Tab identity and "can this page be scripted?" policy.
 *
 * Every handler resolves its target through `resolveTabId`, which is why a
 * per-call `tabId` outranks the remembered one, and every injection passes
 * `classifyUrl` first so a chrome:// or store page fails with a reason the
 * model can act on instead of a raw Chrome error.
 *
 * @module dsh-browser-pilot/extension/tabs
 */

import { state } from './state.js'
import { bridgeError } from './util.js'
// -------------------------------------------------------------- tab routing

export async function getTab(tabId) {
  try {
    return await chrome.tabs.get(tabId)
  } catch {
    return null
  }
}

export async function resolveTabId(explicit) {
  if (Number.isInteger(explicit)) {
    const tab = await getTab(explicit)
    if (!tab) throw bridgeError('TAB_NOT_FOUND', `no tab with id ${explicit}`, 'Run tabs.list to pick a live tabId.')
    state.lastTabId = explicit
    return explicit
  }
  if (Number.isInteger(state.lastTabId)) {
    const remembered = await getTab(state.lastTabId)
    if (remembered) return state.lastTabId
    state.lastTabId = null
  }
  const active = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
  const tab = active && active[0]
  if (tab && Number.isInteger(tab.id)) {
    state.lastTabId = tab.id
    return tab.id
  }
  throw bridgeError(
    'TAB_NOT_SPECIFIED',
    'no tabId was given and no default tab could be resolved',
    'Pass tabId, or focus a normal page in the current window first.',
  )
}

export const BLOCKED_SCHEMES = new Set([
  'chrome:',
  'chrome-untrusted:',
  'chrome-search:',
  'chrome-native:',
  'chrome-extension:',
  'edge:',
  'edge-untrusted:',
  'edge-extension:',
  'moz-extension:',
  'about:',
  'view-source:',
  'devtools:',
  'file:',
  'opera:',
  'brave:',
  'vivaldi:',
])

export function classifyUrl(url) {
  const raw = String(url || '')
  if (!raw) return { ok: false, message: 'the tab has no URL yet', hint: 'Wait for the tab to finish loading, then retry.' }
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    return { ok: false, message: `unparseable url: ${raw.slice(0, 120)}`, hint: 'Wait for the navigation to settle.' }
  }
  if (BLOCKED_SCHEMES.has(parsed.protocol)) {
    return {
      ok: false,
      message: `${parsed.protocol} pages cannot be scripted`,
      hint: 'Open a normal http(s) page in that tab; chrome://, file:// and the extension gallery are off limits.',
    }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, message: `${parsed.protocol} is not an http(s) page`, hint: 'Only http(s) pages can be driven.' }
  }
  const host = parsed.hostname.toLowerCase()
  if (host === 'chromewebstore.google.com' || (host === 'chrome.google.com' && parsed.pathname.startsWith('/webstore'))) {
    return { ok: false, message: 'the Chrome Web Store cannot be scripted', hint: 'Chrome blocks every extension from injecting there.' }
  }
  if (host === 'microsoftedge.microsoft.com' && parsed.pathname.startsWith('/addons')) {
    return { ok: false, message: 'the Edge Add-ons store cannot be scripted', hint: 'Edge blocks every extension from injecting there.' }
  }
  return { ok: true }
}

export async function assertInjectable(tabId) {
  const tab = await getTab(tabId)
  if (!tab) throw bridgeError('TAB_NOT_FOUND', `no tab with id ${tabId}`, 'Run tabs.list to pick a live tabId.')
  if (tab.discarded) {
    throw bridgeError('TAB_DISCARDED', 'the tab was discarded by Chrome', 'Call tabs.activate to reload it, then retry.')
  }
  const verdict = classifyUrl(tab.url || tab.pendingUrl || '')
  if (!verdict.ok) throw bridgeError('UNSUPPORTED_PAGE', verdict.message, verdict.hint)
  return tab
}
