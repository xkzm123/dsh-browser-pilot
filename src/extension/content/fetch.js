/**
 * `page.fetch` — one HTTP request issued from the page's own context.
 *
 * The function below is deliberately **self-contained**: no imports, no module
 * constants, no helper functions. That is what lets the worker hand the very
 * same function to `chrome.scripting.executeScript({ world: 'MAIN' })` — Chrome
 * serialises it with `Function.prototype.toString()` and runs it inside the
 * page's realm. Writing it as a normal module function with shared helpers
 * would throw `ReferenceError` in the page, and writing two implementations
 * would let the two worlds drift apart. There is one body, so `world:
 * 'isolated'` and `world: 'main'` return byte-identical shapes.
 *
 * Differences that remain are environmental, not structural:
 *   - the ISOLATED world's `fetch` is not subject to the page's `connect-src`,
 *     and the page cannot wrap it;
 *   - the MAIN world's `fetch` is the page's own function, so page interceptors
 *     and `capture-main.js` see the request.
 *
 * Errors travel as `{ __error: { code, message, hint } }` — the same envelope
 * `content/errors.js#fail` builds — because the catalogue itself is a module
 * import the page realm cannot see. The caller fills `retryable` from
 * `lib/protocol.js`, which stays the single source of truth for it.
 *
 * @module dsh-browser-pilot/extension/content/fetch
 */

/**
 * Fetch one URL from whichever realm this function runs in.
 *
 * @param input - `page.fetch` parameters (already validated server-side).
 * @returns `{ url, finalUrl, method, status, …, body, bytes, via }` or
 *          `{ __error: { code, message, hint } }`. Never throws.
 */
export async function pageFetch(input) {
  const DEFAULT_BODY_LIMIT = 20_000
  const MAX_BODY_LIMIT = 200_000
  const DEFAULT_TIMEOUT_MS = 15_000
  const MAX_TIMEOUT_MS = 120_000

  // A cross-origin response without CORS headers is unreadable from a page
  // realm, and this plugin does not bypass CORS. Say so instead of letting
  // "Failed to fetch" reach the model as an unexplained network error.
  const CORS_HINT =
    'the target did not send CORS headers, so a page realm cannot read a cross-origin response (this plugin does no CORS bypass); ' +
    'call a same-origin endpoint, or confirm the target answers with Access-Control-Allow-Origin'

  const fail = (code, message, hint) => ({ __error: { code, message: String(message || code), hint: String(hint || '') } })
  const bounded = (value, fallback, min, max) => (Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback)

  const p = input && typeof input === 'object' ? input : {}
  const via = p.world === 'main' ? 'scripting-main' : 'content-script'

  const rawUrl = typeof p.url === 'string' ? p.url.trim() : ''
  if (rawUrl === '') return fail('BAD_REQUEST', 'page.fetch needs url', 'Pass an absolute URL, or a path relative to this page.')
  let target
  try {
    target = new URL(rawUrl, location.href)
  } catch {
    return fail('BAD_REQUEST', `unparseable url: ${rawUrl.slice(0, 200)}`, 'Pass an absolute http(s) URL.')
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    return fail('BAD_REQUEST', `${target.protocol} URLs are not fetchable`, 'Only http: and https: targets are fetched.')
  }

  const pageOrigin = location.origin
  const crossOrigin = target.origin !== pageOrigin
  if (p.sameOriginOnly === true && crossOrigin) {
    return fail(
      'BAD_REQUEST',
      `sameOriginOnly refused ${target.href}`,
      `its origin ${target.origin} is not this page (${pageOrigin}); the request was not sent`,
    )
  }

  const method = typeof p.method === 'string' && p.method !== '' ? p.method.toUpperCase() : 'GET'
  /** @type {Record<string, string>} */
  const headers = {}
  if (p.headers && typeof p.headers === 'object' && !Array.isArray(p.headers)) {
    for (const name of Object.keys(p.headers)) {
      const value = p.headers[name]
      if (value === undefined || value === null) continue
      headers[name] = String(value)
    }
  }
  const credentials = p.credentials === 'omit' ? 'omit' : 'include'
  const noStore = p.noStore !== false
  const redirect = p.redirect === 'manual' ? 'manual' : 'follow'
  const bodyLimit = bounded(p.bodyLimit, DEFAULT_BODY_LIMIT, 0, MAX_BODY_LIMIT)
  const timeoutMs = bounded(p.timeoutMs, DEFAULT_TIMEOUT_MS, 0, MAX_TIMEOUT_MS)
  const sendsBody = method !== 'GET' && method !== 'HEAD' && p.body !== undefined && p.body !== null

  const controller = typeof AbortController === 'function' ? new AbortController() : null
  let timer = null
  let timedOut = false
  if (controller && timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)
  }

  const startedAt = Date.now()
  let response
  try {
    response = await globalThis.fetch(target.href, {
      method,
      headers,
      body: sendsBody ? String(p.body) : undefined,
      credentials,
      cache: noStore ? 'no-store' : 'default',
      redirect,
      signal: controller ? controller.signal : undefined,
    })
  } catch (e) {
    if (timer) clearTimeout(timer)
    const message = String((e && e.message) || e || 'fetch failed')
    if (timedOut) return fail('TIMEOUT', `page.fetch timed out after ${timeoutMs} ms`, 'Raise timeoutMs, or fetch a faster endpoint.')
    return fail(
      'INTERNAL',
      `${method} ${target.href} failed: ${message}`,
      crossOrigin ? CORS_HINT : 'the request never produced a response; check the URL, the method, and any connect-src CSP on the page',
    )
  }

  let text = ''
  let readError = ''
  try {
    text = await response.text()
  } catch (e) {
    readError = String((e && e.message) || e || 'body could not be read')
  }
  if (timer) clearTimeout(timer)

  const outHeaders = {}
  try {
    response.headers.forEach((value, name) => {
      outHeaders[String(name).toLowerCase()] = String(value)
    })
  } catch {
    /* an opaque response has no readable headers; the body is empty too */
  }

  const chars = text.length
  const body = chars > bodyLimit ? text.slice(0, bodyLimit) : text
  // `text.length` counts UTF-16 code units, so "你好" read as 2 while eight bytes
  // crossed the wire. byteLength is the number a caller can trust.
  const bytes = typeof TextEncoder === 'function' ? new TextEncoder().encode(body).byteLength : body.length

  const result = {
    url: target.href,
    finalUrl: String(response.url || target.href),
    method,
    status: Number(response.status) || 0,
    statusText: String(response.statusText || ''),
    ok: response.ok === true,
    redirected: response.redirected === true,
    type: String(response.type || ''),
    headers: outHeaders,
    body,
    chars,
    bytes,
    truncated: chars > bodyLimit,
    bodyLimit,
    elapsedMs: Date.now() - startedAt,
    credentials,
    noStore,
    redirect,
    crossOrigin,
    via,
  }
  if (readError !== '') result.note = `response body could not be read: ${readError}`
  return result
}

export default { pageFetch }
