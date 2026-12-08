/**
 * Real-Chromium acceptance chains (S1–S5 + the MV3 idle-survival check).
 *
 * Everything below talks to the extension the way the agent tools do:
 * `harness.call(...)` → `server.call(...)` → a request frame on the loopback
 * socket → `extension/background.js` → the page. No `chrome.*` mock, no direct
 * call into the extension's internals, no `page.evaluate` standing in for the
 * product path.
 *
 * `page.evaluate` appears only as *independent* evidence: the fixture page keeps
 * its own counters (`window.__e2e`) and the test reads them through Playwright,
 * so a bug in the bridge cannot make a broken DOM action look green.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SERVER_VERSION } from '../lib/protocol.js'
import { expect, test } from './fixtures.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PACKAGE_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version
const SLOW_IDLE_MS = 35_000

// ---------------------------------------------------------------------------
// S0 — the harness precondition, stated as a test so a red run names it
// ---------------------------------------------------------------------------

test('S0 control plane: one connected extension, debugger capability, versions in sync', async ({ harness }) => {
  const status = harness.server.status()
  expect(status.running).toBe(true)
  expect(status.clients).toHaveLength(1)

  const [client] = status.clients
  expect(client.clientId).toBe(harness.clientId)
  expect(client.capabilities).toContain('debugger')
  expect(['edge', 'chrome']).toContain(client.browser)
  // The extension and the server are built from the same source tree, so their
  // versions must agree; a skew is the mixed-install failure
  // references/agent-checks.md §0.5 warns about.
  expect(client.version).toBe(SERVER_VERSION)
  // package.json 2.3.0 with an un-rebuilt extension/ is a build-order problem
  // (`npm run build`), not a bridge defect: surface it, do not fail the chain.
  if (PACKAGE_VERSION !== SERVER_VERSION) {
    test.info().annotations.push({
      type: 'version-skew',
      description: `package.json is ${PACKAGE_VERSION} but the built artifacts are ${SERVER_VERSION}; run \`npm run build\``,
    })
  }

  // Pairing string shape: loopback host, port, 64 hex token — and the token
  // must never have been written to the user's state directory.
  expect(harness.pairing).toMatch(/^127\.0\.0\.1:\d{2,5}#[0-9a-f]{64}$/)
})

// ---------------------------------------------------------------------------
// S1 — tabs.list agrees with tabs.get
// ---------------------------------------------------------------------------

test('S1 tabs.list returns the fixture tab and tabs.get agrees', async ({ harness, fixtureTab }) => {
  const list = await harness.call('tabs.list')
  expect(Array.isArray(list.tabs)).toBe(true)
  expect(list.count).toBe(list.tabs.length)

  const row = list.tabs.find((tab) => tab.tabId === fixtureTab.tabId)
  expect(row, `tabs.list did not contain tabId ${fixtureTab.tabId}: ${JSON.stringify(list.tabs)}`).toBeTruthy()
  expect(row.url).toBe(fixtureTab.url)
  expect(row.title).toBe('DSH E2E Fixture')
  expect(row.active).toBe(true)

  const got = await harness.call('tabs.get', { tabId: fixtureTab.tabId }, { tabId: fixtureTab.tabId })
  expect(got.id).toBe(fixtureTab.tabId)
  expect(got.url).toBe(row.url)
  expect(got.title).toBe(row.title)
  expect(got.windowId).toBe(row.windowId)
})

// ---------------------------------------------------------------------------
// S2 — page.text and page.snapshot over a page we serve ourselves
// ---------------------------------------------------------------------------

test('S2 page.text reads the page and page.snapshot yields stable refs (incl. shadow DOM)', async ({ harness, fixtureTab }) => {
  const { tabId } = fixtureTab

  const text = await harness.call('page.text', { maxChars: 4000 }, { tabId })
  expect(text.text).toContain('DSH E2E Fixture')
  expect(text.text).toContain('Increment')
  expect(text.url).toBe(fixtureTab.url)
  expect(text.truncated).toBe(false)

  const snap = await harness.call('page.snapshot', { limit: 200 }, { tabId })
  expect(snap.count).toBeGreaterThan(0)
  expect(snap.nodes).toHaveLength(snap.count)
  expect(snap.truncated).toBe(false)
  expect(typeof snap.generation).toBe('number')

  // Every listed node carries a ref of the documented shape, and refs are unique.
  for (const node of snap.nodes) expect(node.ref).toMatch(/^e\d+$/)
  expect(new Set(snap.nodes.map((node) => node.ref)).size).toBe(snap.nodes.length)

  // The roles the suite depends on are actually present.
  expect(snap.nodes.some((node) => node.tag === 'h1' && /DSH E2E Fixture/.test(node.name))).toBe(true)
  expect(snap.nodes.some((node) => node.tag === 'button' && /Increment/.test(node.name))).toBe(true)
  const input = snap.nodes.find((node) => node.tag === 'input')
  expect(input, `no <input> in snapshot: ${JSON.stringify(snap.nodes)}`).toBeTruthy()

  // The open shadow root is walked, not skipped.
  const shadowButton = snap.nodes.find((node) => node.tag === 'button' && /Shadow action/i.test(node.name))
  expect(shadowButton, 'the shadow-DOM button is missing from the snapshot').toBeTruthy()

  // Independent check: the page really does contain those strings.
  const heading = await fixtureTab.page.evaluate(() => document.getElementById('heading')?.textContent)
  expect(heading).toBe('DSH E2E Fixture')
})

// ---------------------------------------------------------------------------
// S3 — click by ref is a page-side DOM action
// ---------------------------------------------------------------------------

test('S3 page.click by ref increments the counter without attaching the debugger', async ({ harness, fixtureTab }) => {
  const { tabId } = fixtureTab

  const snap = await harness.call('page.snapshot', { pattern: '^Increment$' }, { tabId })
  const button = snap.nodes.find((node) => node.role === 'button')
  expect(button, `snapshot pattern did not find the button: ${JSON.stringify(snap.nodes)}`).toBeTruthy()

  const clicked = await harness.call('page.click', { ref: button.ref }, { tabId })
  expect(clicked.clicked).toBe(true)
  expect(clicked.tag).toBe('button')

  const count = await harness.call('page.query', { op: 'text', selector: '#count' }, { tabId })
  expect(count.text.trim()).toBe('1')

  // Independent check from the page itself.
  const pageCount = await fixtureTab.page.evaluate(() => document.getElementById('count')?.textContent)
  expect(pageCount).toBe('1')

  // A plain click must not need CDP: the extension's own attached-tab list
  // (`chrome.debugger` bookkeeping) never mentions this tab. `dbg.targets` is
  // *not* usable here — Playwright attaches its own CDP session to every page
  // target, so `target.attached` is always true and says nothing about the
  // extension.
  const dbg = await harness.call('debugger.status', {}, { tabId })
  expect(dbg.attached).not.toContain(tabId)
  expect(dbg.held).not.toContain(tabId)
})

// ---------------------------------------------------------------------------
// S4 — page.type goes through the native setter and fires input events
// ---------------------------------------------------------------------------

test('S4 page.type writes through the native setter and the page listener runs', async ({ harness, fixtureTab }) => {
  const { tabId } = fixtureTab
  const value = 'dsh-browser-pilot'

  const snap = await harness.call('page.snapshot', { pattern: 'Controlled input' }, { tabId })
  const input = snap.nodes.find((node) => node.tag === 'input')
  expect(input, `snapshot did not expose the controlled input: ${JSON.stringify(snap.nodes)}`).toBeTruthy()

  const typed = await harness.call('page.type', { ref: input.ref, text: value }, { tabId })
  expect(typed.typed).toBe(value.length)
  expect(typed.value).toBe(value)

  // The value read back over the bridge.
  const echoed = await harness.call('page.query', { op: 'query', selector: '#echo', prop: 'textContent' }, { tabId })
  expect(echoed.value).toBe(value)
  const events = await harness.call('page.query', { op: 'query', selector: '#input-events', prop: 'textContent' }, { tabId })
  expect(Number(events.value)).toBeGreaterThanOrEqual(1)

  // Independent check: the page's own tracker. `rawSets` only moves for a
  // `input.value = ...` assignment (React's tracked-value trick), so 0 here
  // means the native prototype setter was used; the input listener must have
  // run at least once for the echo span to be filled.
  const state = await fixtureTab.page.evaluate(() => ({
    rawSets: window.__e2e.rawSets,
    inputEvents: window.__e2e.inputEvents,
    lastInputType: window.__e2e.lastInputType,
    value: document.getElementById('controlled-input')?.value,
    bodyRawSets: document.body.getAttribute('data-raw-sets'),
  }))
  expect(state.value).toBe(value)
  expect(state.rawSets).toBe(0)
  expect(state.bodyRawSets).toBe('0')
  expect(state.inputEvents).toBeGreaterThanOrEqual(1)
  expect(state.lastInputType).toBe('insertText')
})

// ---------------------------------------------------------------------------
// S5 — screenshot + debugger capability
// ---------------------------------------------------------------------------

test('S5 page.screenshot returns real image bytes and debugger.status reports the permission', async ({ harness, fixtureTab }) => {
  const { tabId } = fixtureTab

  const shot = await harness.call('page.screenshot', {}, { tabId, timeoutMs: 60_000 })
  expect(shot.format).toBe('jpeg')
  expect(shot.fullPage).toBe(false)
  expect(shot.dataUrl.startsWith('data:image/jpeg;base64,')).toBe(true)
  expect(shot.dataUrl.length).toBeGreaterThan(2_000)
  expect(shot.bytes).toBeGreaterThan(1_000)

  // Dimensions come from the image header the extension parsed; plausible for a
  // 1280x720 viewport, and the base64 prefix proves the bytes are a JPEG.
  expect(shot.width).toBeGreaterThanOrEqual(320)
  expect(shot.width).toBeLessThanOrEqual(4_096)
  expect(shot.height).toBeGreaterThanOrEqual(200)
  expect(shot.height).toBeLessThanOrEqual(4_096)
  expect(shot.dataUrl.slice('data:image/jpeg;base64,'.length, 'data:image/jpeg;base64,'.length + 4)).toBe('/9j/')

  const dbg = await harness.call('debugger.status', {}, { tabId })
  expect(dbg.permission).toBe(true)
  expect(typeof dbg.protocol).toBe('string')
  expect(dbg.protocol.length).toBeGreaterThan(0)
  expect(Array.isArray(dbg.attached)).toBe(true)
  expect(Array.isArray(dbg.held)).toBe(true)
})

// ---------------------------------------------------------------------------
// S6 — live DOM editing through page.query (the Elements-panel half)
// ---------------------------------------------------------------------------

test('S6 page.query edits the live DOM without needing the debugger', async ({ harness, fixtureTab }) => {
  const { tabId, page } = fixtureTab

  const text = await harness.call(
    'page.query',
    { op: 'setText', selector: '#heading', value: 'edited by page.query' },
    { tabId },
  )
  expect(text.changed).toBe(true)
  expect(text.before).toBe('DSH E2E Fixture')

  const attr = await harness.call(
    'page.query',
    { op: 'setAttr', selector: '#count', attr: 'data-state', value: 'hot' },
    { tabId },
  )
  expect(attr.changed).toBe(true)
  expect(attr.before).toBe(null)

  const styled = await harness.call(
    'page.query',
    { op: 'setStyle', selector: '#count', prop: 'color', value: 'rgb(4, 5, 6)' },
    { tabId },
  )
  expect(styled.changed).toBe(true)

  const dropped = await harness.call(
    'page.query',
    { op: 'removeAttr', selector: '#count', attr: 'data-state' },
    { tabId },
  )
  expect(dropped.removed).toBe(true)

  const removed = await harness.call('page.query', { op: 'remove', selector: '#intro' }, { tabId })
  expect(removed.removed).toBe(true)

  // Independent evidence: Playwright reads the page it never edited itself.
  const observed = await page.evaluate(() => ({
    heading: document.querySelector('#heading')?.textContent,
    state: document.querySelector('#count')?.getAttribute('data-state'),
    color: getComputedStyle(document.querySelector('#count')).color,
    intro: document.querySelector('#intro'),
  }))
  expect(observed.heading).toBe('edited by page.query')
  expect(observed.state).toBe(null)
  expect(observed.color).toBe('rgb(4, 5, 6)')
  expect(observed.intro).toBe(null)

  // Editing is a DOM write, so the protocol now serialises it with the clicks.
  const readBack = await harness.call('page.query', { op: 'text', selector: '#heading' }, { tabId })
  expect(readBack.text).toBe('edited by page.query')
})

// ---------------------------------------------------------------------------
// MV3 idle survival (slow)
// ---------------------------------------------------------------------------

test('MV3 service worker survives 35 s idle and still answers on the same socket', async ({ harness }) => {
  test.skip(process.env.E2E_SKIP_SLOW === '1', 'E2E_SKIP_SLOW=1')
  test.slow()
  test.setTimeout(180_000)

  const before = await harness.call('tabs.list', {}, { timeoutMs: 30_000 })
  const statusBefore = harness.server.status()
  expect(statusBefore.clients).toHaveLength(1)
  const { connectedAt, clientId } = statusBefore.clients[0]
  const eventMark = harness.events.length

  // Touch nothing: no worker evaluate, no page call, no CDP. Chrome evicts an
  // idle MV3 worker after ~30 s; the extension's 20 s ping (plus WebSocket
  // activity being a keepalive on 116+) is what must hold the socket open.
  const startedAt = Date.now()
  await new Promise((resolve) => {
    setTimeout(resolve, SLOW_IDLE_MS)
  })
  const idleMs = Date.now() - startedAt
  expect(idleMs).toBeGreaterThanOrEqual(SLOW_IDLE_MS)

  const after = await harness.call('tabs.list', {}, { timeoutMs: 30_000 })
  expect(after.count).toBeGreaterThanOrEqual(before.count)

  const statusAfter = harness.server.status()
  expect(statusAfter.clients).toHaveLength(1)
  expect(statusAfter.clients[0].clientId).toBe(clientId)
  // Same connect timestamp = the original socket survived; a reconnect would
  // have produced a fresh connectedAt.
  expect(statusAfter.clients[0].connectedAt).toBe(connectedAt)

  const dropped = harness.events.slice(eventMark).filter((entry) => entry.type === 'disconnect')
  expect(dropped, `the socket dropped while idle: ${JSON.stringify(dropped)}`).toHaveLength(0)
})
