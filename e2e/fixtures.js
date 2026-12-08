/**
 * Real-browser fixtures: one Chromium profile with the unpacked extension, one
 * in-process bridge server, one fixture web page.
 *
 * Why this file exists: `tests/` runs 155 tests against a fake `chrome.*`. They
 * are fast and they catch protocol regressions, but they cannot catch "does the
 * extension actually load", "does the handshake actually complete over a real
 * WebSocket" or "does a real DOM click still increment the counter". This
 * fixture gives the acceptance spec a real browser, a real socket and a real
 * page — and tears all three down even when an assertion fails.
 *
 * The wiring is exactly the production wiring: the extension boots against a
 * loopback WebSocket server created by `lib/ws-server.js`, and the test calls
 * `server.call(...)`, which is the same path `lib/router.js` → `lib/tools.js`
 * use (frames over the socket; no poking at extension internals from the test
 * process).
 *
 * @module e2e/fixtures
 */

import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { test as base, expect } from 'playwright/test'
import { createWsServer } from '../lib/ws-server.js'

export { expect }

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
/** Absolute: `--load-extension` refuses relative paths. */
const EXTENSION_DIR = path.join(ROOT, 'extension')
/** How long a channel gets to produce an MV3 service worker. */
const WORKER_TIMEOUT_MS = 30_000
/** How long the extension gets to complete the token handshake. */
const PAIR_TIMEOUT_MS = 45_000

const sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

// ---------------------------------------------------------------------------
// The fixture page
// ---------------------------------------------------------------------------

/**
 * One page that exercises every DOM path the acceptance chains need:
 * a heading, a button with a click counter, a React-style controlled input
 * (tracked `value` accessor + `input` listener that re-renders), and an open
 * shadow root.
 *
 * The controlled input is the interesting one. `value` is redefined on the
 * element instance the way React's `_valueTracker` does it: assigning
 * `input.value = x` runs the tracking setter and bumps `rawSets`, while the
 * native prototype setter (what a correct tool must use) bypasses it. So
 * "page.type used the native setter" is a fact the page can report, not an
 * assumption the test makes.
 */
const FIXTURE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>DSH E2E Fixture</title>
<style>
  body { font: 14px/1.4 system-ui, sans-serif; margin: 24px; }
  section { margin: 12px 0; }
  #count, #echo, #input-events, #input-type { font-weight: 600; }
  #shadow-host { margin-top: 16px; }
</style>
</head>
<body data-raw-sets="0">
  <h1 id="heading">DSH E2E Fixture</h1>
  <p id="intro">Served by e2e/fixtures.js on 127.0.0.1 so the suite depends on no network.</p>

  <section id="counter-section">
    <button id="increment" type="button">Increment</button>
    <span id="count">0</span>
  </section>

  <section id="input-section">
    <label for="controlled-input">Controlled input</label>
    <input id="controlled-input" name="controlled" type="text" autocomplete="off" aria-label="Controlled input">
    <output id="echo" for="controlled-input"></output>
    <span id="input-events">0</span>
    <span id="input-type"></span>
  </section>

  <div id="shadow-host"></div>

  <script>
    (function () {
      var input = document.getElementById('controlled-input');
      var echo = document.getElementById('echo');
      var eventCount = document.getElementById('input-events');
      var eventType = document.getElementById('input-type');
      var body = document.body;
      var state = { value: '', inputEvents: 0, lastInputType: null, rawSets: 0 };
      window.__e2e = state;

      // React's tracked-value trick: an own accessor on the node. A direct
      // assignment lands here; HTMLInputElement.prototype's setter does not.
      var nativeDescriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
      Object.defineProperty(input, 'value', {
        configurable: true,
        get: function () { return nativeDescriptor.get.call(this); },
        set: function (next) {
          state.rawSets += 1;
          body.setAttribute('data-raw-sets', String(state.rawSets));
          nativeDescriptor.set.call(this, next);
        }
      });

      input.addEventListener('input', function (event) {
        state.inputEvents += 1;
        state.lastInputType = event.inputType || null;
        state.value = input.value;
        echo.textContent = input.value;
        eventCount.textContent = String(state.inputEvents);
        eventType.textContent = state.lastInputType === null ? '' : state.lastInputType;
        // A controlled component re-renders from state; if the tool wrote
        // through the tracker this would count again, which is why the check
        // above is meaningful.
        if (input.value !== state.value) input.value = state.value;
      });

      var count = 0;
      var countEl = document.getElementById('count');
      document.getElementById('increment').addEventListener('click', function () {
        count += 1;
        countEl.textContent = String(count);
      });

      var root = document.getElementById('shadow-host').attachShadow({ mode: 'open' });
      root.innerHTML = '<button id="shadow-button" type="button">Shadow action</button>' +
        '<span id="shadow-status">idle</span>';
      root.getElementById('shadow-button').addEventListener('click', function () {
        root.getElementById('shadow-status').textContent = 'clicked';
      });
    })();
  </script>
