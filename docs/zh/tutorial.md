# dsh-browser-pilot 使用教程（Edge + DSH）

> 这份文档从零开始：把插件装进 DSH、把扩展装进 Edge、拿到配对串、连上、跑通第一个任务。
> 面向使用者，不要求读源码。逐参数手册见 [references/commands.md](../../references/commands.md)，按错误码排障见 [references/troubleshooting.md](../../references/troubleshooting.md)，给 agent 执行的验收协议见 [references/agent-checks.md](../../references/agent-checks.md)，截图与图标源见 [references/images/](../../references/images/)。

---

## 0. 它能做什么

让 DSH 会话直接操作你**已经打开**的 Edge：读页面、点元素、填表单、等加载、截图、读 cookie / localStorage、在页面里跑 JS。不重启浏览器、不开调试端口、不另开干净实例——你登录的账号、会员、草稿都还在。

几个真实用法：

- 「打开 example.com，告诉我标题和第一段正文」
- 「在 GitHub 搜索框里输入 dsh-browser-pilot，提交，把前 5 个结果贴给我」
- 「把当前页面整页截图，存到桌面」
- 「点开这个列表里的『下一步』，等结果出来再读表格」

---

## 1. 准备清单

| 需要 | 说明 |
|---|---|
| Windows + DSH 桌面版 | 插件跑在 DSH 里；UIA 回退也只在 Windows 上可用 |
| Edge 116 或更新 | 扩展是 Manifest V3，需要 `chrome.debugger` 和 `chrome.scripting` |
| 本仓库源码 | 扩展目录就是仓库里的 `extension/`，不需要编译 |

---

## 2. 把插件装进 DSH

桌面版 profile 由 Electron 独占，`dsh plugin --profile desktop` 会拒绝执行，所以直接替换 profile 里的包目录。**首次安装和以后更新是同一段脚本**，跑完完整退出 DSH（不是最小化）再打开。

```powershell
cd "<你的仓库目录>\dsh-browser-pilot"
npm pack

$profile = "$env:USERPROFILE\.dsh\profiles\desktop\node_modules"
if (Test-Path "$profile\dsh-browser-pilot") {
  $stamp = Get-Date -Format yyyyMMdd-HHmmss
  Rename-Item "$profile\dsh-browser-pilot" "dsh-browser-pilot.bak-$stamp"
  Write-Host "旧版已备份为 dsh-browser-pilot.bak-$stamp"
}
New-Item -ItemType Directory "$profile\dsh-browser-pilot" | Out-Null
tar -xzf .\dsh-browser-pilot-2.4.0.tgz -C $profile
Rename-Item "$profile\package" "$profile\dsh-browser-pilot"
```

**验证**：设置 → 浏览器领航员 里应有「引擎」「配对串」「上传目录白名单」「单文件上限」四块；会话里让 agent 调 `browser_status`，应返回 `engine: auto (active: …)` 和一行 `pairing:`。

**回滚**：删掉 `dsh-browser-pilot`，把 `dsh-browser-pilot.bak-<时间戳>` 改回原名，重启 DSH。

---

## 3. 在 Edge 里加载扩展

1. 地址栏输入 `edge://extensions`，回车。
2. 打开左下角（或右侧）的 **开发人员模式**。
3. 点 **加载解压缩的扩展**，选择仓库里的 `extension` 目录：
   `<你的仓库目录>\dsh-browser-pilot\extension`
4. 卡片上应该出现 **DSH Browser Pilot 2.4.0**，ID 是：

   ```
   engdkmknmmhbpmpejhkbhmccjdkbjhpa
   ```

   `manifest.json` 里带了公钥，所以同一份源码在任何机器上都是这个 ID；服务端的白名单默认就是它。

5. 如果之前装过旧版扩展，先点旧卡片的「删除」，避免两个扩展抢同一个端口。
6. 2.2.0 起 `debugger` 是**必需权限**：Edge 可能会提示「扩展需要新权限」，点**接受 / 重新启用**。为什么不能做成按需授权，见 §6。

