/**
 * Latency benchmark for the server + protocol path.
 *
 * Honest scope: this measures the loopback round trip and the plugin's own
 * bookkeeping against a mock extension that answers instantly. It therefore
 * measures the *floor* a real call can reach, not the real browser latency —
 * the browser, the page and the CDP round trip are all outside this number.
 *
 * Run with `npm run bench`. Exit code 1 when a p95 misses the budget in the
 * plan (§6.1), so a regression cannot hide in a pretty table.
 */

import { resolveConfig } from '../lib/index.js'
import { createRouter } from '../lib/router.js'
import { openClient, startServer } from './helpers/mock-client.js'

const ITERATIONS = 50

/** Budget from the plan: p50 and p95 in milliseconds. */
const BUDGET = {
  'tabs.list': [60, 150],
  'page.info': [50, 120],
  'page.text': [150, 400],
  'page.snapshot': [250, 600],
  'page.click': [120, 300],
  'page.type': [200, 500],
  'page.batch': [400, 900],
}

/** Answer everything with a payload of a realistic size. */
function answerFor(frame) {
  switch (frame.method) {
    case 'tabs.list':
      return {
        tabs: Array.from({ length: 8 }, (_, index) => ({
          tabId: index + 1,
          windowId: 1,
          url: 'https://example.com/',
          title: `Tab ${index + 1}`,
          active: index === 0,
          index: index + 1,
        })),
      }
    case 'page.info':
      return {
        url: 'https://example.com/',
        title: 'Example',
        readyState: 'complete',
        viewport: { width: 1440, height: 900, dpr: 2 },
        scroll: { x: 0, y: 0 },
      }
    case 'page.text':
      return { text: 'lorem ipsum '.repeat(500), chars: 6000, truncated: false }
    case 'page.snapshot':
      return {
        generation: 1,
        nodes: Array.from({ length: 300 }, (_, index) => ({
          ref: `e${index + 1}`,
          role: 'button',
          name: `Node ${index + 1}`,
          tag: 'button',
          selector: `#n${index + 1}`,
          visible: true,
          disabled: false,
        })),
      }
    case 'page.click':
      return { clicked: true, tag: 'button', text: 'Go' }
    case 'page.type':
      return { typed: 20, chars: 20 }
    case 'page.batch':
      return { steps: Array.from({ length: 5 }, (_, index) => ({ n: index + 1, ok: true, ms: 1, result: {} })) }
    default:
      return { ok: true }
  }
}

/** Percentile of a sorted numeric array. */
function percentile(sorted, p) {
  if (sorted.length === 0) return 0
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[index]
}

async function main() {
  const { server, port } = await startServer({ requestTimeoutMs: 5000 })
  const config = resolveConfig({ engine: 'extension', wsPort: 18765, timeoutMs: 5000 })
  const router = createRouter({ config, server })
  const client = openClient(port, { clientId: 'bench-client' })
  await client.waitFor((frame) => frame.type === 'hello_ack')
  client.onFrame((frame) => {
    if (frame.type !== 'req') return
    client.send({ type: 'res', id: frame.id, ok: true, result: answerFor(frame) })
  })

  const rows = []
  let failed = false
  for (const [method, [p50Budget, p95Budget]] of Object.entries(BUDGET)) {
    const params =
      method === 'page.click'
        ? { selector: '#go' }
        : method === 'page.type'
          ? { selector: '#q', text: 'x'.repeat(20) }
          : method === 'page.batch'
            ? { steps: Array.from({ length: 5 }, () => ({ method: 'page.text', params: {} })) }
            : {}
    const samples = []
    for (let i = 0; i < ITERATIONS; i++) {
      const started = process.hrtime.bigint()
      await router.call(method, params, { tabId: 1 })
      samples.push(Number(process.hrtime.bigint() - started) / 1e6)
    }
    samples.sort((a, b) => a - b)
    const p50 = percentile(samples, 50)
    const p95 = percentile(samples, 95)
    const ok = p50 <= p50Budget && p95 <= p95Budget
    if (!ok) failed = true
    rows.push({ method, p50, p95, p50Budget, p95Budget, ok })
  }

  const header = ['method', 'p50 ms', 'p95 ms', 'budget p50/p95', 'verdict']
  console.log(header.join('\t'))
  for (const row of rows) {
    console.log(
      [row.method, row.p50.toFixed(2), row.p95.toFixed(2), `${row.p50Budget}/${row.p95Budget}`, row.ok ? 'ok' : 'MISS'].join('\t'),
    )
  }
  console.log(`\n${ITERATIONS} iterations per method, mock extension answering instantly.`)
  console.log('This is the server-side floor, not browser latency.')

  client.ws.close()
  server.dispose()
  process.exitCode = failed ? 1 : 0
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
