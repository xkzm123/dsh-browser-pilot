/**
 * The built settings-page client (`lib/client.js`) must load through the host's
 * module loader and register both surfaces.
 *
 * 2.2.x wrote that file by hand: raw `(0, react_jsx_runtime.jsx)(...)` calls and
 * one compressed CSS string. It is now compiled from `src/client/**`, and a
 * bundler mistake (wrong external, missing JSX runtime, a factory that returns
 * nothing) would only show up in the real GUI. This test runs the shipped file
 * through a stub loader, so the failure shows up in `npm test` instead.
 *
 * It reads `lib/client.js` as it ships — the same bytes a user loads — so it also
 * fails when someone forgets `npm run build`.
 */

import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const clientPath = path.join(here, '..', 'lib', 'client.js')

test.after(() => {
  delete globalThis.document
})

/** Minimal React surface the client uses. */
function reactStub() {
  return {
    useState: (initial) => [initial, () => {}],
    useEffect: () => {},
    useRef: (value) => ({ current: value }),
    useMemo: (fn) => fn(),
  }
}

/** Minimal automatic JSX runtime: enough to build elements, never to render them. */
const jsxRuntime = {
  jsx: (type, props) => ({ type, props }),
  jsxs: (type, props) => ({ type, props }),
  Fragment: Symbol('Fragment'),
}

/** A document stub that accepts the injected <style> tag. */
function documentStub() {
  const head = {
    children: [],
    appendChild(node) {
      this.children.push(node)
    },
  }
  return {
    head,
    /** Enough of a selector engine for the idempotence check in ensureStyles(). */
    querySelector(selector) {
      const match = /data-plugin-css="([^"]+)"/.exec(selector)
      if (!match) return null
      return head.children.find((node) => node.dataset?.pluginCss === match[1]) ?? null
    },
    createElement: (tag) => ({ tag, dataset: {}, style: {}, textContent: '' }),
    body: { appendChild() {}, removeChild() {} },
  }
}

/** Load the shipped bundle through a stub `window.__ModuleLoader__`. */
async function loadClient(tag) {
  const previousWindow = globalThis.window
  let entry = null
  // The client reads `document` lazily (ensureStyles runs on apply), so the stub
  // has to stay installed after this loader returns.
  const document = documentStub()
  globalThis.document = document
  globalThis.window = {
    __ModuleLoader__: {
      load: (loaded) => {
        entry = loaded
      },
    },
  }
  try {
    await import(`${pathToFileURL(clientPath).href}?client=${tag}`)
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
  assert.ok(entry, 'lib/client.js never called window.__ModuleLoader__.load')
  assert.equal(entry.id, 'dsh-browser-pilot', 'loader id')
  const exports = entry.factory((name) => {
    if (name === 'react') return reactStub()
    if (name === 'react/jsx-runtime') return jsxRuntime
    throw new Error(`unexpected require: ${name}`)
  })
  return { exports, document }
}

test('the bundle exposes the entry contract the host patches into a profile', async () => {
  const { exports } = await loadClient('contract')
  assert.equal(exports.NAMESPACE, 'dsh-browser-pilot', 'NAMESPACE')
  assert.equal(exports.SECTION_ID, 'browser-pilot', 'SECTION_ID')
  assert.deepEqual(exports.inject, ['slots', 'locale', 'configForms'], 'inject')
  assert.equal(typeof exports.apply, 'function', 'apply')
})

test('apply registers the section, its icon and the plugin row card', async () => {
  const { exports } = await loadClient('apply')
  const registered = []
  const ctx = {
    locale: { bind: () => (key) => key, register: () => {} },
    configForms: {
      get: () => ({ dispose() {}, mutate: async () => true, state: { value: {} } }),
      whileServed: (_namespaces, callback) => callback(),
    },
    slots: {
      inject: (_slot, callback) => callback(),
      register: (definition, component) => {
        registered.push({ name: definition.name, id: definition.id, component })
        return () => {}
      },
    },
    effect: (fn) => fn(),
  }
  exports.apply(ctx)
  const names = registered.map((entry) => entry.name).sort()
  assert.deepEqual(names, ['plugins.row.config', 'settings.section', 'settings.section.icon'], 'registered slots')
  for (const entry of registered) {
    assert.equal(typeof entry.component, 'function', `${entry.name} has no component`)
  }
})

test('the stylesheet ships inside the bundle and is injected once', async () => {
  const { exports, document } = await loadClient('css')
  const mount = () =>
    exports.apply({
      locale: { bind: () => (key) => key, register: () => {} },
      configForms: {
        get: () => ({ dispose() {}, mutate: async () => true, state: { value: {} } }),
        whileServed: (_, cb) => cb(),
      },
      slots: { inject: (_slot, cb) => cb(), register: () => () => {} },
      effect: (fn) => fn(),
    })
  mount()
  const styles = document.head.children.filter((node) => node.tag === 'style')
  assert.equal(styles.length, 1, 'exactly one <style> tag is injected')
  assert.match(styles[0].textContent, /\.bbx_page\s*\{/, 'the stylesheet is present, not an empty string')
  assert.equal(styles[0].dataset.plugin, 'dsh-browser-pilot', 'tag is identifiable for a hot reload')
  // A second mount must not stack another copy.
  mount()
  assert.equal(document.head.children.filter((node) => node.tag === 'style').length, 1, 'stylesheet injected twice')
})