点工具栏的扩展图标可以打开 popup（建议钉到工具栏）。

图标源文件是 `extension/icon.svg`（白底 + 鲸鱼 / 双向箭头 / Edge 螺旋）；16 px 另有 `extension/icon-small.svg`，只保留鲸鱼并放大加粗，否则工具栏尺寸下箭头和螺旋会糊成一团。改完图跑一次：

```powershell
python scripts\make-icons.py
```

脚本用本机 Edge/Chrome 把 SVG 光栅化成 1024，再按尺寸缩放成 `icon16/32/48/128.png`——不需要装 cairosvg 之类的库。

---

## 4. 拿配对串（一键）

**设置 → 浏览器领航员 → 配对串 → 点「一键获取配对串」。**

页面会直接问本机的桥服务（`GET http://127.0.0.1:18765/pairing`），拿到并复制完整的一行：

```
127.0.0.1:18765#<64 位 hex>
```

下面还会显示实时状态：服务端在跑 / 扩展已连接 / 客户端数量。点「重新生成」会换一个新 token（`POST /rotate`，已连接的扩展立刻掉线，需要重新粘贴）。

> 这条通路不需要写配置、也不需要重载插件；它只接受本机页面（Origin 是 loopback）读取，远端网页拿不到。

另外三种取法，任选：

| 方式 | 怎么做 |
|---|---|
| 工具 | 会话里让 agent 调 `browser_status`，输出里的 `pairing:` 就是 |
| 启动日志 | DSH 启动日志里 `dsh-browser-pilot: pairing string 127.0.0.1:18765#…` |
| token 文件 | `Get-Content "$env:USERPROFILE\.dsh\browser-pilot\ws-token"`，前面拼 `127.0.0.1:18765#` |
| 直接请求 | `curl http://127.0.0.1:18765/pairing`（本机，无 Origin） |

> token 只在本机使用，**不要贴进任何网页**。它等于「谁能连上这个浏览器领航员」的钥匙。

---

## 5. 连接

1. 点 Edge 工具栏上的扩展图标（白底、深色鲸鱼 + 双向箭头 + Edge 螺旋，不是默认拼图）。
2. 把配对串粘进 **配对串** 输入框（占位符 `127.0.0.1:18765#<64 位 hex>` 只是提示，不是真值）。
3. 点 **保存**。

![已连接时的弹窗](../../references/images/popup-connected.png)

> 截图里的 token 是合成的假值（`0f1e2d3c…`），用 `python scripts\make-popup-shots.py` 从 `extension/popup/*` 重新渲染，永远不会带上真 token。

弹窗分三块：配对串、`debugger` 权限、连接控制。每个动作都会在顶部弹一条结果（保存成功/失败原因、授权结果、断开提示），右侧圆点和标题下的状态行是**实时**连接状态（每秒刷新一次）。

状态含义：

| 显示 | 含义 |
|---|---|
| 已连接 | 握手成功，可以用工具了 |
| 握手中… | socket 通了，正在发 `hello` / 校验 token |
| 连接中… | 正在连 `ws://127.0.0.1:18765` |
| 未连接（等待服务端） | 配对串已保存，但 18765 上没有服务（插件没启动 / 端口不一致 / 刚重启） |
| 未配置配对串 | 还没保存过 |

底部一行会变成 `protocol 3 · dsh-browser-pilot-mv3 2.4.0 · edge`。

引擎切换（设置页顶部「引擎」）走的是 `POST /engine`：**点一下立即生效**，只影响后续调用，不重载插件；选择会存到 `~/.dsh/browser-pilot/engine.json`，优先于 `cordis.patch.yml` 里的 `engine`（删掉该文件就回到配置默认值）。`engine:'uia'` 时桥服务仍会监听，因为设置页要靠它切回来。

连不上时先看 **服务端有没有在听**：

