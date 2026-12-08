/**
 * dsh-browser-pilot — the web client half (settings page + plugin row card).
 *
 * Written as JSX and compiled by `npm run build` into `lib/client.js`, which is
 * the file the host loads through its module loader (`window.__ModuleLoader__`).
 * The wrapper lives in `scripts/build.mjs`; nothing here depends on it.
 *
 * Both surfaces render the same controls against the same namespace, so the two
 * places can never drift apart.
 *
 * @module dsh-browser-pilot/client
 */

import * as react from 'react'
import { en, NS, zh } from './locales.js'
import { ENGINE_OF, ENGINE_OPTIONS, engineOf, ensureStyles, maxUploadOf, rootsOf, styles, translator, useWriter } from './ui.js'

/**
 * Engine switch, applied through the bridge server.
 *
 * The server owns the live engine (`POST /engine`, persisted next to the
 * token), so a switch is immediate and needs neither a config write nor a
 * plugin remount. `engine` in cordis.patch.yml stays the bootstrap default.
 */
function EngineControl(props) {
  const t = props.t
  const port = Number.isFinite(props.state?.value?.wsPort) ? props.state.value.wsPort : 18765
  const base = `http://127.0.0.1:${port}`
  const configured = engineOf(props.state)
  const [engine, setEngine] = react.useState(configured)
  const [busy, setBusy] = react.useState(false)
  const [error, setError] = react.useState('')

  react.useEffect(() => {
    globalThis
      .fetch(`${base}/pairing`, { cache: 'no-store' })
      .then((response) => response.json())
      .then((data) => {
        if (data && data.ok === true && typeof data.engine === 'string') setEngine(data.engine)
      })
      .catch(() => {
        /* keep the configured value when the server is down */
      })
  }, [])

  const choose = (next) => {
    if (next === engine || busy) return
    setBusy(true)
    setError('')
    globalThis
      .fetch(`${base}/engine`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ engine: next }),
        cache: 'no-store',
      })
      .then((response) => response.json())
      .then((data) => {
        if (!data || data.ok !== true) throw new Error((data && data.error) || 'switch failed')
        setEngine(typeof data.engine === 'string' ? data.engine : next)
      })
      .catch((reason) => setError(`${t('engineFailed')} ${String((reason && reason.message) || reason)}`))
      .then(() => setBusy(false))
  }

  return (
    <div className={styles.root}>
      <div className={styles.label}>{t('engineTitle')}</div>
      <div className={styles.modes} role="toolbar" aria-label={t('engineTitle')}>
        {ENGINE_OPTIONS.map((option) => (
          <button
            key={option}
            type="button"
            className={styles.mode}
            aria-pressed={option === engine}
            data-active={option === engine ? 'true' : undefined}
            disabled={busy}
            onClick={() => choose(option)}
          >
            {t(ENGINE_OF[option])}
          </button>
        ))}
      </div>
      <p className={styles.hint}>{t(`hint.${engine}`)}</p>
      <p className={styles.note}>{t('engineLive')}</p>
      {error !== '' ? <p className={styles.error}>{error}</p> : null}
    </div>
  )
}

/** Upload roots: one absolute directory per line, committed on blur when changed. */
function UploadRootsControl(props) {
  const t = props.t
  const roots = rootsOf(props.state)
  const [draft, setDraft] = react.useState(roots.join('\n'))
  const [error, setError] = react.useState('')
  const { pending, write } = useWriter(props, setError)
  const disabled = props.disabled === true || pending
  const joined = roots.join('\n')

  react.useEffect(() => {
    setDraft(joined)
  }, [joined])

  const commit = () => {
    const next = draft
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '')
    const same = next.length === roots.length && next.every((item, index) => item === roots[index])
    if (same) return
    write('uploadRoots', next)
  }

  return (
    <div className={styles.root}>
      <div className={styles.label}>{t('uploadTitle')}</div>
      <textarea
        aria-label={t('uploadTitle')}
        className={styles.area}
        value={draft}
        disabled={disabled}
        placeholder={t('uploadPlaceholder')}
        spellCheck={false}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
      />
      <p className={styles.hint}>{t('uploadHint')}</p>
      {error !== '' ? <p className={styles.error}>{t(error)}</p> : null}
    </div>
  )
}

