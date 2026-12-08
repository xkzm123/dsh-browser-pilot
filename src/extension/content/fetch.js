/**
 * `page.fetch` — send one HTTP request from the page's own origin.
 *
 * Lives in the ISOLATED world on purpose. `page.runJs` needs `chrome.debugger`,
 * and a tab can carry exactly one debugger client: while the user has DevTools
 * open on that tab, every CDP-backed method fails with
 * `DEBUGGER_ALREADY_ATTACHED`. A content script does not need the debugger, so
 * this is the one request primitive that keeps working in that situation — and
 * because the parameters are structured rather than arbitrary JavaScript, it is
 * also the safer half of the same power.
 *
 * Semantics that matter:
 *   - same-origin requests carry the page's cookies (`credentials: 'include'`),
 *     which is why the call is marked `write: true` in the protocol table;
 *   - cross-origin works only when the target answers CORS, exactly like a
 *     request the page itself made;
 *   - the response body is capped by `bodyLimit` and the byte count is always
 *     reported, so a huge page cannot flood the caller's context.
 *
 * @module dsh-browser-pilot/extension/content/fetch
 */

import { clamp } from './dom.js'
import { fail } from './errors.js'

/** Hard ceiling for the returned body, regardless of what the caller asks. */
const MAX_BODY_CHARS = 200_000

/** Default body budget: enough for a JSON API answer, small enough for a model. */
const DEFAULT_BODY_CHARS = 20_000

/** Default request budget, in milliseconds. */
const DEFAULT_TIMEOUT_MS = 15_000

/** Flatten a `Headers` instance into a plain serialisable object. */
function headersToObject(headers) {
  const out = {}
  try {
    headers.forEach((value, key) => {
      out[String(key)] = String(value)
    })
  } catch {
    /* a Headers implementation that refuses forEach is not worth failing over */
  }
  return out
}

/**
 * Send one request and describe its answer.
 *
 * @param params - `{ url, method?, headers?, body?, credentials?, redirect?,
 *   noStore?, timeoutMs?, bodyLimit? }`.
 * @returns a JSON-serialisable summary, or `{ __error }`.
 */
export async function doFetch(params) {
  const p = params || {}
  let target
  try {
    target = new URL(String(p.url || ''), location.href).toString()
  } catch {
    return fail(
      'BAD_REQUEST',
      'page.fetch needs an absolute or same-origin url',
      'Pass "/api/thing" or "https://host/api/thing".',
    )
  }
  if (!/^https?:/i.test(target)) {
    return fail('BAD_REQUEST', `${target} is not an http(s) request`, 'Only http:// and https:// can be fetched.')
  }

  const method = String(p.method || 'GET').toUpperCase()
  const timeoutMs = clamp(p.timeoutMs, 0, 120_000, DEFAULT_TIMEOUT_MS)
  const bodyLimit = clamp(p.bodyLimit, 0, MAX_BODY_CHARS, DEFAULT_BODY_CHARS)
  const headers = p.headers && typeof p.headers === 'object' && !Array.isArray(p.headers) ? p.headers : undefined
  const allowsBody = method !== 'GET' && method !== 'HEAD'
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const startedAt = performance.now()

  try {
    const response = await fetch(target, {
      method,
      headers,
      body: allowsBody && typeof p.body === 'string' ? p.body : undefined,
      credentials: p.credentials === 'omit' ? 'omit' : 'include',
      cache: p.noStore === false ? 'default' : 'no-store',
      redirect: p.redirect === 'manual' ? 'manual' : 'follow',
      signal: controller.signal,
    })
    let text = ''
    try {
      text = await response.text()
    } catch {
      text = ''
    }
    return {
      url: response.url,
      method,
      status: response.status,
      statusText: response.statusText,
      ok: response.ok,
      redirected: response.redirected,
      ms: Math.round(performance.now() - startedAt),
      bytes: text.length,
      contentType: response.headers.get('content-type'),
      headers: headersToObject(response.headers),
      body: text.slice(0, bodyLimit),
      truncated: text.length > bodyLimit,
      via: 'scripting-isolated',
    }
  } catch (e) {
    const aborted = e && e.name === 'AbortError'
    if (aborted) {
      return fail('TIMEOUT', `page.fetch exceeded ${timeoutMs} ms`, 'Raise timeoutMs, or fetch a cheaper URL.')
    }
    return fail(
      'INTERNAL',
      `page.fetch failed: ${String((e && e.message) || e)}`,
      'A cross-origin target needs CORS headers; a same-origin URL always works. Check the URL, then retry.',
    )
  } finally {
    clearTimeout(timer)
  }
}