```powershell
Get-NetTCPConnection -LocalPort 18765 -State Listen
```

没有输出 = 服务没起：确认 DSH 里插件已加载、`wsPort` 是 18765、没有别的程序占用这个端口。

---

## 6. debugger 权限：必需，随扩展一起授予

2.2.0 起 `debugger` 写在 `manifest.json` 的 `permissions` 里，**不再需要也不能在弹窗里点授权**。

为什么不能做成按需授权：Chromium 不允许扩展在运行时申请 `debugger`。把它写进 `optional_permissions` 能通过 manifest 校验，但

```js
await chrome.permissions.request({ permissions: ['debugger'] })
// → 拒绝: Only permissions specified in the manifest may be requested.
```

所以 2.1.0 的「授权 debugger」按钮在任何 Chromium 内核的浏览器上都是点不成的——这不是配对串或扩展没重载的问题，是浏览器不提供这条路径。现在改成安装时一并授予；popup 里那一栏直接是绿色 **已授权**，按钮自动隐藏，只在极端情况下（比如浏览器没有 permissions API）才会露出来解释原因。

它带来的能力（没它就只能读文本、点元素、填表）：

- `browser_run_js`（在页面里跑 JS）
- `browser_upload`（给文件输入框塞文件）
- `browser_page_query {op:"cookies"}`（读 cookie）
- `browser_batch` 里的 `page.consoleErrors` / `page.networkErrors`
- `browser_screenshot {fullPage:true}`（整页截图）
- `browser_click_element {trusted:true}` / `browser_type_text {trusted:true}`（真实 CDP 输入事件）

代价是重新加载扩展时会看到一条「调试其他应用」类的权限警告——纯本地扩展，接受即可。

授权到位以后，被操作的标签页顶部会出现 **「正在调试此浏览器」** 横幅：

- 它无法从页面关掉，这是浏览器在提示「有东西挂着 DevTools 协议」；
- 30 秒没有 CDP 请求会自动断开，横幅消失；
- popup 里的 **长挂模式** 关掉这个自动断开——做「开监听 → 操作 → 读错误」这类诊断、或者要读完 `page.consoleErrors` 前后保持同一段会话时必须开；
- 循环调用时会看到横幅反复闪，这是正常现象。

---

## 7. 第一个任务

连上以后不需要记工具名，直接在会话里描述目标即可。三个由浅入深的例子：

### 7.1 读页面

> 打开 https://example.com ，告诉我标题和正文第一段。

agent 会依次用 `browser_navigate` → `browser_page_info` → `browser_get_text`。

### 7.1.1 标签页从哪来、会不会覆盖你正在看的页面

- **不指定就是「当前目标标签页」**：第一次调用取 Edge 当前聚焦窗口的活动标签，之后记住它的 `tabId`；`browser_use {tabId}` 或 `browser_switch_tab` 换目标。没有任何标签页时不会偷偷开一个——它直接报 `TAB_NOT_SPECIFIED`，让你先开浏览器。
- **只有两处会新建标签**：`browser_navigate {newTab:true}` 和 `browser_batch` 里的 `tabs.open` → `chrome.tabs.create({url, active:true})`。追加在当前窗口末尾、切到前台，**其它标签页一律不动**，也不会新开窗口。
- **`browser_navigate` 不带 `newTab` 会覆盖当前标签页的内容**：它调 `chrome.tabs.update(tabId,{url})`，等于在那个标签页里敲了个新地址——原页面被替换（浏览器历史里留一条，可以后退回来），标签本身和同窗口的其它标签不受影响。
- 桥**从不关标签页**；`tabs.close` 有关闭保护，要关窗口里最后一个标签必须显式 `allowClose:true`。
- 所以「读一个 CSDN 页面」时如果你想保留正在看的页面，就说「**新标签**打开这个链接」，agent 就会带 `newTab:true`；否则它会直接在你当前标签页里跳转。

### 7.2 点击与填表

