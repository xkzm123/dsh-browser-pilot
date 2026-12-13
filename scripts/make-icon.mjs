#!/usr/bin/env node
/**
 * Render `assets/icon-180.png` from `references/icon-source.svg`.
 *
 * The plugin market wants a GitHub-hosted raster tile (png/jpg/jpeg/webp, no
 * vectors) shown at ~96px on a card, so 180px covers a 2x display. The source
 * SVG is a monochrome mark on a transparent background; rendered straight it
 * disappears on a dark storefront card, so it is composited on white with
 * breathing room instead.
 *
 * Usage: node scripts/make-icon.mjs [--size 180] [--out assets/icon-180.png]
 */

import fs from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE = path.join(ROOT, 'references', 'icon-source.svg')

const argv = process.argv.slice(2)
const flag = (name, fallback) => {
  const i = argv.indexOf(`--${name}`)
  return i === -1 ? fallback : argv[i + 1]
}

const size = Number(flag('size', '180'))
const out = path.resolve(ROOT, flag('out', path.join('assets', 'icon-180.png')))

if (!Number.isInteger(size) || size < 64 || size > 1024) {
  throw new Error(`--size must be an integer between 64 and 1024, got ${flag('size', '180')}`)
}

const svg = await fs.readFile(SOURCE, 'utf8')
const dataUrl = `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`
const mark = Math.round(size * 0.84)
const pad = Math.round((size - mark) / 2)

const html = `<!doctype html>
<html><head><meta charset="utf-8"><style>
  html, body { margin: 0; padding: 0; background: #ffffff; }
  .tile { width: ${size}px; height: ${size}px; background: #ffffff; display: grid; place-items: center; }
  img { width: ${mark}px; height: ${mark}px; display: block; margin: ${pad}px; }
</style></head>
<body><div class="tile"><img src="${dataUrl}" alt=""></div></body></html>`

const { chromium } = await import('playwright')

// The bundled headless shell is only present after `npx playwright install`, so
// fall back to whatever Chromium-family browser this machine already has.
const channels = flag('channel', '') ? [flag('channel', '')] : ['msedge', 'chrome', '']
let browser
for (const channel of channels) {
  try {
    browser = await chromium.launch(channel ? { channel } : {})
    break
  } catch (error) {
    if (channel === channels.at(-1)) throw error
  }
}

try {
  const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 })
  await page.setContent(html, { waitUntil: 'load' })
  await fs.mkdir(path.dirname(out), { recursive: true })
  await page.locator('.tile').screenshot({ path: out, type: 'png', omitBackground: false })
} finally {
  await browser.close()
}

const bytes = await fs.readFile(out)
const width = bytes.readUInt32BE(16)
const height = bytes.readUInt32BE(20)
if (width !== size || height !== size) {
  throw new Error(`expected a ${size}x${size} png, got ${width}x${height}`)
}
console.log(`make-icon: ${path.relative(ROOT, out)} ${width}x${height} ${bytes.length} bytes`)
