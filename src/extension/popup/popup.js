/**
 * dsh-browser-pilot — popup controller.
 *
 * Thin client: every state change goes through the service worker over
 * chrome.runtime.sendMessage, so the popup never holds state of its own.
 * No eval, no inline handlers, no remote resources.
 *
 * Every action answers visibly: a toast for the outcome, the header status line
 * for the live state, and a tag beside each section.
 *
 * The debugger permission is a *required* permission since 2.2.0: Chromium does
 * not let an extension request it at runtime (“Only permissions specified in the
 * manifest may be requested”), so the popup checks `permissions.contains` first
 * and only then falls back to a request, for browsers that do allow it optionally.
 */
;(() => {
  const POLL_MS = 1000
  const TOAST_MS = 4000

  /** @type {Record<string, any>} */
  const el = {
    dot: document.getElementById('dot'),
    status: document.getElementById('status'),
    pair: document.getElementById('pair'),
    pairState: document.getElementById('pair-state'),
    save: document.getElementById('save'),
    reconnect: document.getElementById('reconnect'),
    grant: document.getElementById('grant'),
    permState: document.getElementById('perm-state'),
    permHint: document.getElementById('perm-hint'),
    disconnect: document.getElementById('disconnect'),
    hold: document.getElementById('hold'),
    detail: document.getElementById('detail'),
    meta: document.getElementById('meta'),
    toast: document.getElementById('toast'),
  }

  let pairLoaded = false
  let pollTimer = null
  let toastTimer = null
  let grantPending = false

  function send(message) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(message, (response) => {
          const lastError = chrome.runtime.lastError
          if (lastError) {
            resolve({ ok: false, error: lastError.message })
            return
          }
          resolve(response || { ok: false, error: 'service worker returned nothing' })
        })
      } catch (e) {
        resolve({ ok: false, error: String((e && e.message) || e) })
      }
    })
  }

  /** Show one outcome line. `kind` is info | ok | warn | error. */
  function toast(text, kind = 'info', ms = TOAST_MS) {
    if (!el.toast) return
    if (toastTimer) {
      clearTimeout(toastTimer)
      toastTimer = null
    }
    el.toast.textContent = text
    el.toast.dataset.kind = kind
    el.toast.hidden = false
    if (ms > 0) {
      toastTimer = setTimeout(() => {
        toastTimer = null
        if (el.toast) el.toast.hidden = true
      }, ms)
    }
  }

  function setStatus(text, state) {
    if (el.status) el.status.textContent = text
    if (el.dot) el.dot.dataset.state = state
  }

  function setTag(node, text, state) {
    if (!node) return
    node.textContent = text
    node.dataset.state = state
  }

  function setDetail(text) {
    if (el.detail) el.detail.textContent = text || ''
  }

  function describe(status) {
    const parts = []
    if (status.sessionId) parts.push(`session ${status.sessionId.slice(0, 8)}`)
    if (Array.isArray(status.attachedTabs) && status.attachedTabs.length) parts.push(`debugger: ${status.attachedTabs.join(', ')}`)
    if (Array.isArray(status.heldTabs) && status.heldTabs.length) parts.push(`长挂: ${status.heldTabs.join(', ')}`)
    if (Number.isFinite(status.pending) && status.pending > 0) parts.push(`pending ${status.pending}`)
    if (Number.isFinite(status.backoffMs) && status.wsState !== 'open' && status.pair)
      parts.push(`重试 ${Math.round(status.backoffMs / 1000)}s`)
    // "no pairing string saved" only repeats the header status; keep the line
    // for reasons the header cannot express.
    if (status.lastError && status.lastError !== 'no pairing string saved') parts.push(status.lastError)
    return parts.join(' · ')
  }

  function render(payload) {
    if (!payload || payload.ok !== true || !payload.status) {
      setStatus('后台未响应', 'error')
      setTag(el.pairState, '未知', 'warn')
      setTag(el.permState, '未知', 'warn')
      setDetail((payload && payload.error) || 'service worker 没起来：到 edge://extensions 点一次「重新加载」')
      return
    }
    const status = payload.status
    // While the permission bubble is open, the one-second poll must not talk over
    // the "等待权限确认…" line that onGrant put there.
    if (!grantPending) {
      if (status.wsState === 'open' && status.connected) {
        setStatus('已连接', 'ok')
      } else if (status.wsState === 'open') {
        setStatus('握手中…', 'warn')
      } else if (status.wsState === 'connecting') {
        setStatus('连接中…', 'warn')
      } else if (status.pair) {
        setStatus('未连接（等待服务端）', 'idle')
      } else {
        setStatus('未配置配对串', 'idle')
      }
    }

    if (!pairLoaded && typeof status.pair === 'string' && status.pair) {
      if (el.pair && !el.pair.value) el.pair.value = status.pair
      pairLoaded = true
    }
    setTag(el.pairState, status.pair ? '已保存' : '未配置', status.pair ? 'ok' : 'idle')

    const hasDebugger = Array.isArray(status.capabilities) && status.capabilities.includes('debugger')
    setTag(el.permState, hasDebugger ? '已授权' : '未授权', hasDebugger ? 'ok' : 'warn')
    if (el.permHint) {
      el.permHint.textContent = hasDebugger
        ? '已授权：整页截图、控制台与网络错误、页面里跑 JS、文件上传可用。挂载期间标签页顶部会出现「正在调试此浏览器」横幅。'
        : '没拿到 debugger 时只能读文本、点元素、填表。它是 manifest 里的必需权限：到 edge://extensions 点一次「重新加载」就能拿到，之后整页截图、控制台、跑 JS、塞文件都可用。'
    }
    if (el.grant && !grantPending) {
      // The tag already states 已授权, so the button would only repeat itself.
      el.grant.textContent = '授权 debugger'
      el.grant.disabled = false
      el.grant.hidden = hasDebugger
    }

    if (el.hold) {
      el.hold.checked = status.holdDefault === true || (Array.isArray(status.heldTabs) && status.heldTabs.length > 0)
    }
    if (el.meta) el.meta.textContent = `protocol ${status.protocol} · ${status.client} ${status.version} · ${status.browser}`
    setDetail(describe(status))
  }

  async function refresh() {
    const payload = await send({ type: 'status' })
    render(payload)
    return payload
  }

  async function onSave() {
    const pair = el.pair ? el.pair.value.trim() : ''
    if (el.save) el.save.disabled = true
    const result = await send({ type: 'savePair', pair })
    if (el.save) el.save.disabled = false
    if (result && result.ok) {
      if (result.cleared) {
        toast('配对串已清空，扩展不会自动重连。', 'warn')
      } else {
        toast(`已保存 ${result.pair}，正在连接 ${result.host}:${result.port}…`, 'ok')
      }
      pairLoaded = true
    } else {
      const reason = (result && result.error) || '保存失败'
      toast(`保存失败：${reason}`, 'error', 8000)
    }
    await refresh()
  }

  async function onReconnect() {
    if (el.reconnect) el.reconnect.disabled = true
    setStatus('连接中…', 'warn')
    const result = await send({ type: 'reconnect' })
    if (el.reconnect) el.reconnect.disabled = false
    render(result)
    const connected = result && result.status && result.status.wsState === 'open'
    toast(connected ? '已重新建立连接。' : '重连请求已发送，正在按退避间隔重试。', connected ? 'ok' : 'info')
  }

  async function onDisconnect() {
    if (el.disconnect) el.disconnect.disabled = true
    const result = await send({ type: 'forceDisconnect' })
    if (el.disconnect) el.disconnect.disabled = false
    render(result)
    toast('已强制断开；扩展不会再自动重连，点「重连」恢复。', 'warn')
  }

  /** Whether `debugger` is already ours. A required permission makes this true. */
  async function debuggerReady() {
    try {
      return await chrome.permissions.contains({ permissions: ['debugger'] })
    } catch {
      // No permissions API on this browser: fall back to the namespace test.
      return typeof chrome.debugger !== 'undefined'
    }
  }

  async function onGrant() {
    if (grantPending) return
    grantPending = true
    const previous = el.grant ? el.grant.textContent : ''
    if (el.grant) {
      el.grant.disabled = true
      el.grant.classList.add('busy')
      el.grant.textContent = '检查权限…'
    }
    setStatus('检查权限…', 'warn')
    try {
      // Since 2.2.0 `debugger` ships as a required permission, so it is already
      // granted and the button is normally hidden. Asking for it again is exactly
      // what Chromium rejects, so check first and only ask when it is optional.
      if (await debuggerReady()) {
        await send({ type: 'capabilities' })
        toast('debugger 已随扩展一起授予（必需权限），截图 / 控制台 / 跑 JS / 上传都可用。', 'ok', 6000)
        return
      }
      if (!chrome.permissions || typeof chrome.permissions.request !== 'function') {
        toast('这个浏览器没有开放 permissions API：到 edge://extensions 重新加载扩展，并在安装确认里接受 debugger。', 'error', 9000)
        return
      }
      if (el.grant) el.grant.textContent = '等待 Edge 确认…'
      setStatus('等待权限确认…', 'warn')
      toast('Edge 会弹出权限确认，点「允许」即可。', 'info', 8000)
      const granted = await chrome.permissions.request({ permissions: ['debugger'] })
      if (granted) {
        // Let the worker re-read capabilities (and bind its debugger listeners).
        await send({ type: 'capabilities' })
        toast('debugger 已授权：截图、控制台、网络错误、跑 JS、上传现在可用。', 'ok', 6000)
      } else {
        toast('授权没有完成（你在 Edge 的确认框里点了取消）。功能保持关闭，可以再点一次。', 'warn', 8000)
      }
    } catch (e) {
      const message = String((e && e.message) || e)
      if (/only permissions specified in the manifest/i.test(message)) {
        toast(
          '这个浏览器不允许在运行时申请 debugger —— 它只能写在 manifest 的 permissions 里。用 2.2.0 或更新的扩展，然后在 edge://extensions 点一次「重新加载」。',
          'error',
          12000,
        )
      } else {
        toast(`授权失败：${message}。到 edge://extensions 点一次「重新加载」再试。`, 'error', 9000)
      }
    } finally {
      grantPending = false
      if (el.grant) {
        el.grant.classList.remove('busy')
        el.grant.textContent = previous
        el.grant.disabled = false
      }
      await refresh()
    }
  }

  async function onHold() {
    const hold = Boolean(el.hold && el.hold.checked)
    const result = await send({ type: 'setHold', hold })
    render(result)
    toast(hold ? '长挂模式已开启：不会在 30 秒空闲后自动 detach。' : '长挂模式已关闭：30 秒空闲后自动 detach。', 'info')
  }

  function bind() {
    if (el.save) el.save.addEventListener('click', () => void onSave())
    if (el.reconnect) el.reconnect.addEventListener('click', () => void onReconnect())
    if (el.disconnect) el.disconnect.addEventListener('click', () => void onDisconnect())
    if (el.grant) el.grant.addEventListener('click', () => void onGrant())
    if (el.hold) el.hold.addEventListener('change', () => void onHold())
    if (el.pair) {
      el.pair.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') void onSave()
      })
    }
    window.addEventListener('unload', () => {
      if (pollTimer) clearInterval(pollTimer)
      if (toastTimer) clearTimeout(toastTimer)
    })
  }

  bind()
  void refresh()
  pollTimer = setInterval(() => void refresh(), POLL_MS)
})()
