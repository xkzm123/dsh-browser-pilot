/**
 * The worker's durable state: pairing string, client id, attached tabs, hold mode.
 *
 * `storage.local` keeps what must survive a browser restart (the pairing string
 * and the popup's hold preference); `storage.session` keeps what only has to
 * survive a service-worker eviction (which tabs were attached).
 *
 * @module dsh-browser-pilot/extension/storage
 */

import { state } from './state.js'
import { parsePairing } from './util.js'
// ------------------------------------------------------------------ storage

export async function getClientId() {
  try {
    const { clientId } = await chrome.storage.local.get('clientId')
    if (typeof clientId === 'string' && clientId.length >= 8) return clientId
  } catch {
    /* storage may be unavailable during a shutdown */
  }
  const id = crypto.randomUUID()
  try {
    await chrome.storage.local.set({ clientId: id })
  } catch {
    /* keep the in-memory id; it is regenerated on the next wake-up */
  }
  return id
}

export async function readPair() {
  try {
    const { pair } = await chrome.storage.local.get('pair')
    return typeof pair === 'string' ? parsePairing(pair) : null
  } catch {
    return null
  }
}

export async function currentCaps() {
  const caps = ['tabs', 'scripting', 'storage', 'alarms']
  try {
    if (await chrome.permissions.contains({ permissions: ['debugger'] })) caps.push('debugger')
  } catch {
    /* permissions API is always present in MV3; treat a throw as "no debugger" */
  }
  return caps
}

export async function readAttachedTabs() {
  try {
    const { attachedTabs } = await chrome.storage.session.get('attachedTabs')
    return Array.isArray(attachedTabs) ? attachedTabs.filter((id) => Number.isInteger(id)) : []
  } catch {
    return []
  }
}

export async function writeAttachedTabs(list) {
  const unique = Array.from(new Set(list.filter((id) => Number.isInteger(id))))
  try {
    await chrome.storage.session.set({ attachedTabs: unique })
  } catch {
    /* storage.session is best effort; getTargets() stays the source of truth */
  }
  return unique
}

export async function ensureHeldLoaded() {
  if (state.heldLoaded) return
  try {
    const { heldTabs } = await chrome.storage.session.get('heldTabs')
    if (Array.isArray(heldTabs)) state.held = new Set(heldTabs.filter((id) => Number.isInteger(id)))
  } catch {
    /* ignore */
  }
  state.heldLoaded = true
}

export async function persistHeld() {
  try {
    await chrome.storage.session.set({ heldTabs: Array.from(state.held) })
  } catch {
    /* ignore */
  }
}

/** Popup preference: attach with hold mode when the caller does not say. */
export async function readHoldDefault() {
  try {
    const { holdDefault } = await chrome.storage.local.get('holdDefault')
    return holdDefault === true
  } catch {
    return false
  }
}
