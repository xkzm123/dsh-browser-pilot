/**
 * The extension's service worker must survive boot even when `chrome.debugger`
 * is absent, and `debugger` must ship as a required permission.
 *
 * Regression (2.0.x): `chrome.debugger` was declared under `optional_permissions`,
 * so until the user granted it the whole namespace was undefined. Registering
 * `chrome.debugger.onEvent.addListener` at boot therefore threw inside
 * `registerListeners()`, and every listener registered after it — including
 * `runtime.onMessage` — was silently skipped. The popup then got no reply to
 * `{type:'status'}`, so a pairing string could never be saved, and the bridge
 * reported `connected: false` forever.
 *
 * Chromium records the listeners an extension actually registered in its
 * preferences (`serviceworkerevents`); a profile with only `alarms.onAlarm` and
 * `permissions.on*` is the fingerprint of this bug. This test asserts the boot
 * path instead of inspecting a profile.
 *
 * Second regression (2.1.0): on Chromium a `debugger` entry in
 * `optional_permissions` can never be granted — `chrome.permissions.request`
 * rejects it with "Only permissions specified in the manifest may be requested",
 * so the popup's grant button could only fail. 2.2.0 declares it as required.
 */

import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const workerPath = path.join(here, '..', 'extension', 'background.js')

/** One fake `chrome.events.Event`. */
function event() {
  const listeners = []
  return {
    listeners,
    addListener: (fn) => { listeners.push(fn) },
    removeListener: (fn) => {
      const at = listeners.indexOf(fn)
      if (at >= 0) listeners.splice(at, 1)
    },
    hasListener: (fn) => listeners.includes(fn),
  }
}

/** A `chrome` namespace shaped like Chromium's, with or without `debugger`. */
function fakeChrome({ withDebugger }) {
  const events = {
    alarm: event(),
    installed: event(),
    startup: event(),
    message: event(),
    tabRemoved: event(),
    permissionsAdded: event(),
    permissionsRemoved: event(),
  }
  const debuggerEvents = { onEvent: event(), onDetach: event() }
  const local = { get: async () => ({}), set: async () => {}, remove: async () => {} }
  const session = { get: async () => ({}), set: async () => {} }
  const api = {
    runtime: {
      onInstalled: events.installed,
      onStartup: events.startup,
      onMessage: events.message,
      lastError: undefined,
      getURL: (file) => `chrome-extension://test/${file}`,
    },
    alarms: { onAlarm: events.alarm, get: async () => undefined, create: async () => {} },
    permissions: {
      onAdded: events.permissionsAdded,
      onRemoved: events.permissionsRemoved,
      // Chromium answers the live grant state, not the state at boot: the late
      // grant test flips `api.debugger` on and expects `contains` to follow.
      contains: async () => Boolean(api.debugger),
      request: async () => withDebugger,
    },
    tabs: {
      onRemoved: events.tabRemoved,
      query: async () => [],
      get: async () => ({ id: 1, url: 'https://example.test/' }),
      sendMessage: async () => ({}),
    },
    storage: { local, session },
    scripting: { executeScript: async () => [], insertCSS: async () => {} },
  }
  if (withDebugger) {
    api.debugger = {
      onEvent: debuggerEvents.onEvent,
      onDetach: debuggerEvents.onDetach,
      getTargets: async () => [],
      attach: async () => {},
      detach: async () => {},
      sendCommand: (_target, _method, _params, callback) => callback?.(undefined),
    }
  }
  return { api, events, debuggerEvents }
}

/** Import a fresh instance of the worker against a fixed `chrome` namespace. */
async function boot(chromeNamespace, tag) {
  const previous = globalThis.chrome
  globalThis.chrome = chromeNamespace
  try {
    await import(`${pathToFileURL(workerPath).href}?boot=${tag}`)
    // The worker starts `connect('boot')` in a microtask; let it settle so a
    // rejection inside boot cannot leak into another test.
    await new Promise((resolve) => setTimeout(resolve, 20))
  } finally {
    if (previous === undefined) delete globalThis.chrome
    else globalThis.chrome = previous
  }
}

test('boot survives a missing optional debugger permission and still answers the popup', async () => {
  const { api, events, debuggerEvents } = fakeChrome({ withDebugger: false })
  await boot(api, 'without-debugger')

  assert.equal(events.message.listeners.length, 1, 'runtime.onMessage must be registered')
  assert.equal(events.installed.listeners.length, 1, 'runtime.onInstalled must be registered')
  assert.equal(events.startup.listeners.length, 1, 'runtime.onStartup must be registered')
  assert.equal(events.tabRemoved.listeners.length, 1, 'tabs.onRemoved must be registered')
  assert.equal(debuggerEvents.onEvent.listeners.length, 0, 'no debugger listener without the permission')
  assert.equal(debuggerEvents.onDetach.listeners.length, 0)
})

test('boot binds the debugger listeners once the permission is present', async () => {
  const { api, events, debuggerEvents } = fakeChrome({ withDebugger: true })
  await boot(api, 'with-debugger')

  assert.equal(events.message.listeners.length, 1)
  assert.equal(debuggerEvents.onEvent.listeners.length, 1, 'onEvent must be bound after a grant')
  assert.equal(debuggerEvents.onDetach.listeners.length, 1, 'onDetach must be bound after a grant')
})

test('granting the permission later binds them without reloading the worker', async () => {
  const { api, events, debuggerEvents } = fakeChrome({ withDebugger: false })
  await boot(api, 'late-grant')
  assert.equal(debuggerEvents.onDetach.listeners.length, 0)

  // What Chromium does when the optional permission is granted: the namespace
  // appears and permissions.onAdded fires. The worker reads `chrome` lazily, so
  // the namespace has to be installed again for the callback to see it.
  globalThis.chrome = api
  api.debugger = {
    onEvent: debuggerEvents.onEvent,
    onDetach: debuggerEvents.onDetach,
    getTargets: async () => [],
    attach: async () => {},
    detach: async () => {},
    sendCommand: (_target, _method, _params, callback) => callback?.(undefined),
  }
  try {
    for (const listener of events.permissionsAdded.listeners) listener({ permissions: ['debugger'] })
    await new Promise((resolve) => setTimeout(resolve, 20))
  } finally {
    delete globalThis.chrome
  }

  assert.equal(debuggerEvents.onEvent.listeners.length, 1)
  assert.equal(debuggerEvents.onDetach.listeners.length, 1)
})

test('debugger is a required permission, not an unreachable optional one', async () => {
  const { readFile } = await import('node:fs/promises')
  const manifest = JSON.parse(await readFile(path.join(here, '..', 'extension', 'manifest.json'), 'utf8'))
  assert.ok(
    Array.isArray(manifest.permissions) && manifest.permissions.includes('debugger'),
    'manifest.permissions must include debugger',
  )
  const optional = Array.isArray(manifest.optional_permissions) ? manifest.optional_permissions : []
  assert.equal(
    optional.includes('debugger'),
    false,
    'debugger must not be optional: Chromium rejects the runtime request with "Only permissions specified in the manifest may be requested"',
  )
})