> 在 GitHub 搜索框输入 dsh-browser-pilot 并回车，把前 5 个仓库名和 star 数读出来。

典型路径：`browser_snapshot` 拿 ref / selector → `browser_type_text` → `browser_press_key {combo:"ENTER"}` → `browser_wait_for` → `browser_page_query {op:"items"}`。

React 受控输入（GitHub 搜索框就是）不会丢值：`browser_type_text` 走原生 setter 并派发 `input` + `change`。

### 7.3 截图与验证

> 把当前页面整页截一张图，存到桌面。

`browser_screenshot {fullPage:true}`（需要 debugger）会由插件落盘并返回路径。只想验证某个按钮变色，用 `browser_pixel {selector:"…", props:["backgroundColor"]}`，比截图省 token。

### 7.4 工具速查

| 工具 | 用途 |
|---|---|
| `browser_status` | 看引擎、连接状态、配对串、协议版本 |
| `browser_use` / `browser_tabs` / `browser_switch_tab` / `browser_windows` | 选标签页、列标签页 |
| `browser_navigate` | 打开 http(s) 地址，或新标签打开 |
| `browser_snapshot` | 页面结构（role + 名字 + ref + selector） |
| `browser_get_text` / `browser_page_query` | 读文本 / 按固定词表读结构 |
| `browser_click_element` / `browser_click_text` | 按 ref/selector 点 / 按文字点 |
| `browser_type_text` / `browser_press_key` / `browser_select` ¹ | 填表、按键、下拉选择 |
| `browser_scroll` / `browser_wait_for` | 滚动、等条件 |
| `browser_screenshot` / `browser_pixel` / `browser_element_at` | 截图、取样式、坐标反查元素 |
| `browser_upload` | 给 file input 塞文件（白名单） |
| `browser_run_js` | 跑 JS（需 `allowCdp`） |
| `browser_fetch` | 从页面发一个请求（`world:"main"` 走页面主世界；`sameOriginOnly:true` 提前拒跨域） |
| `browser_capture` | `start`/`read`/`stop`：不开 debugger 记录 fetch、XHR、WebSocket |
| `browser_batch` | 一次调用跑多步 |
| `browser_page_query {op:"cookies"\|"storage"}` | 读 cookie / 存储（需 `allowSensitive`） |

¹ `browser_select` 没有独立工具，用 `browser_batch` 的 `page.select` 步骤。

---

## 8. 常见问题