/** Ceiling for one uploaded file, in bytes. */
function MaxUploadControl(props) {
  const t = props.t
  const value = maxUploadOf(props.state)
  const [draft, setDraft] = react.useState(String(value))
  const [error, setError] = react.useState('')
  const { pending, write } = useWriter(props, setError)
  const disabled = props.disabled === true || pending

  react.useEffect(() => {
    setDraft(String(value))
  }, [value])

  const commit = () => {
    const next = Number(draft)
    if (!Number.isInteger(next) || next < 1) {
      setError('badNumber')
      return
    }
    if (next !== value) write('maxUploadBytes', next)
  }

  return (
    <div className={styles.root}>
      <div className={styles.label}>{t('maxUploadTitle')}</div>
      <input
        aria-label={t('maxUploadTitle')}
        className={styles.num}
        type="number"
        min={1}
        step={1}
        value={draft}
        disabled={disabled}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
      />
      <p className={styles.hint}>{t('maxUploadHint')}</p>
      {error !== '' ? <p className={styles.error}>{t(error)}</p> : null}
    </div>
  )
}

/**
 * Pairing, read straight from the bridge server.
 *
 * The settings page cannot read the token file, so it asks the server over its
 * loopback HTTP endpoint (`GET /pairing`) instead of writing config. That keeps
 * the line live, needs no remount, and works even when the config form refuses
 * writes. Rotation is `POST /rotate`, which rewrites the token and drops every
 * connected extension.
 */
function PairingCard(props) {
  const t = props.t
  const state = props.state
  const port = Number.isFinite(state?.value?.wsPort) ? state.value.wsPort : 18765
  const base = `http://127.0.0.1:${port}`
  /** @type {[{ phase: string, data?: any, message?: string }, (next: any) => void]} */
  const [remote, setRemote] = react.useState({ phase: 'loading' })
  const [copied, setCopied] = react.useState(false)
  const [error, setError] = react.useState('')

  const load = () => {
    setError('')
    return globalThis
      .fetch(`${base}/pairing`, { cache: 'no-store' })
      .then((response) => response.json())
      .then((data) => {
        if (!data || data.ok !== true || typeof data.pairing !== 'string') throw new Error('unexpected answer')
        setRemote({ phase: 'ok', data })
        return data
      })
      .catch((reason) => {
        const message = String((reason && reason.message) || reason)
        setRemote({ phase: 'error', message })
        return null
      })
  }

  react.useEffect(() => {
    void load()
  }, [])

  const done = () => {
    setCopied(true)
    globalThis.setTimeout(() => setCopied(false), 2000)
  }

  const copy = (value) => {
    const fallback = () => {
      try {
        const area = document.createElement('textarea')
        area.value = value
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        const ok = document.execCommand('copy')
        document.body.removeChild(area)
        if (ok) done()
        else setError(t('copyFailed'))
      } catch {
        setError(t('copyFailed'))
      }
    }
    try {
      const clipboard = globalThis.navigator && globalThis.navigator.clipboard
      if (clipboard && typeof clipboard.writeText === 'function') {
        Promise.resolve(clipboard.writeText(value)).then(done).catch(fallback)
      } else {
        fallback()
      }
    } catch {
      fallback()
    }
  }

  const grab = () => {
    load().then((data) => {
      if (data && typeof data.pairing === 'string') copy(data.pairing)
    })
  }

  const rotate = () => {
    setError('')
    globalThis
      .fetch(`${base}/rotate`, { method: 'POST', cache: 'no-store' })
      .then((response) => response.json())
      .then((data) => {
        if (!data || data.ok !== true) throw new Error((data && data.error) || 'rotation failed')
        setRemote({ phase: 'ok', data })
        copy(data.pairing)
      })
      .catch((reason) => {
        setError(`${t('pairError')} ${String((reason && reason.message) || reason)}`)
      })
  }

  const data = remote.phase === 'ok' ? remote.data : null
  const pairing = data && typeof data.pairing === 'string' ? data.pairing : ''
  const clients = data && Array.isArray(data.clients) ? data.clients : []
  const who = clients.map((client) => `${client.browser}/${client.version}`).join(', ')
  const statusText =
    remote.phase === 'loading'
      ? t('pairLoading')
      : remote.phase === 'error'
        ? t('pairStatusError').replace('{port}', String(port)).replace('{error}', remote.message)
        : data && data.connected
          ? t('pairStatusConnected').replace('{n}', String(clients.length)).replace('{who}', who)
          : t('pairStatusWaiting').replace('{port}', String(port))

  const actions = [
    <button key="grab" type="button" className={styles.primary} onClick={grab}>
      {t('pairGenerate')}
    </button>,
  ]
  if (pairing !== '') {
    actions.push(
      <button key="copy" type="button" className={styles.mode} onClick={() => copy(pairing)}>
        {copied ? t('pairCopied') : t('pairCopy')}
      </button>,
      <button key="rotate" type="button" className={styles.mode} onClick={rotate}>
        {t('pairRotate')}
      </button>,
    )
  }

  return (
    <div className={styles.card}>
      <div className={styles.label}>{t('pairTitle')}</div>
      <p className={styles.hint}>{t('pairLead')}</p>
      <p className={styles.note}>{statusText}</p>
      {pairing !== '' ? <div className={styles.code}>{pairing}</div> : <p className={styles.hint}>{t('pairAuto')}</p>}
      <div className={styles.modes}>{actions}</div>
      <p className={styles.note}>{t('pairHint')}</p>
      {error !== '' ? <p className={styles.error}>{error}</p> : null}
    </div>
  )
}

