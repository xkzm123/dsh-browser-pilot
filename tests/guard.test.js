/**
 * Guard tests: restricted pages, credential reads, arbitrary JS, upload paths.
 *
 * The upload cases build a real temporary tree, because the interesting failure
 * — a symlink inside an allowed root that points outside it — only exists on a
 * filesystem.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import {
  adoptLegacyStateDir,
  assertNavigable,
  assertScriptable,
  auditUpload,
  checkUploadPath,
  classifyUrl,
  guardRequest,
  isCdpMethod,
  isScriptableUrl,
  isSensitiveMethod,
} from '../lib/guard.js'

/** Scratch tree: root/inside.txt, root/skip/secret.env, outside.txt */
let tmp
let root
let outside

before(() => {
  // Deliberately not os.tmpdir(): on Windows that path contains `AppData`,
  // which the guard treats as a sensitive segment, and every upload case would
  // fail for the wrong reason.
  tmp = fs.mkdtempSync(path.join(process.cwd(), '.guard-test-'))
  root = path.join(tmp, 'uploads')
  outside = path.join(tmp, 'outside')
  fs.mkdirSync(root, { recursive: true })
  fs.mkdirSync(outside, { recursive: true })
  fs.writeFileSync(path.join(root, 'inside.txt'), 'hello')
  fs.writeFileSync(path.join(root, 'big.bin'), Buffer.alloc(2048))
  fs.mkdirSync(path.join(root, 'keys'), { recursive: true })
  fs.writeFileSync(path.join(root, 'keys', 'id_rsa.pem'), 'private')
  fs.writeFileSync(path.join(outside, 'escape.txt'), 'outside')
})

after(() => {
  try {
    fs.rmSync(tmp, { recursive: true, force: true })
  } catch {
    /* best effort */
  }
})

describe('classifyUrl', () => {
  it('accepts ordinary web pages', () => {
    assert.equal(classifyUrl('https://example.com/a?b=1').ok, true)
    assert.equal(classifyUrl('http://127.0.0.1:12535/').ok, true)
  })

  it('refuses browser-internal pages', () => {
    for (const url of [
      'chrome://settings',
      'edge://flags',
      'about:blank',
      'chrome-extension://abc/popup.html',
      'view-source:https://a.com',
    ]) {
      const verdict = classifyUrl(url)
      assert.equal(verdict.ok, false, url)
      assert.equal(verdict.kind, 'restricted', url)
    }
  })

  it('refuses the extension stores', () => {
    assert.equal(classifyUrl('https://chromewebstore.google.com/detail/x').ok, false)
    assert.equal(classifyUrl('https://chrome.google.com/webstore/category/extensions').ok, false)
    assert.equal(classifyUrl('https://microsoftedge.microsoft.com/addons/detail/x').ok, false)
  })

  it('refuses things that are not URLs at all', () => {
    assert.equal(classifyUrl('').ok, false)
    assert.equal(classifyUrl('not a url').ok, false)
  })

  it('exposes the boolean form', () => {
    assert.equal(isScriptableUrl('https://example.com'), true)
    assert.equal(isScriptableUrl('chrome://settings'), false)
  })
})

describe('navigation', () => {
  it('normalises an allowed URL', () => {
    assert.equal(assertNavigable('https://example.com/x'), 'https://example.com/x')
  })

  it('refuses file:// and javascript:', () => {
    for (const url of ['file:///C:/Windows/win.ini', 'javascript:alert(1)', 'data:text/html,hi']) {
      assert.throws(
        () => assertNavigable(url),
        (error) => error.code === 'GUARD_BLOCKED',
        url,
      )
    }
  })

  it('refuses a relative URL with an actionable hint', () => {
    assert.throws(
      () => assertNavigable('/search?q=1'),
      (error) => {
        assert.equal(error.code, 'GUARD_BLOCKED')
        assert.match(error.hint, /http/)
        return true
      },
    )
  })

  it('refuses a page-level call on a restricted tab', () => {
    assert.throws(
      () => assertScriptable('chrome://settings'),
      (error) => error.code === 'UNSUPPORTED_PAGE',
    )
    assert.doesNotThrow(() => assertScriptable('https://example.com'))
  })
})

describe('guardRequest', () => {
  it('requires allowSensitive for cookies and storage', () => {
    assert.throws(
      () => guardRequest('page.cookies', {}),
      (error) => error.code === 'GUARD_BLOCKED',
    )
    assert.throws(
      () => guardRequest('page.storage', {}),
      (error) => error.code === 'GUARD_BLOCKED',
    )
    assert.equal(guardRequest('page.cookies', {}, { allowSensitive: true }), true)
  })

  it('requires allowCdp for page.runJs', () => {
    assert.throws(
      () => guardRequest('page.runJs', { code: '1' }),
      (error) => {
        assert.equal(error.code, 'GUARD_BLOCKED')
        assert.match(error.message, /allowCdp/)
        return true
      },
    )
    assert.equal(guardRequest('page.runJs', { code: '1' }, { allowCdp: true }), true)
  })

  it('refuses CDP work when the permission was not granted', () => {
    assert.throws(
      () => guardRequest('page.screenshot', { fullPage: true }, { cdpAllowed: false }),
      (error) => error.code === 'CDP_DISABLED',
    )
  })

  it('refuses a page call against a restricted URL', () => {
    assert.throws(
      () => guardRequest('page.text', {}, { url: 'edge://settings' }),
      (error) => error.code === 'UNSUPPORTED_PAGE',
    )
  })

  it('lets an ordinary read through', () => {
    assert.equal(guardRequest('page.text', {}, { url: 'https://example.com' }), true)
  })

  it('classifies methods for the tool descriptions', () => {
    assert.equal(isSensitiveMethod('page.cookies'), true)
    assert.equal(isSensitiveMethod('page.text'), false)
    assert.equal(isCdpMethod('page.runJs'), true)
    assert.equal(isCdpMethod('page.text'), false)
  })
})

