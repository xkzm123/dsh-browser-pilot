/**
 * Small pure helpers shared by the worker modules.
 *
 * Nothing here touches `chrome` or the network, so a mistake in this file shows
 * up in a plain unit test rather than in a browser.
 *
 * @module dsh-browser-pilot/extension/util
 */

import { ERROR_CODES } from './protocol.js'
// --------------------------------------------------------------- utilities

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)))
export const encoder = new TextEncoder()

/** Build a BridgeError-shaped body from the catalogue. */
export function bridgeError(code, message = '', hint = '', retryable) {
  const known = Object.hasOwn(ERROR_CODES, code) ? code : 'INTERNAL'
  // `ERROR_CODES[known]` is a `{ retryable }` record, not the boolean itself.
  // Storing the record here made `typeof body.retryable !== 'boolean'`, which is
  // exactly the test `router.normalizeError` uses to recognise a protocol error —
  // so every code raised through this helper (DEBUGGER_ALREADY_ATTACHED,
  // CDP_DISABLED, TAB_NOT_FOUND from an in-worker call …) arrived at the host as
  // a plain INTERNAL and the caller lost the one signal it could act on.
  const budget = typeof retryable === 'boolean' ? retryable : (ERROR_CODES[known]?.retryable ?? false)
  const body = {
    code: known,
    message: String(message || known),
    retryable: budget,
  }
  if (hint) body.hint = String(hint)
  return body
}

export function utf8Bytes(text) {
  try {
    return encoder.encode(String(text)).length
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

export function jsonBytes(value) {
  try {
    return utf8Bytes(JSON.stringify(value))
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

export function clamp(value, min, max, fallback) {
  if (!Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.round(value)))
}

export function browserName() {
  const ua = typeof navigator !== 'undefined' && navigator.userAgent ? navigator.userAgent : ''
  if (ua.includes('Edg/')) return 'edge'
  if (ua.includes('OPR/')) return 'opera'
  if (ua.includes('Brave')) return 'brave'
  return 'chrome'
}

export function parsePairing(text) {
  const raw = String(text == null ? '' : text).trim()
  const match = /^([a-z0-9.-]+):(\d{1,5})#([0-9a-f]{64})$/i.exec(raw)
  if (!match) return null
  const port = Number(match[2])
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null
  return { host: match[1], port, token: match[3].toLowerCase() }
}

export function maskPair(pair) {
  const raw = String(pair || '')
  const at = raw.indexOf('#')
  if (at < 0) return raw
  const token = raw.slice(at + 1)
  return `${raw.slice(0, at)}#${token.slice(0, 4)}…(${token.length})`
}
