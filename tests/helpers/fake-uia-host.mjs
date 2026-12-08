#!/usr/bin/env node
/**
 * Fake `scripts/uia-host.ps1`, for `tests/uia-host.test.js`.
 *
 * It speaks the same protocol — one JSON request per stdin line, one JSON
 * response per stdout line — but needs neither PowerShell nor a browser, and it
 * can be asked to do the things a real host must never do by accident: answer two
 * requests out of order, fail with a chosen code, or stay silent forever.
 *
 * Command lines (the bctl argv a request carries):
 *   ['delay', '<ms>', '<marker>']        answer after <ms>
 *   ['echo', '<marker>']                 answer with `params.text` unchanged
 *   ['fail', '<message>']                BCTL_FAILED, i.e. bctl threw
 *   ['fail-code', '<CODE>', '<message>'] that code and message verbatim
 *   ['hang']                             never answer, until the parent kills us
 *   ['browsers'] / ['tabs', spec] / ['title'] / ['url']  canned UIA rows
 *   anything else                        `{ argv }`
 *
 * Methods: `bctl` (above), `ping`, `shutdown`.
 */

import { createInterface } from 'node:readline'

/** The window every canned answer refers to. */
const WINDOW_PID = 4242
const WINDOW_HANDLE = 7

const send = (body) => process.stdout.write(`${JSON.stringify(body)}\n`)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** What bctl prints for the command lines the engine issues. */
function bctlResult(argv) {
  switch (argv[0]) {
    case 'browsers':
      return [{ pid: WINDOW_PID, handle: WINDOW_HANDLE, process: 'chrome', active: true, dialog: false, title: 'Fake window' }]
    case 'tabs':
      return [
        { index: 1, name: 'Docs', selected: true },
        { index: 2, name: 'Mail', selected: false },
      ]
    case 'title':
      return { title: 'Fake title' }
    case 'url':
      return { url: 'https://example.test/' }
    default:
      return { argv }
  }
}

createInterface({ input: process.stdin }).on('line', async (line) => {
  if (line.trim() === '') return
  let request = null
  try {
    request = JSON.parse(line)
  } catch {
    send({ id: null, ok: false, error: { code: 'BAD_REQUEST', message: 'not json', hint: '' } })
    return
  }
  const method = String(request?.method ?? '')
  if (method === 'ping') {
    send({ id: request.id, ok: true, result: { ok: true, pid: process.pid } })
    return
  }
  if (method === 'shutdown') process.exit(0)
  if (method !== 'bctl') {
    send({ id: request.id, ok: false, error: { code: 'BAD_REQUEST', message: `unknown method ${method}`, hint: '' } })
    return
  }

  const argv = Array.isArray(request.params?.argv) ? request.params.argv.map(String) : []
  if (argv[0] === 'delay') {
    const waited = Number(argv[1] ?? 0)
    // The await is the whole point: it lets a later line's reply overtake this one.
    await sleep(waited)
    send({ id: request.id, ok: true, result: { marker: argv[2] ?? null, waitedMs: waited, argv } })
    return
  }
  if (argv[0] === 'echo') {
    const text = String(request.params?.text ?? '')
    send({ id: request.id, ok: true, result: { marker: argv[1] ?? null, text, chars: text.length } })
    return
  }
  if (argv[0] === 'fail') {
    send({ id: request.id, ok: false, error: { code: 'BCTL_FAILED', message: argv[1] ?? 'failed', hint: '' } })
    return
  }
  if (argv[0] === 'fail-code') {
    send({ id: request.id, ok: false, error: { code: argv[1] ?? 'INTERNAL', message: argv[2] ?? '', hint: 'from the fake host' } })
    return
  }
  if (argv[0] === 'hang') return
  send({ id: request.id, ok: true, result: bctlResult(argv) })
})