/**
 * The plugin row's configuration card (Settings -> Plugins -> configure).
 *
 * The owner hands over `form` = { state, mutate }. There is no save button on
 * purpose: one commit is one write.
 */
function RowCard(props) {
  const t = translator(props)
  const form = props.form
  const state = form?.state

  if (props.view === 'summary') {
    return t('summary')
      .replace('{engine}', t(ENGINE_OF[engineOf(state)]))
      .replace('{roots}', String(rootsOf(state).length))
  }
  if (!form) {
    return <p className={styles.note}>{t('unavailable')}</p>
  }

  const shared = { t, state, mutate: form.mutate, disabled: state?.writable === false }
  return (
    <div className={styles.root}>
      <EngineControl {...shared} />
      <hr className={styles.sep} />
      <UploadRootsControl {...shared} />
      <MaxUploadControl {...shared} />
    </div>
  )
}

/**
 * The standalone settings page (Settings -> Browser bridge).
 *
 * The shell passes only `close`; the form arrives through this entry's inject
 * face as the `browserBridgeForm` store, which the slot turns into the
 * `useBrowserBridgeForm` hook.
 */
function Section(props) {
  const t = translator(props)
  const state = props.useBrowserBridgeForm((snapshot) => snapshot)
  const shared = {
    t,
    state,
    mutate: props.browserBridgeMutate,
    disabled: state?.writable === false,
  }
  return (
    <div className={styles.page}>
      <h2 className={styles.h2}>{t('pageTitle')}</h2>
      <p className={styles.lead}>{t('pageLead')}</p>
      <EngineControl {...shared} />
      <PairingCard {...shared} />
      <UploadRootsControl {...shared} />
      <MaxUploadControl {...shared} />
      <p className={styles.note}>{t('liveNote')}</p>
    </div>
  )
}

/** Navigation glyph: a browser window with its tab strip. */
function BrowserIcon(props) {
  const size = props && props.size ? props.size : 16
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x={1.6} y={2.6} width={12.8} height={10.8} rx={2} stroke="currentColor" strokeWidth={1.2} />
      <path d="M1.6 5.7h12.8" stroke="currentColor" strokeWidth={1.2} />
      <circle cx={3.7} cy={4.15} r={0.55} fill="currentColor" />
      <circle cx={5.5} cy={4.15} r={0.55} fill="currentColor" />
    </svg>
  )
}

/** Settings namespace = the loader entry id this package's patch inserts. */
export const NAMESPACE = 'dsh-browser-pilot'

/** Section id in the settings navigation. */
export const SECTION_ID = 'browser-pilot'

/** Required services (cordis fiber inject). */
export const inject = ['slots', 'locale', 'configForms']

/**
 * Mount both configuration surfaces.
 *
 * 1. `settings.section` + `settings.section.icon`: a page of its own.
 * 2. `plugins.row.config`: the same controls on the plugin row.
 *
 * Both write the same namespace field, so the two surfaces can never drift.
 * Neither is registered until the Host serves the namespace.
 *
 * @param ctx - the loader context.
 */
export function apply(ctx) {
  ensureStyles()
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-browser-pilot: dictionaries')

  const form = ctx.configForms.get(NAMESPACE)
  ctx.effect(
    () => () => {
      try {
        form.dispose()
      } catch {
        /* already gone */
      }
    },
    'dsh-browser-pilot: configuration form',
  )

  ctx.effect(
    () =>
      ctx.configForms.whileServed([NAMESPACE], () => {
        const face = () => ({
          t,
          browserBridgeMutate: (ops, revision) => form.mutate(ops, revision),
          hooks: { browserBridgeForm: form },
        })
        const offSection = ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            {
              name: 'settings.section',
              id: SECTION_ID,
              order: 25,
              label: () => t('nav'),
              locale: NS,
              inject: face,
            },
            Section,
          ),
        )
        const offIcon = ctx.slots.inject('settings.section.icon', () =>
          ctx.slots.register(
            {
              name: 'settings.section.icon',
              id: SECTION_ID,
            },
            BrowserIcon,
          ),
        )
        const offRow = ctx.slots.inject('plugins.row.config', () =>
          ctx.slots.register(
            {
              name: 'plugins.row.config',
              key: 'dsh-browser-pilot#dsh-browser-pilot',
              locale: NS,
            },
            RowCard,
          ),
        )
        return () => {
          offRow()
          offIcon()
          offSection()
        }
      }),
    'dsh-browser-pilot: settings surfaces',
  )
}

export { NS }