</body>
</html>
`

/**
 * Serve the fixture page on an ephemeral loopback port.
 *
 * @returns `{ origin, close }` — `origin` has no trailing slash.
 */
function startFixtureSite() {
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname
    if (pathname === '/favicon.ico') {
      res.writeHead(204, { connection: 'close' })
      res.end()
      return
    }
    if (pathname !== '/') {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' })
      res.end('not found')
      return
    }
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'close',
    })
    res.end(FIXTURE_HTML)
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = /** @type {{ port: number }} */ (server.address())
      resolve({
        origin: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise((done) => {
            server.closeAllConnections?.()
            server.close(() => done())
          }),
      })
    })
  })
}

// ---------------------------------------------------------------------------
// Browser + server
// ---------------------------------------------------------------------------

/** Channels to try, in order. An explicit E2E_CHANNEL disables the fallback. */
function channelCandidates() {
  const requested = process.env.E2E_CHANNEL
  if (requested) return [requested]
  return ['msedge', 'chrome']
}

function launchArgs() {
  return [
    `--disable-extensions-except=${EXTENSION_DIR}`,
    `--load-extension=${EXTENSION_DIR}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-component-update',
    // Chrome 137+ and Edge 137+ gate the command-line extension switches behind
    // this kill switch on branded builds. Without it `--load-extension` is
    // silently ignored and no service worker ever appears.
    '--disable-features=DisableLoadExtensionCommandLineSwitch',
  ]
}

/** Wait for the MV3 service worker, or return null. */
async function waitForServiceWorker(context, timeoutMs = WORKER_TIMEOUT_MS) {
  const existing = context.serviceWorkers()[0]
  if (existing) return existing
  try {
    return await context.waitForEvent('serviceworker', { timeout: timeoutMs })
  } catch {
    return null
  }
}

/**
 * Launch the profile for one channel.
 *
 * @returns `{ context, channel, worker, extensionId }` or throws.
 */
async function launchExtensionProfile(userDataDir) {
  const tried = []
  for (const channel of channelCandidates()) {
    let context = null
    try {
      context = await chromium.launchPersistentContext(userDataDir, {
        channel,
        headless: process.env.E2E_HEADLESS === '1',
        args: launchArgs(),
        viewport: { width: 1280, height: 720 },
        timeout: 60_000,
      })
      const worker = await waitForServiceWorker(context)
      if (!worker) {
        tried.push(`${channel}: browser started but no MV3 service worker appeared (--load-extension ignored?)`)
        await context.close().catch(() => {})
        continue
      }
      const extensionId = new URL(worker.url()).host
      return { context, channel, worker, extensionId, tried }
    } catch (error) {
      tried.push(`${channel}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`)
      if (context) await context.close().catch(() => {})
      // A failed launch leaves a half-initialised profile behind; the next
      // channel needs a clean directory. Windows can still hold a file lock for
      // a moment after close(), so a failure here must not hide the launch error.
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true })
        fs.mkdirSync(userDataDir, { recursive: true })
      } catch {
        /* a partially cleaned profile is still startable */
      }
    }
  }
  throw new Error(
    `could not start a Chromium profile with the unpacked extension loaded.\n  tried: ${tried.join(' -> ')}\n` +
      '  msedge (default) is the channel that accepts --load-extension on Edge 137+.\n' +
      '  Branded Google Chrome 137+ ignores --load-extension entirely; use E2E_CHANNEL=msedge\n' +
      '  or install Chrome for Testing (`npx playwright install chromium`) and set E2E_CHANNEL=chromium.',
  )
}

