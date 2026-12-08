/**
 * Screenshot capture and the resize step that keeps it under the ceiling.
 *
 * Viewport shots go through `captureVisibleTab` when the tab is active (its
 * pixels are the ones on screen) and through CDP otherwise; full-page shots are
 * always CDP with `captureBeyondViewport`. Either path retries once after a
 * detached session and reports which path produced the bytes.
 *
 * @module dsh-browser-pilot/extension/screenshot
 */

import { cdp, ensureDebugger, withReattach } from './cdp.js'
import { assertInjectable, getTab } from './tabs.js'
import { bridgeError } from './util.js'
export async function captureViewport(tabId, format, quality) {
  const tab = await getTab(tabId)
  if (!tab) throw bridgeError('TAB_NOT_FOUND', `no tab with id ${tabId}`, 'Run tabs.list to pick a live tabId.')
  await assertInjectable(tabId)

  let captureError = null
  if (tab.active === true) {
    try {
      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format, quality })
      if (typeof dataUrl === 'string' && dataUrl.includes(',')) {
        return { dataUrl, via: 'captureVisibleTab', bytes: dataUrlBytes(dataUrl) }
      }
      captureError = bridgeError(
        'INTERNAL',
        'captureVisibleTab returned no image data',
        'Activate the tab and retry, or use fullPage:true.',
      )
    } catch (e) {
      // A minimized window, a fullscreen video or a closed window can refuse.
      captureError = bridgeError(
        'INTERNAL',
        `captureVisibleTab failed: ${String((e && e.message) || e)}`,
        'Activate the tab and retry, or use fullPage:true (CDP).',
      )
    }
  }

  // CDP never needs focus, so it covers the inactive-tab case.
  try {
    return await withReattach(tabId, async () => {
      await ensureDebugger(tabId)
      try {
        await cdp(tabId, 'Page.enable', {})
      } catch {
        /* captureScreenshot works without Page.enable on most builds */
      }
      const shot = await cdp(tabId, 'Page.captureScreenshot', { format, quality, fromSurface: true })
      const data = shot && typeof shot.data === 'string' ? shot.data : ''
      if (!data) {
        throw (
          captureError || bridgeError('INTERNAL', 'Page.captureScreenshot returned no data', 'Retry once; if it repeats, reload the tab.')
        )
      }
      return { dataUrl: `data:image/${format};base64,${data}`, via: 'cdp', bytes: Math.round((data.length * 3) / 4) }
    })
  } catch (e) {
    if (e && e.code === 'CDP_DISABLED') {
      throw bridgeError(
        'CDP_DISABLED',
        e.message,
        tab.active === true
          ? 'Grant the debugger permission in the extension popup, then retry.'
          : 'Activate the tab (tabs.activate) so captureVisibleTab can see it, or grant the debugger permission in the popup.',
      )
    }
    if (captureError) throw captureError
    throw e
  }
}

export async function captureFullPage(tabId, format, quality) {
  await assertInjectable(tabId)
  await ensureDebugger(tabId)
  return withReattach(tabId, async () => {
    try {
      await cdp(tabId, 'Page.enable', {})
    } catch {
      /* ignore */
    }
    const shot = await cdp(tabId, 'Page.captureScreenshot', {
      format,
      quality,
      captureBeyondViewport: true,
      fromSurface: true,
    })
    const data = shot && typeof shot.data === 'string' ? shot.data : ''
    if (!data) throw bridgeError('INTERNAL', 'Page.captureScreenshot returned no data', 'Retry once; if it repeats, reload the tab.')
    return { dataUrl: `data:image/${format};base64,${data}`, via: 'cdp-fullpage', bytes: Math.round((data.length * 3) / 4) }
  })
}

export function dataUrlBytes(dataUrl) {
  const comma = String(dataUrl || '').indexOf(',')
  if (comma < 0) return 0
  return Math.round(((dataUrl.length - comma - 1) * 3) / 4)
}