describe('checkUploadPath', () => {
  const cfg = () => ({ uploadRoots: [root], maxUploadBytes: 1024 })

  it('denies everything when no root is configured', () => {
    const verdict = checkUploadPath(path.join(root, 'inside.txt'), { uploadRoots: [] })
    assert.equal(verdict.ok, false)
    assert.match(verdict.reason, /uploadRoots/)
  })

  it('allows a regular file inside the root', () => {
    const verdict = checkUploadPath(path.join(root, 'inside.txt'), cfg())
    assert.equal(verdict.ok, true)
    assert.equal(verdict.size, 5)
  })

  it('denies a file outside the root', () => {
    const verdict = checkUploadPath(path.join(outside, 'escape.txt'), cfg())
    assert.equal(verdict.ok, false)
    assert.match(verdict.reason, /outside/)
  })

  it('denies a sensitive extension even inside the root', () => {
    const verdict = checkUploadPath(path.join(root, 'keys', 'id_rsa.pem'), cfg())
    assert.equal(verdict.ok, false)
    assert.match(verdict.reason, /sensitive file type/)
  })

  it('denies a sensitive directory even when it is the root', () => {
    const sshDir = path.join(tmp, '.ssh')
    fs.mkdirSync(sshDir, { recursive: true })
    fs.writeFileSync(path.join(sshDir, 'known_hosts'), 'x')
    const verdict = checkUploadPath(path.join(sshDir, 'known_hosts'), { uploadRoots: [tmp] })
    assert.equal(verdict.ok, false)
    assert.match(verdict.reason, /sensitive directory/)
  })

  it('denies a missing file', () => {
    const verdict = checkUploadPath(path.join(root, 'nope.txt'), cfg())
    assert.equal(verdict.ok, false)
    assert.match(verdict.reason, /does not exist/)
  })

  it('denies a file above the size ceiling', () => {
    const verdict = checkUploadPath(path.join(root, 'big.bin'), cfg())
    assert.equal(verdict.ok, false)
    assert.match(verdict.reason, /larger than/)
  })

  it('denies a directory', () => {
    const verdict = checkUploadPath(path.join(root, 'keys'), { uploadRoots: [root], maxUploadBytes: 10_000 })
    assert.equal(verdict.ok, false)
    assert.match(verdict.reason, /not a regular file/)
  })

  it('denies a symlink that escapes the root', (t) => {
    const link = path.join(root, 'escape-link.txt')
    try {
      fs.symlinkSync(path.join(outside, 'escape.txt'), link)
    } catch {
      t.skip('this Windows account cannot create symlinks')
      return
    }
    const verdict = checkUploadPath(link, cfg())
    assert.equal(verdict.ok, false)
    assert.match(verdict.reason, /outside/)
  })
})

describe('audit log', () => {
  it('appends one JSON line per attempt', () => {
    const dir = path.join(tmp, 'audit')
    auditUpload({ tabId: 3, path: 'C:/x/a.txt', verdict: 'deny', reason: 'outside' }, dir)
    auditUpload({ tabId: 4, path: 'C:/x/b.txt', verdict: 'allow', reason: '' }, dir)
    const lines = fs.readFileSync(path.join(dir, 'audit.log'), 'utf8').trim().split('\n')
    assert.equal(lines.length, 2)
    const first = JSON.parse(lines[0])
    assert.equal(first.action, 'upload')
    assert.equal(first.tabId, 3)
    assert.ok(typeof first.ts === 'string')
  })

  it('never throws when the directory cannot be written', () => {
    assert.doesNotThrow(() => auditUpload({ tabId: 1 }, path.join(tmp, 'inside.txt', 'nope')))
  })
})

describe('legacy state directory', () => {
  it('adopts the token and the engine choice from the pre-rename directory', () => {
    const legacy = fs.mkdtempSync(path.join(os.tmpdir(), 'pilot-legacy-'))
    const target = path.join(legacy, 'new')
    fs.writeFileSync(path.join(legacy, 'ws-token'), 'a'.repeat(64) + '\n')
    fs.writeFileSync(path.join(legacy, 'engine.json'), '{"engine":"uia"}\n')

    assert.equal(adoptLegacyStateDir(target, legacy), true)
    // The pairing string the user already pasted into the extension keeps working
    // only because the secret itself is carried over, not regenerated.
    assert.equal(fs.readFileSync(path.join(target, 'ws-token'), 'utf8').trim(), 'a'.repeat(64))
    assert.equal(fs.readFileSync(path.join(target, 'engine.json'), 'utf8').trim(), '{"engine":"uia"}')
  })

  it('never overwrites a token that already exists in the new directory', () => {
    const legacy = fs.mkdtempSync(path.join(os.tmpdir(), 'pilot-legacy-'))
    const target = path.join(legacy, 'new')
    fs.mkdirSync(target, { recursive: true })
    fs.writeFileSync(path.join(legacy, 'ws-token'), 'b'.repeat(64) + '\n')
    fs.writeFileSync(path.join(target, 'ws-token'), 'c'.repeat(64) + '\n')

    assert.equal(adoptLegacyStateDir(target, legacy), false)
    assert.equal(fs.readFileSync(path.join(target, 'ws-token'), 'utf8').trim(), 'c'.repeat(64))
  })

  it('reports nothing to adopt when the old directory is absent', () => {
    const target = fs.mkdtempSync(path.join(os.tmpdir(), 'pilot-empty-'))
    assert.equal(adoptLegacyStateDir(path.join(target, 'state'), path.join(target, 'missing')), false)
  })
})
