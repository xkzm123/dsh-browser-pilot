# 排障（按错误码）

每个失败都带一个稳定的 `code`（`lib/protocol.js` 的 `ERROR_CODES`）和 `retryable`。先看码，再看消息，最后看 `hint`——`hint` 是唯一能直接照做的那部分。

**动手前先做这三件事**，八成的问题在这一步就定位了：

1. `browser_status` —— 引擎、扩展是否连上、配对串、协议版本、每个客户端的 `capabilities`。
2. 扩展弹窗 —— 状态是"已连接"还是"未连接（等待服务端）"；`debugger 权限` 是「已授权」（2.2.0 起正常如此）还是「未授权」。
3. 插件日志 —— 启动时的 `listening on 127.0.0.1:18765` 与 `pairing string …`，以及 `refused upgrade host=… origin=…`、`PORT_IN_USE` 这类行。

`retryable: true` 的码换参数再试一次有意义；`retryable: false` 的码原样重试只会再失败一次。

| 码 | 一句话 | 重试 |
|---|---|---|
| [`SERVER_NOT_READY`](#server_not_ready) | 服务端在，扩展没连上 | 是 |
| [`PROTOCOL_MISMATCH`](#protocol_mismatch) | 两端协议版本不一致 | 否 |
| [`PORT_IN_USE`](#port_in_use) | 端口被占，服务端起不来 | 否 |
| [`CDP_DISABLED`](#cdp_disabled) | 扩展版本低于 2.2.0（debugger 还没成必需权限），或没带 allowCdp | 否 |
| [`DEBUGGER_ALREADY_ATTACHED`](#debugger_already_attached) | 被 DevTools 或别的扩展占用 | 否 |
| [`DEBUGGER_ATTACH_FAILED`](#debugger_attach_failed) | attach 失败（其它原因） | 是 |
| [`UNSUPPORTED_PAGE`](#unsupported_page) | 这个页面注入不进去 | 否 |
| [`TAB_DISCARDED`](#tab_discarded) | 标签页被内存回收了 | 是 |
| [`ELEMENT_NOT_FOUND`](#element_not_found) | 选择器 / 文本 / ref 没命中 | 是 |
| [`ELEMENT_NOT_VISIBLE`](#element_not_visible) | 命中但不可见 | 是 |
| [`ELEMENT_NOT_INTERACTABLE`](#element_not_interactable) | 命中但点不了 | 是 |
| [`FRAME_MISSING`](#frame_missing) | 页面里的注入层没了（导航/上下文失效） | 是 |
| [`PERMISSION_DENIED`](#permission_denied) | 缺 host 权限，或页面禁了存储 | 否 |
| [`GUARD_BLOCKED`](#guard_blocked) | 被 guard.js 拦下 | 否 |
| [`UPLOAD_DENIED`](#upload_denied) | 上传路径不在白名单 | 否 |
| [`PAYLOAD_TOO_LARGE`](#payload_too_large) | 结果超过 8 MB | 是 |
| [`CDP_DETACHED`](#cdp_detached) | CDP 会话在命令中途被撕掉（导航/冻结/DevTools） | 是 |
| [`CDP_TIMEOUT`](#cdp_timeout) | 单条 CDP 命令 12 秒没有回调 | 是 |
| [`TIMEOUT`](#timeout) | 超过 timeoutMs | 是 |
| [`BAD_REQUEST`](#bad_request) | 方法或参数不合法 | 否 |
| [`INTERNAL`](#internal) | 未分类的内部错误 | 否 |
| [`TAB_NOT_FOUND`](#tab_not_found) | tabId 不存在 | 否 |
| [`TAB_NOT_SPECIFIED`](#tab_not_specified) | 没传 tabId 也推不出默认目标 | 否 |
| [`ENGINE_UNSUPPORTED`](#engine_unsupported) | 当前引擎没有这个能力 | 否 |

## 症状自查（2.2.1 / 2.2.2 修掉的坑）

| 症状 | 原因 | 修好于 |
|---|---|---|
| `opened https://… in tab ?` | 扩展原样返回 `chrome.tabs.Tab`（字段是 `id`），客户端读 `tabId`；新标签也不会成为默认目标 | 2.2.1 |
| `navigated to <上一页>` + 旧标题 | `page.navigate` 用 `readyState` 判新导航，读到的是还没被替换掉的旧文档 | 2.2.1 |
| `tabs.close` 关掉了别的标签 | handler 只认 envelope 的 `tabId`，`params.tabId` 被静默忽略，回退到"记住的标签" | 2.2.1 |
| `browser_batch` 只有 `ok/FAIL`、没有 payload | 每步的 `result` 被丢掉，`debugger.status` 这类没有专用工具的方法因此不可观测 | 2.2.1 |
| 截图报裸 `ENOENT` | 目标父目录不存在；现在会自动建目录，写失败报 `BAD_REQUEST: cannot write …` | 2.2.1 |
| `INTERNAL: no Document node found` | `uia` 引擎把扩展的 tabId 当索引用；现在报 `TAB_NOT_FOUND` 并提示索引范围 | 2.2.1 |
| 截图偶发 `INTERNAL: Page.captureScreenshot: Detached while handling command` | 页面导航或被冻结时 CDP 会话被撕掉；2.2.2 起自动忘掉旧 attach 并重试 3 次，仍失败报 `CDP_DETACHED` | 2.2.2 |
| 截图之后整通调用卡满 60 秒才超时 | CDP 命令没有回调；2.2.2 起单条命令 12 秒必失败，截图工具自身 45 秒上限 | 2.2.2 |
| 写出的 `.png` 打不开、魔数是 `ffd8ff` | `fullPage` 默认 JPEG 却沿用了 `.png` 名字；2.2.2 起格式跟后缀走，显式 `format` 会同步改后缀 | 2.2.2 |
| `engine:uia` 下 `browser_tabs` 列出几十项 `第 N 页` | 页面内的分页器也是 `TabItem`；2.2.2 起只保留挂在标签栏容器下的项 | 2.2.2 |
| `engine:uia` 下列表给了 20 项，读取却说 `only reach tabs 1..9` | 上限写死 9；2.2.2 起上限取实际标签数（仍被 CTRL+n 的 9 截断） | 2.2.2 |
| 被拒的 `browser_run_js` / `cookies` 在 `audit.log` 里查不到 | 审计只覆盖 upload；2.2.2 起三道闸门的拒绝都留痕 | 2.2.2 |
| `browser_page_info` 报 `viewport: 0x0` | 布局未完成时 `innerWidth` 为 0；2.2.2 起等 60ms 复读一次 | 2.2.2 |

**装的是不是 2.2.2**：`node -p "require(process.env.USERPROFILE+'/.dsh/profiles/desktop/node_modules/dsh-browser-pilot/package.json').version"`。再看一次被拒的上传是否写进 `~/.dsh/browser-pilot/audit.log`——写进 `~/.dsh/browser-bridge/` 说明跑的还是 2.0.0（旧包名、旧状态目录），此时测出来的现象不归属 2.2.2。扩展侧版本看 `browser_status` 的 client 行（`edge/2.2.2`），两边不一致时整轮结论作废。

另有两节不属于任何错误码，但现场最常见：[横幅一直闪](#横幅一直闪)、[第二个浏览器配置](#第二个浏览器配置)。

还有两节是**插件自身**的故障，不走协议：[设置页的按钮全部 Failed to fetch](#设置页的按钮全部-failed-to-fetch)、[扩展弹窗一直「后台未响应」或「未连接」](#扩展弹窗一直后台未响应或未连接)。

---

## 设置页的按钮全部 Failed to fetch

**现象**：设置 → 浏览器领航员，点「一键获取配对串」「重新生成」或切引擎，红色文字是 `读不到服务端（端口 18765）：Failed to fetch` / `切换引擎失败: Failed to fetch`。DSH 窗口本身正常，`curl http://127.0.0.1:18765/pairing` 也正常。

**原因**：桌面版 DSH 的窗口不是从 `http://127.0.0.1:<port>` 加载的，而是走应用自己的 `dsh-app://` 方案（Electron 启动参数里有 `--standard-schemes=dsh-app --secure-schemes=dsh-app --cors-schemes=dsh-app --fetch-schemes=dsh-app`）。所以设置页请求桥服务时带的是 `Origin: dsh-app://…` 而不是 loopback `http://`，服务端只放行 loopback 源就 403，浏览器侧只看到 `Failed to fetch`——`POST /engine` 还要先过一次 CORS 预检，预检没被应答时同样是这句。

**已修**：`lib/ws-server.js` 的 HTTP 控制面现在把 `dsh-app://<host>` 与 loopback `http(s)` 一起视为本机来源，并补齐 `OPTIONS` 预检与 `access-control-*` 头（含 `Access-Control-Allow-Private-Network`）。远端来源仍然 403 且不带 CORS 头。

**自检**（应返回 200 并回显 `access-control-allow-origin: dsh-app://dsh`）：

```bash
curl -s -D - -H "Origin: dsh-app://dsh" http://127.0.0.1:18765/pairing
curl -s -X OPTIONS -D - -H "Origin: dsh-app://dsh" -H "Access-Control-Request-Method: POST" http://127.0.0.1:18765/engine
```

**还不行就看方向**：`Origin: null` 说明窗口来自 `file://`，那不在放行名单里，把窗口 URL 发出来再定；如果 `curl` 通、页面仍失败，说明请求根本没发出去（前端 CSP 或旧 bundle 未刷新）——先按 Ctrl+R 重载 DSH 窗口。

## 扩展弹窗一直「后台未响应」或「未连接」

**现象**：Edge 里扩展已加载，点图标弹窗显示「后台未响应 / service worker 无响应」，或者状态一直「未配置配对串」，粘上配对串点保存也没反应；DSH 侧 `browser_status` 永远是 `connected: false`。

**原因**（v2.0.0 已修）：旧版把 `debugger` 当**可选权限**（2.2.0 起改成必需权限，见下文），没授权时 `chrome.debugger` 整个命名空间不存在。`registerListeners()` 里直接调 `chrome.debugger.onEvent.addListener(...)` 会在启动时抛异常，导致**它后面注册的监听器全部没注册**——包括 `runtime.onMessage`。于是弹窗 `sendMessage` 没有接收方，配对串从来没写进 `chrome.storage.local`，扩展也永远不发起 WebSocket 连接。

**怎么确认**：Edge 的 `Default/Secure Preferences` 里这个扩展的 `serviceworkerevents` 只剩 `alarms.onAlarm` 和 `permissions.onAdded/onRemoved`，缺少 `runtime.onMessage` / `runtime.onStartup` / `tabs.onRemoved`，就是这个 bug 的指纹；`Default/Local Extension Settings/<扩展 id>` 目录不存在，说明一次都没写过存储。

**修法**：调试器监听改成 `bindDebuggerListeners()`，先判断 `chrome.debugger` 是否存在，并在 `permissions.onAdded` 授权成功后补绑。`npm test` 的 `tests/extension-boot.test.js` 与 `npm run verify` 都会守住这条。**用户侧只需要在 `edge://extensions` 点一次"重新加载"**（改的是扩展自身的 JS，不是插件）。

---

## SERVER_NOT_READY

**含义**：服务端已启动，但没有扩展连着；或连接刚断、请求在途时被拒；或服务端已 `dispose`。扩展断线时所有 pending 请求会**立即**以这个码 reject，不等超时。`engine:'uia'` 下还有一个来源：常驻 host 进程（`scripts/uia-host.ps1`）退出、被 dispose，或脚本本身跑不起来——同样立即 reject，下一次调用会自动重启 host。

**查**：

- `browser_status` → `extension: not connected` 就是它。
- 插件日志有没有 `listening on 127.0.0.1:18765`；没有的话是服务端没起来。注意：即使 `engine:'uia'`，桥服务也会监听——它是设置页读配对串和切引擎的控制面。
- 扩展弹窗状态：`未配置配对串` = 没贴；`未连接（等待服务端）` = 贴了但连不上；`连接中…` 一直不动 = 端口/防火墙/白名单。

**修**：

1. 从 `browser_status` 或日志复制整行 `127.0.0.1:18765#<64 hex>`，粘进弹窗 → 保存。
2. 端口必须一致：`wsPort`（配置）＝配对串里的端口。
3. `allowedExtensionIds` 里必须有当前加载的扩展 id（默认就是 `engdkmknmmhbpmpej…`，重新生成过 `manifest.key` 就得改）。空数组是宽容模式，仍要 token。
4. 还不行就删 `~/.dsh/browser-pilot/ws-token`，重挂插件，重新贴配对串——旧连接会立刻失效。

## PROTOCOL_MISMATCH

**含义**：`hello` 的 `protocol` 与服务端不一致（当前是 `3`），握手阶段 `close(4003)`。升级插件后没重载扩展，几乎必然是它。

**查**：`browser_status` 里的 `protocol: 3`；扩展弹窗页脚 `protocol 3 · …`；源码里两处常量 `PROTOCOL_VERSION`（`lib/protocol.js` 与 `extension/background.js`）。

**修**：`chrome://extensions` → 该扩展 → 刷新（重新加载）。仍然不一致说明装的是旧版扩展目录，重新 Load unpacked 指向当前仓库的 `extension/`。开发时跑 `npm run verify`，它会比对这两个常量。

## PORT_IN_USE

**含义**：`127.0.0.1:<wsPort>` 被占用（`EADDRINUSE`）。服务端**不会**自动换端口——换了扩展就跟不上，只会更难查。

**查**：

```powershell
netstat -ano | findstr :18765
tasklist /FI "PID eq <上面查到的PID>"
```

插件日志里也会有 `PORT_IN_USE 127.0.0.1:18765`。

**修**：改 `wsPort`（例如 18766），重挂插件，**重新配对**（配对串里带端口），旧配对串作废。若是上一个 DSH 进程没退干净，先结束它。

## CDP_DISABLED

**含义**：这个方法需要 `chrome.debugger`，但扩展没有 `debugger` 权限（`capabilities` 里没有它），所以路由器直接判 `cdpAllowed: false`。注意区分：`page.runJs` **漏传** `allowCdp` 是 `GUARD_BLOCKED`，不是这个码。

**查**：

- `browser_status` 的 `capabilities` 里有没有 `debugger`。
- `browser_batch` 跑 `{"method":"debugger.status","params":{}}` → `permission: false` 即没有。
- `browser_run_js` 报这个码，先看是不是漏了 `allowCdp:true`——它缺了会先被 guard 拦成 `GUARD_BLOCKED`，所以走到 `CDP_DISABLED` 一般是扩展版本/权限问题。

**修**：`debugger` 从 2.2.0 起是 manifest 里的**必需权限**，跟着扩展一起授予。确认 `extension/manifest.json` 的 `version` 是 `2.2.0` 且 `permissions` 里有 `"debugger"`，然后在 `edge://extensions` 点一次「重新加载」，出现「需要新权限」时点接受。`browser_run_js` 仍然要显式带 `allowCdp: true`。

## CDP_DETACHED

`CDP_DETACHED` · `retryable: true`。扩展在命令中途被浏览器撕掉了 CDP 会话：页面正在导航、后台标签被冻结，或另一个 DevTools 接管了同一个标签。

2.2.2 起扩展自己会处理：忘掉旧 attach → 重新 attach → 重跑同一操作（最多 3 次，间隔 80/160ms）。这条码出现，说明三次都撞上了同一堵墙。

按顺序试：

1. 先把它切到前台再截图（后台标签的渲染进程可能被冻结）：`browser_batch` 跑一步 `tabs.activate`，`params` 里给 `tabId`。
2. 确认那个标签没开 DevTools（F12）：一个标签同时只能有一个 debugger 会话。
3. 页面还在加载时先 `browser_wait_for` 等 `readyState: complete`，再截图。

## CDP_TIMEOUT

`CDP_TIMEOUT` · `retryable: true`。单条 CDP 命令 12 秒没有回调。2.2.2 之前这种情况不报错，而是让整通调用挂到调用方自己的 60 秒超时，看起来像工具卡死。

通常还是渲染进程被冻结或正在替换。处理：

1. `browser_use {tabId:N}` 或 `tabs.activate`，再试一次。
2. 仍然不行就 `debugger.detach` 后重来：batch 里跑一步 `debugger.detach`。
3. `browser_screenshot` 自身有 45 秒上限，超了会以 `TIMEOUT` 结束，不会无限等。

## 点「授权 debugger」报 Only permissions specified in the manifest

**含义**：Chromium 拒绝在运行时申请 `debugger`。这条路径根本不存在——把 `"debugger"` 放进 `optional_permissions` 能通过 manifest 校验，但 `chrome.permissions.request({permissions:['debugger']})` 必定被拒，报 `Only permissions specified in the manifest may be requested.`（Edge / Chrome 同行为；Firefox 才把 `debugger` 当可选权限）。

**查**：

```powershell
Get-Content '<repo>\extension\manifest.json' | Select-String '"version"|"debugger"'
```

2.1.0 及更早：`debugger` 在 `optional_permissions` 里 —— 这就是按钮点不成的原因，不是配对串问题、也不是没重载。

**修**：升到 2.2.0（`debugger` 进 `permissions`，`optional_permissions` 删掉），`edge://extensions` 重新加载并接受新权限。装好后 popup 里直接是绿色「已授权」，按钮隐藏。

## DEBUGGER_ALREADY_ATTACHED

**含义**：内核说这个标签页已被 attach，但不在本扩展的 `attachedTabs` 里——判定为 DevTools 或另一个扩展占用。`retryable: false`，别重试。

**查**：`debugger.status` 的 `targets` 里该 `tabId` 的 `attached: true`，而 `attached` 数组里没有它。

**修**：关掉该标签页的 DevTools（F12 / 右键检查），或关掉另一个调试类扩展，再调用。注意：**连续两次同一调用不应该误报**——如果每次都报，说明对账逻辑有问题（`chrome.debugger.getTargets()` 与 `attachedTabs` 不一致），把 `debugger.status` 的原始输出留下来。

## DEBUGGER_ATTACH_FAILED

**含义**：`chrome.debugger.attach` 抛了非"Another debugger"的错：标签页刚好被关、页面在受限 scheme 上、service worker 被回收后句柄失效等。

**查**：错误消息原文（会透传）；`browser_tabs` 看标签页还在不在；`chrome://extensions` 里该扩展的 "service worker" 有没有报错。

**修**：确认标签页还开着 → 重试一次；仍失败就 `debugger.detach` 后重挂，或重载扩展。反复出现时先 `browser_status` 确认扩展还连着。

## UNSUPPORTED_PAGE

**含义**：这个 URL 扩展注入不进去：`chrome://`、`edge://`、`about:`、`chrome-extension://`、`moz-extension://`、`view-source:`、`devtools:`、`data:`、`javascript:`，各扩展商店域名（`chromewebstore.google.com`、`microsoftedge.microsoft.com` 等），以及没开"允许访问文件网址"时的 `file://`。

**查**：`browser_page_info` 的 `url`；对照 `lib/guard.js` 的 `RESTRICTED_SCHEMES` / `RESTRICTED_HOSTS`。注入失败时这个码由 `chrome.scripting` 的错误串映射过来。

**修**：切到普通 http(s) 标签页再操作。设置页、商店页、PDF 内置查看器都不行——这是浏览器限制，不是插件 bug。

## TAB_DISCARDED

**含义**：标签页被浏览器回收（内存节省），页面上下文没了，注入失败。

**查**：`browser_tabs` 里该行带 `discarded`。

**修**：先 `browser_switch_tab`（或 `browser_use` 后再 `browser_page_info`）把它激活，等 `readyState` 到 `complete` 再重试。原页面状态（表单内容、滚动位置）可能已经丢了，必要时重新导航。

## ELEMENT_NOT_FOUND

**含义**：选择器没命中、文本没匹配、`ref` 失效，或（UIA 回退下）用了 CSS 选择器。`ref` 只在生成它的 `generation` 内有效。

**查**：

- `browser_page_query {"op":"count","selector":"…"}` → 0 就是没命中。
- `browser_snapshot` 看表头 `generation` 是否变过；变过就重新 snapshot 拿新 ref。
- 元素在 iframe 里？`browser_snapshot {"includeIframes":true}`。
- 在 closed shadow root 里？页面层会提示，CDP 也进不去。

**修**：换更稳的选择器（`data-testid`、`aria-label` 优先）、重新 snapshot 拿 ref、改用 `browser_click_text` 按文字点、或先展开/滚动让元素出现。别在原参数上反复重试。

## ELEMENT_NOT_VISIBLE

**含义**：命中了，但不可见——`display:none`、`visibility:hidden`、`opacity:0`、零尺寸、被折叠在关闭的 `<details>`/抽屉里。

**查**：`browser_pixel {"selector":"…","props":["display","visibility","opacity","height"]}`；要看谁盖在它上面，直接 `browser_element_at {"x":…,"y":…}`（返回命中元素 + 祖先链）。

**修**：先触发显示（点开菜单/标签、等动画结束），或 `browser_scroll` 把它滚进视口。等动画用 `browser_wait_for`，不要 `sleep` + 重试。

## ELEMENT_NOT_INTERACTABLE

**含义**：元素在，但点不动：`disabled` / `aria-disabled="true"`、只读输入框、被遮罩层（cookie 横幅、modal）盖住、或 `<select>` 之外的伪下拉。

**查**：`browser_page_query {"op":"attrs","selector":"…"}` 看 `disabled`、`aria-disabled`、`class`；用 `browser_batch` 跑 `page.query {"op":"elementAt",…}` 在它的中心点看最上层是谁。

**修**：关掉遮罩（找它的关闭按钮）；等表单校验通过后按钮才启用（`browser_wait_for` 等 `:not([disabled])` 对应的可见文本/状态变化）；自定义下拉用 `browser_click_element` 点开再点选项，不要用 `page.select`。站点忽略合成事件时用 `trusted:true`（需 debugger）。

## FRAME_MISSING

**含义**：页面里的注入层不见了。三种触发：`content/dom-actions.js` 没装上（`globalThis.__DSH__` 不存在）、调用途中页面导航导致 frame 被移除、扩展上下文失效（扩展刚被重载）。**不是**"iframe 不存在"。

**查**：消息原文区分三种——`dom-actions.js did not install __DSH__` / `The page navigated mid-call` / `Extension context invalidated`；`browser_page_info` 看 `readyState` 是否还在 `loading`。

**修**：等页面稳定（`browser_wait_for {"readyState":"complete"}`）后重试一次；扩展刚重载过就刷新标签页；反复出现说明该站点阻止注入，先确认 `chrome://extensions` 里站点访问权限没被收紧。

## PERMISSION_DENIED

**含义**：两种来源——扩展对该站点没有 host 权限（用户在扩展详情里把"网站访问权限"改成了"点击时"，chrome API 直接报权限不足），或页面禁止存储访问（沙箱 iframe / 存储分区），后者由页面层的 storage 读取抛出。

**查**：`chrome://extensions` → 该扩展 → 详情 → 站点访问权限；`browser_page_query {"op":"storage"}` 的错误原文。

**修**：把站点访问权限改回"在所有网站上"；刷新标签页再试。沙箱 iframe 里的存储本来就不可读，换主 frame 读。

## GUARD_BLOCKED

**含义**：在发帧之前就被拦下：`lib/guard.js` 的 URL / 确认开关规则，或扩展侧的关闭保护。四种典型：

1. 导航到非 http(s)（`file:`、`chrome:`、`javascript:`）；
2. `page.cookies` / `page.storage` 没带 `allowSensitive: true`；
3. `page.runJs`（或 batch 里的 runJs 步骤）没带 `allowCdp: true`；
4. `tabs.close`：`allowClose: false`，或关的是窗口里最后一个标签页且没传 `allowClose: true`。

**查**：消息里直接写了是哪一种（"reads credentials…" / "executes arbitrary JavaScript…" / "that is the last tab of its window"）。

**修**：按需补上对应开关——**先问用户**，这三个开关是"我确认要做这件事"，不是消错按钮。最后一个标签页要么先开新标签页，要么明确 `allowClose:true`（会连窗口一起关）。

## UPLOAD_DENIED

**含义**：`browser_upload` 的路径判定没过。原因按判定顺序：没配 `uploadRoots`（默认空，全拒）、文件不存在、不在任何 root 内（symlink 已解析）、命中敏感目录（`.ssh`、`.gnupg`、`.aws`、`.dsh`、`.config`、`AppData`、`Cookies`、`Login Data`）、命中敏感后缀（`.pem`、`.key`、`.p12`、`.pfx`、`.kdbx`、`.env`、`.ovpn`、`.ppk`、`.jks`、`.keystore`）、超过 `maxUploadBytes`。

**查**：`~/.dsh/browser-pilot/audit.log` 最后一行——`verdict: "deny"` 加 `reason`，写的就是上面某一条。

```powershell
Get-Content $env:USERPROFILE\.dsh\browser-pilot\audit.log -Tail 5
```

**修**：把文件放进已配置的 root；或在设置页/`cordis.patch.yml` 里加 root（绝对路径，一行一个）；或提高 `maxUploadBytes`。凭证类文件换个目录也没用——命中后缀就是拒。

## PAYLOAD_TOO_LARGE

**含义**：单次结果超过 8 MB 软上限（`SOFT_RESULT_BYTES`）。单帧硬上限是 16 MB，超了由 `ws` 直接 `close(1009)`。

**查**：哪个调用超了——`page.text` 的 `chars`、`page.snapshot` 的节点数、`page.html` 的长度、整页截图的像素。

**修**：`browser_get_text` 加 `maxChars`；`browser_snapshot` 降 `limit`、加 `type`/`pattern`；`browser_screenshot` 用 `jpeg`、`quality` 70、必要时降 `maxEdge`（默认 4096）；`page.html` 加 `maxChars`。不要原样重试。

## TIMEOUT

**含义**：超过 `timeoutMs`（插件默认 60000；未指定时服务端按请求的 `timeoutMs`，缺省 15000）。超时后服务端会补一条 `cancel` 帧，扩展侧尽力中止。

**查**：哪个调用慢；页面是否在导航中、是否有长任务；`browser_wait_for` 的 `timeoutSec` 会被夹住——上限是 `max(5, timeoutMs/1000 − 5)`，再与 120 取小，最小 1 秒。

**修**：提高 `timeoutMs` 或该次调用的预算；把大动作拆小；`browser_wait_for` 换成更具体的条件（选择器比整页文本快）。页面本身卡死时先 `browser_page_info` 看 `readyState`。

## BAD_REQUEST

**含义**：参数或方法不合法。典型：方法名不在 `METHODS` 里、参数名拼错（`selctor`）、类型不对、缺必填、`steps` 不是合法 JSON 数组、`page.query` 的 `op` 不在枚举里、batch 里嵌套 `page.batch`、batch 步缺 `method`。

**查**：消息会点名到 `方法.参数`（例如 `page.click.selctor: unknown parameter`）。

**修**：照 `references/commands.md` 的参数表改。注意**未知参数会被拒绝**而不是忽略——这是故意的，免得拼错后表现成"元素找不到"。

## INTERNAL

**含义**：兜底。CDP 协议错误（`DOM.getDocument` 没根节点、`Runtime.evaluate` 异常）、扩展内部未捕获异常。

**查**：消息原文；`debugger.status`；`chrome://extensions` 的 service worker 控制台；UIA 下确认 `scriptPath` 指向存在的 `bctl.ps1`（host 脚本默认取同目录的 `uia-host.ps1`）。

**修**：重试一次；仍失败就 `debugger.detach` → 重新 `debugger.attach`；再不行刷新标签页/重载扩展。同一操作稳定复现就把 `debugger.status` + 消息原文一起留下。

## TAB_NOT_FOUND

**含义**：`tabId` 不存在或已关闭；UIA 回退下也可能是"窗口内序号超范围"（UIA 只认 1–9）。

**查**：`browser_tabs` 拿当前活着的 `tabId` 列表。

**修**：用新的 `tabId`，或 `browser_use` 重选目标。别缓存 `tabId` 跨会话——浏览器重启后编号会变。

## TAB_NOT_SPECIFIED

**含义**：没传 `tabId`，且推不出默认目标：本会话没选过、聚焦窗口没有 active tab；（UIA 下）根本没有浏览器窗口。

**查**：`browser_windows` 是否有窗口；`browser_status` 的 `extension` 段。

**修**：先 `browser_use`（或给这次调用传 `tabId`）。UIA 下让用户打开浏览器窗口——UIA 引擎从不自己启动浏览器。

## ENGINE_UNSUPPORTED

**含义**：当前引擎的能力表里没有这个方法。三种来源：`engine:'uia'` 下调了 UIA 做不到的方法（没有 DOM、没有 CDP）；`engine:'uia'` 但本机不是 Windows（UIA 引擎根本没建起来）；`engine` 值不认识。

**查**：`browser_status` 第一行 `engine: <configured> (active: <active>)`；`lib/protocol.js` 的 `ENGINE_SUPPORT`。

**修**：把 `engine` 改成 `extension`（设置页顶部，走 `POST /engine` 立即生效，不用重载；也可以改 `cordis.patch.yml`，但运行中的选择优先），或换一个 UIA 也能做的操作：读文本用 `browser_get_text`、点按名字用 `browser_click_text`、导航用 `browser_navigate`。**不要**指望 UIA 补上 `page.query` / `page.runJs` / cookie / 上传——它没有这些通路。

---

## 横幅一直闪

现象：标签页顶部"正在调试此浏览器"反复出现又消失。

**原因**：横幅跟着 CDP 挂载走。默认 30 秒空闲就自动 detach（`DEBUGGER_IDLE_MS`），下一次 CDP 方法再 attach，于是又出现。一串 CDP 调用之间隔得久，就会闪。

**修**（按代价从低到高）：

1. 弹窗勾上 **长挂模式**，或显式 `{"method":"debugger.attach","params":{"hold":true}}`——挂上就不再空闲 detach，横幅常驻不闪。
2. 把一串 CDP 操作塞进一个 `browser_batch`，中间不留空闲窗口。
3. 收尾记得 `{"method":"debugger.detach"}`，否则横幅会一直挂着（长挂模式下尤其）。

**不要做的事**：不要为了消横幅去改页面、不要试图用 JS 隐藏它、也不要把它当故障上报——它是浏览器对用户的提示，关不掉，也不该关掉。

## 第二个浏览器配置

现象：同一台机器上两个 Chrome/Edge 配置都装了扩展，`browser_status` 列出两个 client，调用行为飘忽。

**会发生什么**：

- 两个配置各自生成自己的 `clientId`（存在各自的 `chrome.storage.local`），所以**都能连上**同一个服务端；扩展 id 相同、token 相同，Origin 校验都过。
- 内部键都是 `${clientId}:${tabId}`，所以写锁、debugger 记账不会串——但**调用本身**在没有指定 client 时，会发给**最近活跃**的那个连接（`lastSeen` 最大的 client）。
- 两个配置的 `tabId` 各自自增，必然撞号：`tabId=5` 在两个配置里是不同页面。

**怎么判断**：`browser_status` 的 `client <前 8 位>… browser/version [caps] pending=N` 有两行就是两个连接。

**修**：

- 最省事：只在一个配置里加载扩展，另一个在 `chrome://extensions` 里关掉。
- 需要同时用时：每次任务先 `browser_status` 确认只有一个 client，或先关掉另一个配置的窗口让它断开，再开始。
- 别用缓存的 `tabId` 跨配置操作——换配置就等于换了一套编号。