/** base64 → bytes without spreading a multi-megabyte array into String.fromCharCode. */
export function dataUrlToBytes(dataUrl) {
  const text = String(dataUrl || '')
  const comma = text.indexOf(',')
  if (comma < 0) throw new Error('data URL has no payload')
  const binary = atob(text.slice(comma + 1))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/** bytes → base64, chunked so an 8 MB screenshot does not blow the argument limit. */
export function bytesToBase64(bytes) {
  const chunk = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

/**
 * Downscale a captured image so its longest edge is at most `maxEdge`.
 *
 * UNVERIFIED: Q6 — OffscreenCanvas resize in an MV3 service worker. createImageBitmap
 * and OffscreenCanvas.convertToBlob are worker-scoped APIs, but a decode/encode that
 * fails on some build must never fail the call: the original data URL is returned
 * with a note instead.
 *
 * @param shot - `{ dataUrl, via, bytes }` from captureViewport/captureFullPage.
 * @returns `{ dataUrl, via, bytes, width, height, scaled, note? }`.
 */
export async function applyMaxEdge(shot, maxEdge, format, quality) {
  const measured = imageSize(shot.dataUrl)
  const width = measured.width || 0
  const height = measured.height || 0
  const longest = Math.max(width, height)

  if (!Number.isFinite(maxEdge) || maxEdge <= 0) return { ...shot, width, height, scaled: false }
  if (longest === 0) {
    return { ...shot, width, height, scaled: false, note: 'maxEdge not applied: could not read the image size' }
  }
  if (longest <= maxEdge) return { ...shot, width, height, scaled: false }

  const ratio = maxEdge / longest
  const targetW = Math.max(1, Math.round(width * ratio))
  const targetH = Math.max(1, Math.round(height * ratio))
  let bitmap = null
  try {
    const source = new Blob([dataUrlToBytes(shot.dataUrl)], { type: `image/${format}` })
    bitmap = await createImageBitmap(source)
    const canvas = new OffscreenCanvas(targetW, targetH)
    const context2d = canvas.getContext('2d')
    if (!context2d) throw new Error('OffscreenCanvas has no 2d context')
    context2d.drawImage(bitmap, 0, 0, targetW, targetH)
    const blob = await canvas.convertToBlob({
      type: `image/${format}`,
      quality: Math.min(1, Math.max(0.01, quality / 100)),
    })
    const bytes = new Uint8Array(await blob.arrayBuffer())
    if (!bytes.length) throw new Error('convertToBlob produced no bytes')
    const mime = typeof blob.type === 'string' && blob.type ? blob.type : `image/${format}`
    return {
      dataUrl: `data:${mime};base64,${bytesToBase64(bytes)}`,
      via: shot.via,
      bytes: bytes.length,
      width: targetW,
      height: targetH,
      scaled: true,
    }
  } catch (e) {
    return {
      ...shot,
      width,
      height,
      scaled: false,
      note: `maxEdge not applied: ${String((e && e.message) || e)}`,
    }
  } finally {
    if (bitmap && typeof bitmap.close === 'function') {
      try {
        bitmap.close()
      } catch {
        /* closing is best effort */
      }
    }
  }
}

/** Minimal PNG/JPEG header reader; no image decoding, no dependency. */
export function imageSize(dataUrl) {
  const text = String(dataUrl || '')
  const comma = text.indexOf(',')
  if (comma < 0) return { width: 0, height: 0 }
  const head = text.slice(comma + 1, comma + 1 + 96 * 1024)
  let bytes
  try {
    const binary = atob(head)
    bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  } catch {
    return { width: 0, height: 0 }
  }
  // PNG: IHDR width/height are big-endian at offsets 16 and 20.
  if (bytes.length > 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const width = ((bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19]) >>> 0
    const height = ((bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23]) >>> 0
    return { width, height }
  }
  // JPEG: walk the marker chain to the first SOFn frame header.
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1
        continue
      }
      const marker = bytes[offset + 1]
      const length = (bytes[offset + 2] << 8) | bytes[offset + 3]
      const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
      if (isSof) {
        const height = (bytes[offset + 5] << 8) | bytes[offset + 6]
        const width = (bytes[offset + 7] << 8) | bytes[offset + 8]
        return { width, height }
      }
      if (length <= 0) break
      offset += 2 + length
    }
  }
  return { width: 0, height: 0 }
}
