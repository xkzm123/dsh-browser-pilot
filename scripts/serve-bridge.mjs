/**
 * Run the bridge server on its own, without DSH.
 *
 * Why: the extension can be loaded and paired before the plugin is installed
 * into a profile, and "does the socket work at all" is a different question
 * from "do the agent tools work". This script answers the first one, prints the
 * same pairing string the plugin would, and logs every connect/disconnect.
 *
 *   node scripts/serve-bridge.mjs
 *   node scripts/serve-bridge.mjs --port 18766 --ids engdkmknmmhbpmpejhkbhmccjdkbjhpa
 *   node scripts/serve-bridge.mjs --rotate
 *
 * It is a development tool, not part of the plugin: the plugin starts its own
 * server inside `apply()`.
 */

import { parseArgs } from 'node:util'
import { PROTOCOL_VERSION, SERVER_VERSION } from '../lib/protocol.js'
import { loadOrCreateToken, tokenPath, writeToken } from '../lib/token.js'
import { createWsServer } from '../lib/ws-server.js'

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '18765' },
    ids: { type: 'string', default: '' },
    rotate: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
})

if (values.help) {
  console.log(`usage: node scripts/serve-bridge.mjs [--port 18765] [--ids id1,id2] [--rotate]

  --port    loopback port to listen on (default 18765)
  --ids     comma-separated extension ids; empty accepts any chrome-extension:// origin
  --rotate  write a fresh token to ${tokenPath()} before starting`)
  process.exit(0)
}

const port = Number(values.port)
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`invalid --port: ${values.port}`)
  process.exit(2)
}
const ids = values.ids
  .split(',')
  .map((id) => id.trim())
  .filter((id) => id !== '')
const token = values.rotate ? writeToken() : loadOrCreateToken()

const server = createWsServer(
  {
    wsPort: port,
    token,
    allowedExtensionIds: ids,
  },
  { logger: console },
)

server.events.on('connect', ({ clientId, hello }) => {
  console.log(`[connect] ${clientId} ${hello.browser}/${hello.version} caps=${hello.capabilities.join(',') || 'none'}`)
})
server.events.on('disconnect', ({ clientId }) => {
  console.log(`[disconnect] ${clientId}`)
})
server.events.on('client-event', ({ clientId, event, data }) => {
  console.log(`[event] ${clientId} ${event} ${JSON.stringify(data ?? {})}`)
})
server.events.on('server-error', (error) => {
  console.error(`[error] ${error.code ?? 'ERROR'}: ${error.message}`)
})

const info = await server.ready
console.log(`dsh-browser-pilot dev server · protocol ${PROTOCOL_VERSION} · ${SERVER_VERSION}`)
console.log(`listening on 127.0.0.1:${info.port}`)
console.log(`pairing: ${info.pairing}`)
console.log(
  ids.length > 0
    ? `allowed extension ids: ${ids.join(', ')}`
    : 'allowed extension ids: (empty — any chrome-extension:// origin, token still required)',
)
console.log('paste the pairing string into the extension popup; Ctrl+C stops the server')

const stop = () => {
  console.log('\nstopping…')
  server.dispose()
  process.exit(0)
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