| 现象 | 原因与处理 |
|---|---|
| 设置页显示「读不到服务端（端口 18765）」 | 桥服务没起来：插件没加载 / 端口不是 18765。看 `Get-NetTCPConnection -LocalPort 18765 -State Listen` |
| 打开任何文件都弹「安全警告 / 未知发布者」 | 先确认是不是 Windows 的附件管理器：`cmd /c dir /r 文件` 看有没有 `:Zone.Identifier`。有就跑 `powershell -File scripts\unblock.ps1`；**没有还弹**就说明是第三方安全软件（如腾讯电脑管家）的「文件打开保护」在拦截，去它的设置中心把本项目目录加进信任区，或退出管家复测 |
| 设置页按钮全部报 `Failed to fetch` | 桌面版 DSH 窗口的源是 `dsh-app://`，不是 loopback http；v2.0.0 之前服务端只放行 loopback 源就 403（POST 还缺 CORS 预检）。已修；仍不行先 Ctrl+R 重载窗口，详见 troubleshooting |
| 点「授权 debugger」报 `Only permissions specified in the manifest may be requested.` | Chromium 不允许运行时申请 `debugger`。2.2.0 已把它改成必需权限：确认 `manifest.json` 的 `version` 是 2.2.0，然后在 `edge://extensions` 点一次「重新加载」并接受新权限。详见 §6 |
| popup 显示「后台未响应 / service worker 无响应」 | v2.0.0 已修：没授权 `debugger` 时 `chrome.debugger` 不存在，启动时抛异常导致 `runtime.onMessage` 没注册，配对串根本存不进去。到 `edge://extensions` 点一次「重新加载」 |
| 点引擎没反应或报「切换引擎失败」 | 桥服务没起来，或旧版插件还在跑。确认 18765 在听、`/pairing` 能返回 JSON |
| popup 一直「未连接（等待服务端）」 | 18765 没在听：插件没启动 / 端口不是 18765 / 端口被别的程序占用 |
| 已保存配对串但仍连不上 | token 不一致（重新一键获取）、扩展 ID 不在白名单（`engdkm…`）、扩展是从别的目录加载的 |
| `PORT_IN_USE` | 18765 被占。改 `wsPort` 和配对串端口；或关掉占用进程（比如之前手动跑的 `npm run serve`） |
| `CDP_DISABLED` | 这次调用没带 `allowCdp`，或扩展还是 2.1.0 以前那版（`debugger` 当时是 optional）。更到 2.2.0 并在 `edge://extensions` 重新加载 |
| `DEBUGGER_ALREADY_ATTACHED` | 这个标签页开着 DevTools 或被别的扩展占用。关掉 DevTools 再试 |
| `UNSUPPORTED_PAGE` | `edge://`、`chrome://`、扩展页、商店页不能注入。换普通 http(s) 页面 |
| `ELEMENT_NOT_FOUND` | 选择器/ref 过期。重新 `browser_snapshot`；ref 只对生成它的那一代有效 |
| `TAB_DISCARDED` | 标签页被 Edge 回收。先 `browser_switch_tab` 激活它再重试 |
| `ENGINE_UNSUPPORTED` | 当前是 UIA 回退，做不了 DOM 操作。把设置里的引擎改成「扩展」 |
| `PAYLOAD_TOO_LARGE` | 结果超过 8 MB。降 `limit` / `maxChars` / 截图质量 |
| `GUARD_BLOCKED` | 读 cookie/storage 没带 `allowSensitive`，或跑 JS 没带 `allowCdp`，或上传不在白名单 |
| `UPLOAD_DENIED` | 文件不在 `uploadRoots`、命中敏感目录/后缀，或超过 `maxUploadBytes` |
| 横幅一直闪 | CDP 在反复 attach/detach。开「长挂模式」 |
| 两个浏览器都连着，操作跑错地方 | 内部按 `clientId:tabId` 区分；用 `browser_status` 看是哪个 client，必要时只开一个 |

更细的按错误码排障见 [references/troubleshooting.md](../../references/troubleshooting.md)。

---

## 9. 安全与隐私

- **`<all_urls>` 警告**：扩展安装时会显示「读取和更改您在所有网站上的所有数据」。这是驱动任意页面的前提，没有更窄的权限能替代。不能接受就不要装扩展；`engine: 'uia'` 不需要这个权限，但也读不到 DOM、cookie、JS。
- **token**：32 字节随机数，存在 `~/.dsh/browser-pilot/ws-token`（0600），只在回环 WebSocket 的 `hello` 帧里传，不走 URL。
- **握手三重校验**：`Host` 必须是 `127.0.0.1:<port>`（防 DNS rebinding）、`Origin` 必须是白名单里的扩展 ID、token 必须匹配，3 秒内完成。
- **ref 不写 DOM**：快照的 ref 只存在页面隔离世界的内存 Map 里，不写 `data-*`、不加 class，不会干扰 React/Vue 的 diff。
- **敏感操作要显式开关**：cookie/storage 需要 `allowSensitive`，任意 JS 需要 `allowCdp`，关闭标签页需要 `allowClose`——都是每次调用传，不在配置里长期打开。
- **上传白名单**：`uploadRoots` 为空时拒绝一切上传；即使在白名单内，敏感目录（`.ssh`、`.dsh`、`AppData` 等）和凭证后缀（`.pem`、`.key` 等）也会被拒；每次尝试都写 `~/.dsh/browser-pilot/audit.log`。
- **零 eval**：扩展源码里没有 `eval` / `new Function`；`browser_run_js` 是唯一的任意代码通路，走 CDP 且在页面上下文执行，结果截断 200 KB 并标注 `[executed through CDP]`。

