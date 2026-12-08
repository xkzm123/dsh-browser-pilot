/**
 * The shared secret the extension must present in its first frame.
 *
 * 32 random bytes, hex, stored under the plugin's own state directory with
 * 0600. The token is *not* accepted from the query string and never appears in
 * a URL, so it cannot end up in a proxy log; it travels only inside the
 * `hello` frame over loopback.
 *
 * @module dsh-browser-pilot/token
 */

import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { stateDir } from './guard.js'

/** Shape every token must have. */
const TOKEN_PATTERN = /^[0-9a-f]{64}$/

/** Where the token lives. */
export function tokenPath(dir = stateDir()) {
  return path.join(dir, 'ws-token')
}

/**
 * Read the persisted token, creating one on first use.
 *
 * A corrupt or truncated file is replaced rather than trusted: a half-written
 * token would make every handshake fail with no way to tell why.
 *
 * @param dir - override for tests.
 * @returns 64 hex characters.
 */
export function loadOrCreateToken(dir = stateDir()) {
  const file = tokenPath(dir)
  try {
    const existing = fs.readFileSync(file, 'utf8').trim()
    if (TOKEN_PATTERN.test(existing)) return existing
  } catch {
    /* first run, or unreadable: fall through and write a new one */
  }
  return writeToken(dir)
}

/** Generate and persist a fresh token. */
export function writeToken(dir = stateDir()) {
  const token = randomBytes(32).toString('hex')
  const file = tokenPath(dir)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(file, token + '\n', { encoding: 'utf8', mode: 0o600 })
  try {
    fs.chmodSync(file, 0o600)
  } catch {
    /* Windows ignores POSIX modes */
  }
  return token
}

export default { loadOrCreateToken, writeToken, tokenPath }
