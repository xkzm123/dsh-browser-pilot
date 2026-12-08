/**
 * dsh-browser-pilot — agent tools for a browser that is already open.
 *
 * Architecture (v2): a loopback WebSocket server in the plugin talks to an MV3
 * extension that drives tabs through `chrome.tabs` + `chrome.scripting` and,
 * only when a method needs it, `chrome.debugger`. The Windows UI Automation
 * engine is kept as an optional fallback behind `engine: 'uia'`.
 *
 * Two rules are enforced here, not just documented:
 *   1. The server listens on 127.0.0.1 only, and an upgrade is refused unless
 *      its `Origin` is a whitelisted extension id and its `Host` is loopback.
 *   2. Teardown goes through `ctx.effect`, so a remount never leaves a socket,
 *      a timer or a port behind.
 *
 * @module dsh-browser-pilot
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import z from '@deepseek-ai/schemastery'
import { stateDir } from './guard.js'
import { bridgeError, PROTOCOL_VERSION } from './protocol.js'
import { createRouter } from './router.js'
import { loadOrCreateToken, writeToken } from './token.js'
import { registerTools } from './tools.js'
import { createWsServer } from './ws-server.js'

/** Plugin id, also the `id` used by cordis.patch.yml. */
export const name = 'dsh-browser-pilot'

/** Services this plugin needs from the host. */
export const inject = ['tools']

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_SCRIPT = path.join(PKG_ROOT, 'scripts', 'bctl.ps1')
const DEFAULT_TIMEOUT_MS = 60_000
const DEFAULT_WS_PORT = 18_765
const DEFAULT_MAX_UPLOAD = 25 * 1024 * 1024

/** Engines the plugin accepts. */
const ENGINES = ['extension', 'uia', 'auto']

/**
 * Mark a field as live-editable from the settings page.
 *
 * `volatile()` is what lets the settings runtime swap a value without remounting
 * the entry. schemastery gained it in 3.19; on an older host the field stays
 * read-only instead of crashing the module at import time.
 *
 * @param schema - the field schema.
 * @returns the same schema, marked volatile when the host supports it.
 */
function live(schema) {
  return typeof schema.volatile === 'function' ? schema.volatile() : schema
}

/** Configuration accepted from the profile patch. */
export const Config = z.object({
  /** Per-call budget in milliseconds. */
  timeoutMs: z.number().step(1).min(1000).default(DEFAULT_TIMEOUT_MS),
  /** Which engine serves a call; the settings page writes this one live. */
  engine: live(
    z
      .union([z.const('extension'), z.const('uia'), z.const('auto')])
      .default('auto')
      .description(
        'extension = MV3 extension over loopback WebSocket; ' +
          'uia = Windows UI Automation fallback (capability subset); ' +
          'auto = extension when connected, else UIA on Windows.',
      ),
  ),
  /** Loopback port the extension connects to. */
  wsPort: live(
    z
      .number()
      .step(1)
      .min(1)
      .max(65535)
      .default(DEFAULT_WS_PORT)
      .description('Port of the loopback WebSocket server. Must match the pairing string pasted into the extension.'),
  ),
  /** Extension ids allowed to open the socket. */
  allowedExtensionIds: live(
    z
      .array(z.string())
      .default([])
      .description(
        'Extension ids (the 32-character id chrome://extensions shows). Empty accepts any chrome-extension:// origin ' +
          'while the token still gates the handshake — set this to the id of your install.',
      ),
  ),
  /** Directories a file upload may read from. */
  uploadRoots: live(
    z.array(z.string()).default([]).description('Absolute directories browser_upload may read from. Empty refuses every upload.'),
  ),
  /** Ceiling for one uploaded file. */
  maxUploadBytes: live(
    z.number().step(1).min(1).default(DEFAULT_MAX_UPLOAD).description('Largest file browser_upload will hand to a page, in bytes.'),
  ),
  /** Path to bctl.ps1, for the UIA fallback. */
  scriptPath: z.string().default('').description('Path to scripts/bctl.ps1 for the UIA fallback. Empty uses the copy inside this package.'),
  /** Override the generated handshake token; the settings page rotates it. */
  token: live(
    z
      .string()
      .default('')
      .description(
        '64 hex characters. Empty generates one and persists it to ~/.dsh/browser-pilot/ws-token. ' +
          'Rotating it here disconnects every extension until the new pairing string is pasted.',
      ),
  ),
})

/**
 * Unwrap a schemastery `volatile()` reference.
 *
 * A volatile field reaches `apply()` as a frozen reference object whose value
 * the settings runtime swaps in place; the plain value sits behind `.get()`.
 */
function plainValue(value) {
  if (value === null || value === undefined) return value
  if (typeof value !== 'object') return value
  if (typeof value.get !== 'function') return value
  const keys = Object.keys(value)
  if (keys.length !== 1 || keys[0] !== 'get') return value
  try {
    return value.get()
  } catch {
    return value
  }
}