---

## 10. 更新与卸载

**更新插件**：重复第 2 步（先备份，再替换目录），重启 DSH。设置项会保留在 profile 的 `cordis.patch.yml` 里。

**更新扩展**：在 `edge://extensions` 里点该卡片的「重新加载」，或删除后重新「加载解压缩的扩展」。ID 不变，配对串不用重粘。

**卸载**：

1. Edge：`edge://extensions` → 删除 DSH Browser Pilot。
2. DSH：把 `~/.dsh/profiles/desktop/node_modules/dsh-browser-pilot` 删掉（或换回备份），从 profile 的 `cordis.patch.yml` 里删掉对应那一行，重启。
3. 状态文件（可选）：`~/.dsh/browser-pilot/` 里的 `ws-token` 和 `audit.log` 可以直接删。

---

## 11. 现在的边界

- 扩展目前是**开发期构建、用户侧零构建**：`src/extension/**` 是模块化源码，`npm run build` 用 esbuild（几十毫秒）把发布态写回 `extension/`，`lib/client.js` 由 JSX + CSS 编译而来。仓库里提交的就是构建产物，所以最终用户依旧「解压即用」，Chrome 不需要任何构建步骤。
- **配对版本号不再靠人手同步**：`package.json` 是唯一手写版本，`lib/version.js`、`extension/manifest.json`、`hello` 帧、popup 底栏、`SERVER_VERSION` 全部由构建注入。`npm run verify` 里的 `build --check` 会在任一产物与源码不一致时直接失败。
- **真机自动化已进仓**：`npm run e2e` 用 Playwright 拉起真实 Edge/Chrome 加 `--load-extension`，跑通 S1–S5（列标签页 / 读文本与快照 / 按 ref 点击 / 原生 setter 填表 / 截图 + debugger 状态），另有 MV3 30 秒休眠存活用例。它是"验收"，不是单测，和 `npm test` 分开跑。
- UIA 回退是**能力子集**：没有 DOM、cookie、JS，只有标题/URL/文本/控件/按键/窗口截图。默认引擎是「自动」，扩展连上就不会走它。它现在是一个**常驻 PowerShell 宿主**（stdin/stdout JSON-RPC，只加载一次 `BctlLib.ps1` 与 Add-Type），不再每次调用重启 PowerShell；`DSH_UIA_ONESHOT=1` 可退回旧的每次 spawn 行为。
- 桌面 profile 的依赖仍写着 GitHub 版本；如果以后有人在 profile 里跑 `npm install`，会把本地这份覆盖回去——重新执行第 2 步即可。
- 只支持 http(s) 页面；`edge://`、`chrome://`、扩展页、商店页一律拒绝。

---

## 12. 开发与构建

```bash
npm run build        # src/ → extension/ 与 lib/client.js（esbuild，~50 ms）
npm run build:check  # 只校验产物是否与源码一致，不改文件（npm run verify 会调它）
npm test             # 204 个 node:test 单测 / mock 端到端
npm run typecheck    # tsc --noEmit（checkJs + @types/chrome + @types/node）
npm run lint         # Biome：lint + 格式（npm run lint:fix 自动修）
npm run verify       # 构建新鲜度 + MV3 契约 + 方法表/错误码覆盖
npm run e2e          # Playwright：真实 Edge/Chrome 加载扩展跑验收链路
```

目录约定：`src/extension/` 是 service worker 与 content script 的源码（`handlers/` 按职责分文件，协议常量只从 `lib/protocol.js` 引），`src/client/` 是设置页的 JSX + `settings.css`，`extension/` 与 `lib/client.js` 是**生成产物**（文件头写着 `generated ... do not edit`）。改 UI 就改 JSX/CSS，改协议就改 `lib/protocol.js`，别忘了 `npm run build`。
