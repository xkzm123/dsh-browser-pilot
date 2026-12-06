/**
 * Engine A — the MV3 extension, reached over the loopback WebSocket.
 *
 * The engine is deliberately thin: the protocol module already owns the method
 * table, so all this adds is "is a client there", "does it have the debugger",
 * and a normalised status shape the tools can print.
 *
 * @module dsh-browser-pilot/engine/extension
 */

import { bridgeError } from '../protocol.js'

/**
 * Wrap a running server as an engine.
 *
 * @param server - handle from `createWsServer`.
 * @param config - resolved plugin config.
 */
export function createExtensionEngine(server, config) {
  return {
    name: 'extension',
    server,

    /** Whether at least one extension socket is connected. */
    connected() {
      return server.status().clients.length > 0
    },

    /** Whether any connected extension was granted the debugger permission. */
    cdpAvailable() {
      return server.status().clients.some((client) => client.capabilities.includes('debugger'))
    },

    /**
     * Send one RPC call.
     *
     * @param method - protocol method.
     * @param params - validated parameters.
     * @param options - `{ tabId, timeoutMs, clientId }`.
     */
    async call(method, params = {}, options = {}) {
      if (!this.connected()) {
        throw bridgeError(
          'SERVER_NOT_READY',
          'no browser extension is connected',
          `Load the extension and paste the pairing string ${server.pairing()} into its popup.`,
        )
      }
      const timeoutMs = options.timeoutMs ?? config.timeoutMs
      return server.call(method, params, { tabId: options.tabId, timeoutMs, clientId: options.clientId })
    },

    /** Status row used by `browser_status`. */
    status() {
      const snapshot = server.status()
      return {
        engine: 'extension',
        connected: snapshot.clients.length > 0,
        port: snapshot.port,
        pairing: server.pairing(),
        protocol: snapshot.protocol,
        clients: snapshot.clients,
      }
    },
  }
}

export default { createExtensionEngine }
