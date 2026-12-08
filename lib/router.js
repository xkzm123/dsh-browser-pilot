/**
 * Engine router — one call path, two engines.
 *
 * `engine: 'extension'` drives the MV3 extension over the loopback socket,
 * `'uia'` drives the Windows accessibility tree through `scripts/bctl.ps1`, and
 * `'auto'` prefers the extension and falls back to UIA on Windows.
 *
 * The router is also where the guard runs: every call passes through
 * `guardRequest` before a frame is sent, so no tool can skip a rule by calling
 * the engine directly.
 *
 * @module dsh-browser-pilot/router
 */

import { createExtensionEngine } from './engine/extension.js'
import { createUiaEngine } from './engine/uia.js'
import { guardRequest } from './guard.js'
import { assertEngineSupport, bridgeError } from './protocol.js'

/**
 * Build the router.
 *
 * @param options - `{ config, server, logger }`.
 */
export function createRouter(options) {
  const { config, server, logger, persistEngine } = options
  // The engine can be switched at runtime through the settings page; the
  // config value is only the bootstrap default.
  let currentEngine = options.engine ?? config.engine
  const extension = server ? createExtensionEngine(server, config) : null
  const uia = process.platform === 'win32' && config.scriptPath ? createUiaEngine(config) : null
  /** Which engine served the last call; the tools mention it when it was a fallback. */
  let last = null

  /** Pick the engine for the next call. */
  function pick() {
    if (currentEngine === 'extension') {
      if (!extension) throw bridgeError('ENGINE_UNSUPPORTED', 'the extension engine is not configured')
      return extension
    }
    if (currentEngine === 'uia') {
      if (!uia) throw bridgeError('ENGINE_UNSUPPORTED', 'the UIA engine needs Windows and scripts/bctl.ps1', "Set engine:'extension'.")
      return uia
    }
    if (extension?.connected()) return extension
    if (uia) return uia
    throw bridgeError(
      'SERVER_NOT_READY',
      'no extension is connected and the UIA fallback is unavailable on this platform',
      'Load the browser extension and paste the pairing string.',
    )
  }

  /**
   * Run one RPC method.
   *
   * @param method - protocol method.
   * @param params - parameters.
   * @param options - `{ tabId, timeoutMs, signal, url, allowSensitive, allowCdp, cdpAllowed }`.
   */
  async function call(method, params = {}, options = {}) {
    const engine = pick()
    assertEngineSupport(engine.name, method)
    guardRequest(method, params, {
      url: options.url,
      tabId: options.tabId,
      allowSensitive: options.allowSensitive,
      allowCdp: options.allowCdp,
      cdpAllowed: options.cdpAllowed ?? (engine.name === 'extension' ? extension.cdpAvailable() : false),
    })
    try {
      const result = await engine.call(method, params, {
        tabId: options.tabId,
        timeoutMs: options.timeoutMs,
        signal: options.signal,
        clientId: options.clientId,
      })
      last = engine.name
      return result
    } catch (error) {
      if (error?.code) throw error
      logger?.debug?.(`dsh-browser-pilot: ${method} failed: ${error?.message ?? error}`)
      throw bridgeError('INTERNAL', String(error?.message ?? error))
    }
  }

  return {
    call,
    /**
     * Release whatever the engines hold.
     *
     * The UIA engine keeps a PowerShell host alive between calls, and a remount
     * must not leave it running; the extension engine owns no process (the
     * socket belongs to the server, which disposes itself).
     */
    dispose() {
      try {
        uia?.dispose?.()
      } catch {
        /* already gone */
      }
    },
    /** Which engine answered last. */
    get lastEngine() {
      return last
    },
    /** True when the last call went through the UIA fallback. */
    get usedFallback() {
      return last === 'uia' && currentEngine === 'auto'
    },
    /** The engine the next call will use. */
    get engine() {
      return currentEngine
    },
    /**
     * Switch the engine for subsequent calls.
     *
     * @param next - 'extension' | 'uia' | 'auto'.
     * @returns the engine now in force.
     */
    setEngine(next) {
      if (!['extension', 'uia', 'auto'].includes(next)) {
        throw bridgeError('BAD_REQUEST', `unknown engine '${next}'`, "Use 'extension', 'uia' or 'auto'.")
      }
      currentEngine = next
      try {
        persistEngine?.(next)
      } catch {
        /* the switch still applies */
      }
      return currentEngine
    },
    /** Status for `browser_status`. */
    status() {
      const engine = currentEngine
      const ext = extension?.status() ?? null
      const acc = uia ? { engine: 'uia', available: true, platform: process.platform } : { engine: 'uia', available: false }
      // `active` says which engine the next call would use, not which one is
      // healthy: under engine:'extension' that is the extension even while it is
      // disconnected, and `connected` is what reports the problem.
      const active =
        engine === 'uia'
          ? uia
            ? 'uia'
            : 'none'
          : engine === 'extension'
            ? 'extension'
            : extension?.connected()
              ? 'extension'
              : uia
                ? 'uia'
                : 'none'
      return { configured: engine, active, extension: ext, uia: acc }
    },
  }
}

export default { createRouter }
