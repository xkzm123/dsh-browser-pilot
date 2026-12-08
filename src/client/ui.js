/**
 * Shared UI plumbing: the stylesheet injection and the small helpers both
 * surfaces use.
 *
 * The stylesheet is imported as text (the build sets `loader: { '.css': 'text' }`),
 * so `lib/client.js` stays one file the host can load without a CSS fetch.
 *
 * @module dsh-browser-pilot/client/ui
 */

import * as react from 'react'
import { zh } from './locales.js'
import css from './settings.css'

/** One `<style>` tag per loader, tagged so a hot reload replaces instead of stacking. */
const STYLE_TAG = 'dsh-browser-pilot/Settings.css'

/** Class names, kept in one map so a rename cannot half-apply. */
export const styles = {
  page: 'bbx_page',
  h2: 'bbx_h2',
  lead: 'bbx_lead',
  root: 'bbx_root',
  label: 'bbx_label',
  modes: 'bbx_modes',
  mode: 'bbx_mode',
  hint: 'bbx_hint',
  note: 'bbx_note',
  error: 'bbx_error',
  area: 'bbx_area',
  num: 'bbx_num',
  card: 'bbx_card',
  code: 'bbx_code',
  sep: 'bbx_sep',
  primary: 'bbx_primary',
}

/** Engines the settings page can pick, in display order. */
export const ENGINE_OPTIONS = ['extension', 'uia', 'auto']

/** Engine → dictionary key. */
export const ENGINE_OF = { extension: 'opt.extension', uia: 'opt.uia', auto: 'opt.auto' }

/** Inject the stylesheet once, if a document exists (the row card may render headless in tests). */
export function ensureStyles() {
  if (typeof document === 'undefined') return
  if (document.querySelector(`style[data-plugin-css="${STYLE_TAG}"]`) !== null) return
  const tag = document.createElement('style')
  tag.dataset.plugin = 'dsh-browser-pilot'
  tag.dataset.pluginCss = STYLE_TAG
  tag.textContent = css
  document.head.appendChild(tag)
}

/**
 * Resolve a translation function for either surface.
 *
 * The section gets `t` through its inject face, the row card through the slot's
 * locale option; a deployment that injects neither still renders readable
 * Chinese instead of raw keys.
 *
 * @param props - the surface props.
 * @returns key → text.
 */
export function translator(props) {
  const bound = typeof props.t === 'function' ? props.t : null
  return (key) => {
    const value = bound ? bound(key) : undefined
    return typeof value === 'string' && value !== '' ? value : (zh[key] ?? key)
  }
}

/** Read the saved engine out of a settings namespace snapshot. */
export function engineOf(state) {
  const value = state?.value?.engine
  return ENGINE_OPTIONS.includes(value) ? value : 'auto'
}

/** Read the upload roots out of a snapshot, always as an array. */
export function rootsOf(state) {
  const value = state?.value?.uploadRoots
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : []
}

/** Read the upload ceiling, falling back to the schema default. */
export function maxUploadOf(state) {
  const value = state?.value?.maxUploadBytes
  return Number.isFinite(value) && value > 0 ? value : 26214400
}

/**
 * One write per action.
 *
 * `mutate` sends a single path op with the revision the snapshot was read at, so
 * a concurrent edit is rejected by the host instead of being silently
 * overwritten.
 *
 * @param props - surface props, with `mutate`, `state` and `disabled`.
 * @param onError - receives an empty string when a write starts and a message when it fails.
 * @returns `{ pending, write }`.
 */
export function useWriter(props, onError) {
  const [pending, setPending] = react.useState(false)
  const write = (path, value) => {
    if (!props.mutate || props.disabled) return
    setPending(true)
    onError('')
    const t = typeof props.t === 'function' ? props.t : (key) => key
    Promise.resolve(props.mutate([{ op: 'set', path: [path], value }], props.state?.revision))
      .then((accepted) => {
        if (accepted === false) onError(t('saveFailed'))
      })
      .catch((reason) => {
        // Keep the host's own words: "saveFailed" alone hides the code
        // (settings/conflict vs settings/rejected) that says what to fix.
        const code = reason && reason.code ? String(reason.code) : ''
        const message = reason && reason.message ? String(reason.message) : String(reason || '')
        console.warn('dsh-browser-pilot: settings write rejected', path, code, message)
        onError(t('saveFailed') + (code || message ? ` [${[code, message].filter(Boolean).join(': ')}]` : ''))
      })
      .then(() => setPending(false))
  }
  return { pending, write }
}
