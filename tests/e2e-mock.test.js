/**
 * End-to-end contract test: real server + real tool layer + a mock extension.
 *
 * This proves the *server* contract — that every one of the 24 tools produces a
 * request the protocol accepts and renders an answer. It does not prove the
 * extension works: a mock that answers everything cannot fail the way a real
 * browser does. See README "What is verified".
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { resolveConfig } from '../lib/index.js'
import { createRouter } from '../lib/router.js'
import { registerTools } from '../lib/tools.js'
import { openClient, startServer } from './helpers/mock-client.js'

/** A fake host context that records the registered tools. */
function fakeCtx() {
  const registry = new Map()
  return {
    registry,
    ctx: {
      logger: { info() {}, warn() {}, error() {}, debug() {} },
      tools: {
        register(tool) {
          registry.set(tool.name, tool)
          return () => registry.delete(tool.name)
        },
      },
    },
  }
}

/** Answer every request the way a healthy extension would. */
function answerFor(frame) {
  const params = frame.params ?? {}
  switch (frame.method) {
    case 'tabs.list':
      return {
        tabs: [
          {
            tabId: 1,
            windowId: 10,
            url: 'https://example.com/',
            title: 'Example',
            active: true,
            index: 1,
            audible: false,
            discarded: false,
          },
          {
            tabId: 2,
            windowId: 10,
            url: 'https://example.com/next',
            title: 'Next',
            active: false,
            index: 2,
            audible: false,
            discarded: false,
          },
        ],
      }
    case 'tabs.get':
      return { tabId: params.tabId ?? 1, windowId: 10, url: 'https://example.com/', title: 'Example', active: true, index: 1 }
    case 'tabs.open':
      // The shape 2.2.1+ returns: normalised to `tabId`, never the raw
      // chrome.tabs.Tab (whose field is `id`).
      return { tabId: 3, windowId: 10, url: params.url, title: 'New' }
    case 'tabs.activate':
      return { activated: params.tabId }
    case 'page.navigate':
      return { url: params.url, title: 'Navigated', reused: false }
    case 'page.info':
      return {
        url: 'https://example.com/',
        title: 'Example',
        readyState: 'complete',
        viewport: { width: 800, height: 600, dpr: 1 },
        scroll: { x: 0, y: 0 },
      }
    case 'page.text':
      return { text: 'hello world', chars: 11, truncated: false }
    case 'page.html':
      return { html: '<p>hello</p>', chars: 14, truncated: false }
    case 'page.snapshot':
      return {
        generation: 1,
        nodes: [
          {
            ref: 'e1',
            role: 'button',
            name: 'Go',
            tag: 'button',
            selector: '#go',
            visible: true,
            disabled: false,
            rect: { x: 0, y: 0, w: 10, h: 10 },
          },
          {
            ref: 'e2',
            role: 'textbox',
            name: 'Search',
            tag: 'input',
            selector: '#q',
            visible: true,
            disabled: false,
            rect: { x: 0, y: 20, w: 100, h: 20 },
          },
        ],
      }
    case 'page.query':
      if (params.op === 'elementAt') {
        // Real shape from content/dom-actions.js: { element, ancestors }.
        return {
          element: { tag: 'button', role: 'button', name: 'Go', selector: '#go', rect: { x: 0, y: 0, w: 10, h: 10 } },
          ancestors: [
            { depth: 0, tag: 'button', name: 'Go', selector: '#go' },
            { depth: 1, tag: 'div', name: '', selector: 'main' },
          ],
        }
      }
      return { value: 'ok' }
    case 'page.meta':
      return { value: 'Example' }
    case 'page.click':
      return { clicked: true, tag: 'button', text: params.text ?? 'Go' }
    case 'page.type':
      return { typed: String(params.text ?? '').length, chars: String(params.text ?? '').length }
    case 'page.pressKey':
      return { combo: params.combo }
    case 'page.scroll':
      return { x: 0, y: params.deltaY ?? 0 }
    case 'page.select':
      return { selected: params.value ?? '' }
    case 'page.upload':
      return { files: Array.isArray(params.files) ? params.files.length : 0 }
    case 'page.screenshot':
      // The real extension answers with a data URL, not bare base64.
      return {
        dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
        width: 1,
        height: 1,
        format: params.format ?? 'png',
        fullPage: Boolean(params.fullPage),
      }
    case 'page.pixel':
      return { props: { color: 'rgb(0, 0, 0)', backgroundColor: 'rgb(255, 255, 255)' } }
    case 'page.fetch':
      // Real shape from content/fetch.js, including the realm tag.
      return {
        url: String(params.url ?? 'https://example.com/'),
        finalUrl: String(params.url ?? 'https://example.com/'),
        method: String(params.method ?? 'GET').toUpperCase(),
        status: 200,
        statusText: 'OK',
        ok: true,
        redirected: false,
        type: 'basic',
        headers: { 'content-type': 'application/json' },
        body: '{"hello":"world"}',
        chars: 17,
        bytes: 17,
        truncated: false,
        bodyLimit: params.bodyLimit ?? 20_000,
        elapsedMs: 7,
        credentials: 'include',
        noStore: true,
        redirect: 'follow',
        crossOrigin: false,
        via: params.world === 'main' ? 'scripting-main' : 'content-script',
      }
    case 'page.capture':
      if (params.action === 'start') return { tabId: params.tabId ?? 1, started: true, paused: false, limit: 500 }
      if (params.action === 'stop') return { tabId: params.tabId ?? 1, stopped: true, paused: true, buffered: 1, total: 1 }
      return {
        entries: [
          {
            ts: 1_739_000_000_000,
            kind: 'fetch',
            method: 'GET',
            url: 'https://example.com/api',
            status: 200,
            ok: true,
            durationMs: 12,
            bytes: 17,
          },
        ],
        count: 1,
        total: 1,
        tabId: params.tabId ?? 1,
        since: 0,
        limit: 100,
        source: 'worker',
      }
    case 'page.wait':
      return { matched: true, elapsedMs: 12, seen: 'Example' }
    case 'page.runJs':
      return { value: '42', via: 'cdp', truncated: false }
    case 'page.cookies':
      return { cookies: [{ name: 'sid', value: 'x' }] }
    case 'page.storage':
      return { value: 'stored' }
    case 'page.consoleErrors':
      return { entries: [], note: 'only events since attach' }
    case 'page.networkErrors':
      return { entries: [], note: 'only events since attach' }
    case 'debugger.attach':
      return { attached: true, tabId: params.tabId ?? 1, hold: Boolean(params.hold) }
    case 'debugger.status':
      // Real shape from background.js: `attached` is the tabId array.
      return { permission: true, protocol: '1.3', attached: [1], held: [], targets: [] }
    case 'debugger.detach':
      return { detached: true }
    case 'page.batch': {
      const steps = Array.isArray(params.steps) ? params.steps : []
      // `n` is 0-based here on purpose: it is what the extension sends, and the
      // tool layer has to present the same step as [1].
      return {
        steps: steps.map((step, index) => ({
          n: index,
          ok: true,
          ms: 1,
          result: answerFor({ method: step.method, params: step.params ?? {} }),
        })),
      }
    }
    default:
      return { ok: true }
  }
}

