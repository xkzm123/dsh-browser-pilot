/**
 * Poll for a selector, text, URL or readyState inside the page.
 *
 * The worker drives page.wait through this when the tab is responsive; the DOM
 * check has to happen in the page because only the page sees the mutation.
 *
 * @module dsh-browser-pilot/extension/content/wait
 */

import { DEFAULT_WAIT_MS, POLL_MS } from './constants.js'
import { bodyText, clamp, deepQueryAll, selectorIsValid, sleep } from './dom.js'
import { fail } from './errors.js'
// ---------------------------------------------------------------------- wait

export function urlMatches(pattern) {
  const text = String(pattern || '')
  if (!text) return true
  const regex = /^\/(.*)\/([a-z]*)$/.exec(text)
  if (regex) {
    try {
      return new RegExp(regex[1], regex[2] || '').test(location.href)
    } catch {
      return location.href.includes(text)
    }
  }
  return location.href.includes(text)
}

export async function waitFor(params) {
  const p = params || {}
  const timeoutMs = clamp(p.timeoutMs, 0, 120_000, DEFAULT_WAIT_MS)
  const wantGone = p.gone === true
  const hasSelector = typeof p.selector === 'string' && p.selector !== ''
  const hasText = typeof p.text === 'string' && p.text !== ''
  const hasUrl = typeof p.urlMatch === 'string' && p.urlMatch !== ''
  const wantState = typeof p.readyState === 'string' && p.readyState !== ''

  if (!hasSelector && !hasText && !hasUrl && !wantState) {
    return fail(
      'BAD_REQUEST',
      'page.wait needs one of selector, text, urlMatch, readyState',
      'Pass a condition; otherwise it would return immediately.',
    )
  }

  if (hasSelector) {
    const invalid = selectorIsValid(p.selector)
    if (invalid) return fail('BAD_REQUEST', `invalid selector: ${invalid}`, 'Pass a valid CSS selector.')
  }

  const started = Date.now()
  for (;;) {
    let hit = true
    if (hasSelector) {
      const present = deepQueryAll(p.selector).length > 0
      hit = hit && (wantGone ? !present : present)
    }
    if (hasText) {
      const present = bodyText().includes(p.text)
      hit = hit && (wantGone ? !present : present)
    }
    if (hasUrl) hit = hit && urlMatches(p.urlMatch)
    if (wantState) hit = hit && document.readyState === p.readyState

    if (hit) {
      return {
        matched: true,
        waitedMs: Date.now() - started,
        url: location.href,
        title: document.title,
        readyState: document.readyState,
      }
    }
    if (Date.now() - started >= timeoutMs) {
      return fail(
        'TIMEOUT',
        `page.wait timed out after ${timeoutMs} ms`,
        wantGone
          ? 'The element is still present; raise timeoutMs or check the selector.'
          : 'Raise timeoutMs, or take page.snapshot to see what the page actually rendered.',
      )
    }
    await sleep(POLL_MS)
  }
}
