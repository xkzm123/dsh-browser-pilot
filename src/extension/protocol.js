/**
 * The one wire protocol for both sides.
 *
 * The extension imports this file at build time (esbuild inlines it), so the
 * method table, the error catalogue and the handshake constants have exactly
 * one home. Nothing here touches the network or the filesystem, which is what
 * lets the same module run inside a service worker.
 *
 * @module dsh-browser-pilot/extension/protocol
 */

export {
  BridgeError,
  bridgeError,
  CLIENT_NAME,
  CLOSE_CODES,
  DEFAULT_REQUEST_TIMEOUT_MS,
  ERROR_CODES,
  HANDSHAKE_TIMEOUT_MS,
  isMethod,
  isWriteMethod,
  MAX_FRAME_BYTES,
  METHOD_NAMES,
  METHODS,
  PROTOCOL_VERSION,
  SERVER_VERSION,
  SOFT_RESULT_BYTES,
  validateParams,
} from '../../lib/protocol.js'