/**
 * Store the pairing string inside the extension and reboot its service worker so
 * the boot path in `extension/background.js` (`connect("boot")`) runs again and
 * opens the socket.
 *
 * The worker is reloaded rather than driven, because the extension only reads
 * `chrome.storage.local.pair` at boot and on explicit popup actions.
 *
 * @returns the pairing string that was stored.
 */
async function pairExtension(worker, pairing) {
  await worker.evaluate(async (value) => {
    await chrome.storage.local.set({ pair: value })
  }, pairing)
  // The worker is torn down by the reload; the evaluate call may or may not
  // resolve before the target disappears, and either outcome is fine.
  await worker
    .evaluate(() => {
      chrome.runtime.reload()
    })
    .catch(() => {})
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

/**
 * @typedef {object} Harness
 * @property {import('playwright').BrowserContext} context
 * @property {string} channel
 * @property {string} extensionId
 * @property {string} origin       fixture site origin, e.g. http://127.0.0.1:5555
 * @property {number} port         bridge server port
 * @property {string} pairing      `127.0.0.1:<port>#<token>`
 * @property {string} clientId     the extension's clientId
 * @property {ReturnType<typeof createWsServer>} server
 * @property {{type: string, at: number, data?: unknown}[]} events
 * @property {(method: string, params?: object, options?: object) => Promise<any>} call
 * @property {(pathname?: string) => Promise<{tabId: number, url: string, page: import('playwright').Page}>} openFixtureTab
 * @property {(tabId: number) => Promise<void>} closeTab
 * @property {() => Promise<import('playwright').Worker | null>} serviceWorker
 */

/** @returns {Promise<Harness & {close: () => Promise<void>}>} */
async function startHarness() {
  if (!fs.existsSync(path.join(EXTENSION_DIR, 'manifest.json'))) {
    throw new Error(`extension/manifest.json missing under ${EXTENSION_DIR}`)
  }

  /** @type {(() => Promise<void>)[]} */
  const teardown = []
  const closeAll = async () => {
    while (teardown.length > 0) {
      const step = teardown.pop()
      try {
        await step()
      } catch {
        /* teardown never masks the real failure */
      }
    }
  }

  try {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-browser-pilot-e2e-'))
    teardown.push(async () => {
      fs.rmSync(userDataDir, { recursive: true, force: true })
    })

    const site = await startFixtureSite()
    teardown.push(site.close)
    const origin = site.origin

    const profile = await launchExtensionProfile(userDataDir)
    const { context, channel, worker, extensionId } = profile
    teardown.push(async () => {
      await context.close()
    })
    if (profile.tried.length > 0) {
      console.warn(`[e2e] channel fallback: ${profile.tried.join(' -> ')} -> ${channel}`)
    }

    // The token is generated here and never written to the user's state dir:
    // the suite must not touch ~/.dsh/browser-pilot.
    const token = randomBytes(32).toString('hex')
    const server = createWsServer({ wsPort: 0, token, allowedExtensionIds: [extensionId] }, {})
    teardown.push(async () => {
      server.dispose()
    })
    const info = await server.ready
    const port = info.port
    const pairing = `127.0.0.1:${port}#${token}`

    /** Server-side timeline, useful when a chain fails. */
    const events = []
    const record = (type) => (payload) => {
      events.push({ type, at: Date.now(), data: payload })
    }
    server.events.on('connect', record('connect'))
    server.events.on('disconnect', record('disconnect'))
    server.events.on('client-event', record('client-event'))
    server.events.on('server-error', record('server-error'))

    await pairExtension(worker, pairing)

    // The acceptance suite is only meaningful with a live client: wait for the
    // real handshake before a single test runs.
    let clientId
    try {
      clientId = await server.waitForClient(PAIR_TIMEOUT_MS)
    } catch (error) {
      const status = server.status()
      const seen = events.map((entry) => entry.type).join(',') || 'none'
      throw new Error(
        `the extension never connected: ${error instanceof Error ? error.message : String(error)}\n` +
          `  channel=${channel} extensionId=${extensionId} port=${port}\n` +
          `  service workers: ${
            context
              .serviceWorkers()
              .map((w) => w.url())
              .join(', ') || '(none)'
          }\n` +
          `  server events: ${seen}\n` +
          `  connected clients: ${JSON.stringify(status.clients)}`,
      )
    }

    const client = server.status().clients.find((entry) => entry.clientId === clientId)
    if (!client) throw new Error(`server reported client ${clientId} but status() has none`)
    if (!client.capabilities.includes('debugger')) {
      throw new Error(`the connected extension does not advertise the debugger capability: ${client.capabilities.join(',')}`)
    }

    /** Re-resolve the worker handle after a reload or eviction. */
    const serviceWorker = async () => {
      const live = context.serviceWorkers().find((entry) => entry.url().includes('background.js'))
      return live ?? null
    }

    /** Wait until Playwright can see the tab the bridge opened. */
    const waitForPage = async (url, timeoutMs = 20_000) => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        const found = context.pages().find((page) => page.url() === url)
        if (found) {
          await found.waitForLoadState('load').catch(() => {})
          return found
        }
        await sleep(50)
      }
      throw new Error(
        `no Playwright page for ${url}; pages: ${context
          .pages()
          .map((p) => p.url())
          .join(', ')}`,
      )
    }

    /** @type {Harness & {close: () => Promise<void>}} */
    const harness = {
      context,
      channel,
      extensionId,
      origin,
      port,
      pairing,
      clientId,
      server,
      events,
      serviceWorker,
      call(method, params = {}, options = {}) {
        return server.call(method, params, { clientId, ...options })
      },
      async openFixtureTab(pathname = '/') {
        const url = new URL(pathname, `${origin}/`).href
        const opened = await this.call('tabs.open', { url, active: true })
        if (!Number.isInteger(opened?.tabId)) throw new Error(`tabs.open did not return a tabId: ${JSON.stringify(opened)}`)
        const page = await waitForPage(url)
        return { tabId: opened.tabId, url, page }
      },
      async closeTab(tabId) {
        if (!Number.isInteger(tabId)) return
        await this.call('tabs.close', { tabId, allowClose: true }, { tabId }).catch(() => {})
      },
      async close() {
        await closeAll()
      },
    }

    return harness
  } catch (error) {
    await closeAll()
    throw error
  }
}

// ---------------------------------------------------------------------------
// Playwright fixtures
// ---------------------------------------------------------------------------

/**
 * `harness` is worker-scoped: the extension is a singleton per browser profile,
 * so every test in the file shares one browser, one socket and one server.
 *
 * `fixtureTab` is test-scoped: each test gets a fresh page on the fixture site
 * and it is closed again even when the test throws.
 */
export const test = base.extend({
  harness: [
    // Playwright requires the first fixture parameter to be an object pattern
    // even when nothing is injected, and Biome dislikes the empty one.
    // biome-ignore lint/correctness/noEmptyPattern: Playwright's fixture signature
    async ({}, use) => {
      const harness = await startHarness()
      try {
        await use(harness)
      } finally {
        await harness.close()
      }
    },
    { scope: 'worker' },
  ],

  fixtureTab: [
    async ({ harness }, use) => {
      const tab = await harness.openFixtureTab('/')
      try {
        await use(tab)
      } finally {
        await harness.closeTab(tab.tabId)
      }
    },
    { scope: 'test' },
  ],
})

export { EXTENSION_DIR, FIXTURE_HTML }