/** Coerce a string list, dropping blanks and duplicates. */
function stringList(value) {
  const list = Array.isArray(value) ? value : []
  const seen = new Set()
  const out = []
  for (const item of list) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (trimmed === '' || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

/**
 * Resolve plugin config at the boundary so direct calls behave like loader calls.
 *
 * @param config - loader-resolved or directly supplied configuration.
 * @returns complete configuration.
 */
export function resolveConfig(config = {}) {
  const timeoutMs = Number(plainValue(config?.timeoutMs) ?? DEFAULT_TIMEOUT_MS)
  const engine = plainValue(config?.engine) ?? 'auto'
  const wsPort = Number(plainValue(config?.wsPort) ?? DEFAULT_WS_PORT)
  const maxUploadBytes = Number(plainValue(config?.maxUploadBytes) ?? DEFAULT_MAX_UPLOAD)
  const scriptPath = plainValue(config?.scriptPath)
  const token = plainValue(config?.token)
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000) {
    throw new Error('dsh-browser-pilot: timeoutMs must be an integer >= 1000')
  }
  if (!ENGINES.includes(engine)) {
    throw new Error(`dsh-browser-pilot: engine must be one of ${ENGINES.join(', ')}`)
  }
  if (!Number.isInteger(wsPort) || wsPort < 1 || wsPort > 65535) {
    throw new Error('dsh-browser-pilot: wsPort must be an integer 1..65535')
  }
  if (!Number.isInteger(maxUploadBytes) || maxUploadBytes < 1) {
    throw new Error('dsh-browser-pilot: maxUploadBytes must be a positive integer')
  }
  if (typeof token === 'string' && token !== '' && !/^[0-9a-f]{64}$/.test(token)) {
    throw new Error('dsh-browser-pilot: token must be 64 hex characters, or empty to generate one')
  }
  return {
    timeoutMs,
    engine,
    wsPort,
    allowedExtensionIds: stringList(plainValue(config?.allowedExtensionIds)),
    uploadRoots: stringList(plainValue(config?.uploadRoots)),
    maxUploadBytes,
    scriptPath: typeof scriptPath === 'string' && scriptPath !== '' ? scriptPath : DEFAULT_SCRIPT,
    token: typeof token === 'string' ? token : '',
  }
}

/** Where the runtime engine choice lives, next to the token. */
function enginePath() {
  return path.join(stateDir(), 'engine.json')
}

/** Read the runtime engine override, or null when there is none. */
function readEngineOverride() {
  try {
    const value = JSON.parse(fs.readFileSync(enginePath(), 'utf8'))
    return ENGINES.includes(value?.engine) ? value.engine : null
  } catch {
    return null
  }
}

/** Persist the runtime engine choice so a restart keeps it. */
function writeEngineOverride(engine) {
  try {
    fs.mkdirSync(stateDir(), { recursive: true, mode: 0o700 })
    fs.writeFileSync(enginePath(), JSON.stringify({ engine }) + '\n', { encoding: 'utf8', mode: 0o600 })
  } catch {
    /* the switch still applies for this process */
  }
}

/**
 * Mount the plugin: start the server and register the tools inside one effect.
 *
 * @param ctx - cordis context.
 * @param config - plugin config; schema defaults applied by the loader.
 */
export async function apply(ctx, config) {
  const resolved = resolveConfig(config)
  // The runtime choice wins over the config value; the settings page writes it
  // through the server's own /engine endpoint instead of a config mutation.
  const initialEngine = readEngineOverride() ?? resolved.engine
  ctx.effect(() => {
    /** Set once the router exists; the server asks it lazily. */
    let router = null
    const token = resolved.token !== '' ? resolved.token : loadOrCreateToken()
    // The server always starts: it is the control surface the settings page
    // reads pairing and switches the engine through, even under engine:'uia'.
    const server = createWsServer(
      {
        wsPort: resolved.wsPort,
        token,
        allowedExtensionIds: resolved.allowedExtensionIds,
        requestTimeoutMs: resolved.timeoutMs,
        rotateToken: () => writeToken(),
        getEngine: () => router?.engine ?? initialEngine,
        setEngine: (next) => {
          if (!router) throw bridgeError('SERVER_NOT_READY', 'the plugin is still mounting; retry in a second')
          return router.setEngine(next)
        },
      },
      ctx,
    )
    server.ready
      .then((info) => {
        ctx.logger?.info?.(
          `dsh-browser-pilot: listening on ${info.pairing.split('#')[0]} (protocol ${PROTOCOL_VERSION}) engine=${initialEngine}`,
        )
        ctx.logger?.info?.(`dsh-browser-pilot: pairing string ${info.pairing}`)
        if (resolved.allowedExtensionIds.length === 0) {
          ctx.logger?.warn?.(
            'dsh-browser-pilot: allowedExtensionIds is empty; any chrome-extension:// origin may connect. Set it to your extension id.',
          )
        }
      })
      .catch((error) => {
        ctx.logger?.error?.(`dsh-browser-pilot: ${error?.code ?? 'ERROR'}: ${error?.message ?? error}`)
      })
    router = createRouter({
      config: resolved,
      server,
      logger: ctx.logger,
      engine: initialEngine,
      persistEngine: writeEngineOverride,
    })
    const disposers = registerTools(ctx, { router, config: resolved })
    return () => {
      for (const dispose of disposers.values()) {
        try {
          dispose()
        } catch {
          /* already gone */
        }
      }
      disposers.clear()
      try {
        router?.dispose?.()
      } catch {
        /* engines already released */
      }
      try {
        server.dispose()
      } catch {
        /* already closed */
      }
    }
  }, 'dsh-browser-pilot: browser tools')
}

/** Kept for callers that import the tool definition helper directly. */
export default { name, inject, Config, apply, resolveConfig }
