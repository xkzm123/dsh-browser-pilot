/**
 * Token persistence: generated once, reused, rotated on demand.
 *
 * The token is the only thing standing between a local web page and the
 * browser, so its file handling is worth its own test.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { loadOrCreateToken, tokenPath, writeToken } from '../lib/token.js'

let dir

before(() => {
  dir = fs.mkdtempSync(path.join(process.cwd(), '.token-test-'))
})

after(() => {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch {
    /* best effort */
  }
})

describe('token file', () => {
  it('creates a 64-hex token on first use', () => {
    const token = loadOrCreateToken(dir)
    assert.match(token, /^[0-9a-f]{64}$/)
    assert.equal(fs.readFileSync(tokenPath(dir), 'utf8').trim(), token)
  })

  it('reuses the persisted token', () => {
    const first = loadOrCreateToken(dir)
    const second = loadOrCreateToken(dir)
    assert.equal(first, second)
  })

  it('rotates to a different value', () => {
    const before = loadOrCreateToken(dir)
    const next = writeToken(dir)
    assert.notEqual(before, next)
    assert.equal(loadOrCreateToken(dir), next)
  })

  it('replaces a corrupt file instead of trusting it', () => {
    fs.writeFileSync(tokenPath(dir), 'not-a-token')
    const token = loadOrCreateToken(dir)
    assert.match(token, /^[0-9a-f]{64}$/)
  })
})