describe('tools over a mock extension', () => {
  let server
  let port
  let client
  let registry
  let router
  let config
  let responder
  let uploadRoot
  let uploadFile
  let outsideFile

  before(async () => {
    uploadRoot = fs.mkdtempSync(path.join(process.cwd(), '.e2e-upload-'))
    uploadFile = path.join(uploadRoot, 'photo.txt')
    fs.writeFileSync(uploadFile, 'x')
    outsideFile = path.join(process.cwd(), 'package.json')

    config = resolveConfig({
      engine: 'extension',
      wsPort: 18765,
      timeoutMs: 5000,
      uploadRoots: [uploadRoot],
      maxUploadBytes: 1024 * 1024,
    })
    const started = await startServer({ requestTimeoutMs: 3000 })
    server = started.server
    port = started.port
    router = createRouter({ config, server })
    const fake = fakeCtx()
    registry = fake.registry
    registerTools(fake.ctx, { router, config })
    client = openClient(port, { clientId: 'client-e2e' })
    await client.waitFor((frame) => frame.type === 'hello_ack')
    responder = answerFor
    client.onFrame((frame) => {
      if (frame.type !== 'req') return
      client.send({ type: 'res', id: frame.id, ok: true, result: responder(frame) })
    })
  })

  after(() => {
    try {
      client?.ws.close()
    } catch {
      /* closed */
    }
    try {
      server?.dispose()
    } catch {
      /* closed */
    }
    try {
      fs.rmSync(uploadRoot, { recursive: true, force: true })
    } catch {
      /* best effort */
    }
  })

  it('registers exactly the 24 documented tools', () => {
    const expected = [
      'browser_use',
      'browser_windows',
      'browser_page_info',
      'browser_tabs',
      'browser_switch_tab',
      'browser_navigate',
      'browser_snapshot',
      'browser_get_text',
      'browser_click_element',
      'browser_click_text',
      'browser_type_text',
      'browser_press_key',
      'browser_scroll',
      'browser_screenshot',
      'browser_pixel',
      'browser_element_at',
      'browser_wait_for',
      'browser_run_js',
      'browser_page_query',
      'browser_fetch',
      'browser_capture',
      'browser_batch',
      'browser_upload',
      'browser_status',
    ]
    assert.deepEqual([...registry.keys()].sort(), expected.sort())
  })

  it('gives every tool a non-empty description and a text output', () => {
    for (const tool of registry.values()) {
      assert.ok(tool.description.length > 40, `${tool.name} needs a real description`)
      assert.equal(tool.output.schema.properties.text.type, 'string')
    }
  })

  const calls = [
    ['browser_use', {}],
    ['browser_windows', {}],
    ['browser_page_info', {}],
    ['browser_tabs', {}],
    ['browser_switch_tab', { index: 2 }],
    ['browser_navigate', { url: 'https://example.com/next' }],
    ['browser_snapshot', {}],
    ['browser_get_text', {}],
    ['browser_click_element', { selector: '#go' }],
    ['browser_click_text', { text: 'Go' }],
    ['browser_type_text', { selector: '#q', text: 'hello' }],
    ['browser_press_key', { combo: 'ENTER' }],
    ['browser_scroll', { deltaY: 600 }],
    ['browser_pixel', { selector: '#go' }],
    ['browser_element_at', { x: 10, y: 10 }],
    ['browser_wait_for', { selector: '#go', timeoutSec: 2 }],
    ['browser_page_query', { op: 'text' }],
    ['browser_fetch', { url: '/api/items' }],
    ['browser_capture', { action: 'read' }],
    [
      'browser_batch',
      {
        steps: JSON.stringify([
          { method: 'page.text', params: {} },
          { method: 'page.click', params: { selector: '#go' } },
        ]),
      },
    ],
    ['browser_status', {}],
  ]

  for (const [name, args] of calls) {
    it(`${name} returns text`, async () => {
      const tool = registry.get(name)
      const value = await tool.execute(args, {})
      assert.equal(typeof value.text, 'string')
      assert.ok(value.text.length > 0, `${name} returned an empty answer`)
    })
  }

  it('browser_upload returns text', async () => {
    const value = await registry.get('browser_upload').execute({ selector: 'input[type=file]', files: [uploadFile] }, {})
    assert.match(value.text, /attached 1 file/)
  })

  it('writes a screenshot to disk and reports the path', async () => {
    const target = path.join(uploadRoot, 'shot.png')
    const value = await registry.get('browser_screenshot').execute({ file: target }, {})
    assert.ok(value.text.includes(target))
    assert.ok(fs.existsSync(target))
  })

  it('runs JavaScript only with allowCdp', async () => {
    const tool = registry.get('browser_run_js')
    await assert.rejects(tool.execute({ code: '1+1' }, {}), /GUARD_BLOCKED/)
    const value = await tool.execute({ code: '1+1', allowCdp: true }, {})
    assert.match(value.text, /42/)
  })

  it('reads cookies only with allowSensitive', async () => {
    const tool = registry.get('browser_page_query')
    await assert.rejects(tool.execute({ op: 'cookies' }, {}), /GUARD_BLOCKED/)
    const value = await tool.execute({ op: 'cookies', allowSensitive: true }, {})
    assert.match(value.text, /sid/)
  })

  it('refuses a sensitive step inside a batch without the acknowledgement', async () => {
    const tool = registry.get('browser_batch')
    await assert.rejects(tool.execute({ steps: JSON.stringify([{ method: 'page.cookies', params: {} }]) }, {}), /GUARD_BLOCKED/)
  })

  it('refuses an upload outside the configured root', async () => {
    await assert.rejects(
      registry.get('browser_upload').execute({ selector: 'input[type=file]', files: [outsideFile] }, {}),
      /UPLOAD_DENIED/,
    )
  })

  it('refuses a restricted navigation target before it reaches the browser', async () => {
    await assert.rejects(registry.get('browser_navigate').execute({ url: 'chrome://settings' }, {}), /GUARD_BLOCKED/)
    await assert.rejects(registry.get('browser_navigate').execute({ url: 'file:///C:/Windows/win.ini' }, {}), /GUARD_BLOCKED/)
  })

  it('keeps the tab opened with newTab as the remembered target', async () => {
    const seen = client.frames.filter((frame) => frame.type === 'req').length
    const value = await registry.get('browser_navigate').execute({ url: 'https://example.com', newTab: true }, {})
    assert.equal(value.text, 'opened https://example.com/ in tab 3')

    await registry.get('browser_get_text').execute({}, {})
    const text = client.frames
      .filter((frame) => frame.type === 'req')
      .slice(seen)
      .find((frame) => frame.method === 'page.text')
    // Without this the next call silently acted on whatever tab was current
    // before, which is how a snapshot used to describe the *old* page.
    assert.equal(text?.tabId, 3)
  })

  it('accepts the raw chrome.tabs.Tab an older extension returned', async () => {
    const previous = responder
    responder = (frame) =>
      frame.method === 'tabs.open' ? { id: 7, windowId: 10, url: frame.params.url, title: 'Legacy' } : previous(frame)
    try {
      const value = await registry.get('browser_navigate').execute({ url: 'https://example.com', newTab: true }, {})
      assert.equal(value.text, 'opened https://example.com/ in tab 7')
    } finally {
      responder = previous
    }
  })

  it('echoes each successful batch step payload and numbers steps from 1', async () => {
    const value = await registry.get('browser_batch').execute({ steps: JSON.stringify([{ method: 'debugger.status', params: {} }]) }, {})
    assert.match(value.text, /ok +\[1\] /)
    // `debugger.*` has no dedicated tool, so a batch is the only way an agent can
    // read it: dropping the payload made that state unobservable.
    assert.match(value.text, /"attached":\[1\]/)
    assert.match(value.text, /"permission":true/)
  })

  it('takes the screenshot format from the file name so .png never holds JPEG bytes', async () => {
    const seen = []
    const previous = responder
    responder = (frame) => {
      if (frame.method === 'page.screenshot') seen.push(frame.params)
      return previous(frame)
    }
    try {
      await registry.get('browser_screenshot').execute({ fullPage: true, file: path.join(uploadRoot, 'named.png') }, {})
      await registry.get('browser_screenshot').execute({ fullPage: true, file: path.join(uploadRoot, 'named.jpg') }, {})
      const forced = await registry
        .get('browser_screenshot')
        .execute({ fullPage: true, format: 'png', file: path.join(uploadRoot, 'forced.jpg') }, {})
      // fullPage defaults to JPEG; writing that into `named.png` was the bug.
      assert.equal(seen[0]?.format, 'png')
      assert.equal(seen[1]?.format, 'jpeg')
      assert.equal(seen[2]?.format, 'png')
      assert.ok(forced.text.includes(`forced.png`), `an explicit format must fix the name too: ${forced.text}`)
      assert.ok(fs.existsSync(path.join(uploadRoot, 'forced.png')))
    } finally {
      responder = previous
    }
  })

  it('re-reads page.info once when the viewport comes back 0x0', async () => {
    let calls = 0
    const previous = responder
    responder = (frame) => {
      if (frame.method !== 'page.info') return previous(frame)
      calls += 1
      const base = previous(frame)
      return calls === 1 ? { ...base, viewport: { width: 0, height: 0, dpr: 1 } } : base
    }
    try {
      const value = await registry.get('browser_page_info').execute({}, {})
      assert.equal(calls, 2, 'a 0x0 viewport must trigger exactly one re-read')
      assert.match(value.text, /viewport: 800x600/)
    } finally {
      responder = previous
    }
  })

  it('records a blocked runJs and a blocked cookie read in the audit log', async () => {
    // The audit trail used to cover uploads only, so a refused runJs left no trace.
    const dir = fs.mkdtempSync(path.join(process.cwd(), '.e2e-state-'))
    const previousEnv = process.env.DSH_BROWSER_PILOT_STATE_DIR
    process.env.DSH_BROWSER_PILOT_STATE_DIR = dir
    try {
      await assert.rejects(registry.get('browser_run_js').execute({ code: '1' }, {}), /GUARD_BLOCKED/)
      await assert.rejects(registry.get('browser_page_query').execute({ op: 'cookies' }, {}), /GUARD_BLOCKED/)
      const entries = fs
        .readFileSync(path.join(dir, 'audit.log'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
      assert.ok(
        entries.some((e) => e.action === 'page.runJs' && e.verdict === 'deny'),
        'no runJs refusal was recorded',
      )
      assert.ok(
        entries.some((e) => e.action === 'page.cookies' && e.verdict === 'deny'),
        'no cookie refusal was recorded',
      )
    } finally {
      if (previousEnv === undefined) delete process.env.DSH_BROWSER_PILOT_STATE_DIR
      else process.env.DSH_BROWSER_PILOT_STATE_DIR = previousEnv
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reports SERVER_NOT_READY once the extension disconnects', async () => {
    client.ws.close()
    await new Promise((resolve) => setTimeout(resolve, 60))
    await assert.rejects(registry.get('browser_get_text').execute({}, {}), /SERVER_NOT_READY/)
  })
})

describe('engine selection', () => {
  it('auto without any extension reports a structured failure', async () => {
    const config = resolveConfig({ engine: 'auto', wsPort: 18765, timeoutMs: 2000 })
    const router = createRouter({ config, server: null })
    assert.equal(router.status().active, process.platform === 'win32' ? 'uia' : 'none')
    if (process.platform !== 'win32') {
      await assert.rejects(router.call('tabs.list', {}), (error) => error.code === 'SERVER_NOT_READY')
    }
  })

  it('refuses a UIA call for a DOM-only method', async () => {
    const config = resolveConfig({ engine: 'uia', wsPort: 18765, timeoutMs: 2000 })
    const router = createRouter({ config, server: null })
    if (process.platform !== 'win32') return
    await assert.rejects(router.call('page.html', {}), (error) => error.code === 'ENGINE_UNSUPPORTED')
  })
})
