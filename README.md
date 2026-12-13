<div align="center">

[English](README.en.md) · **简体中文** · [日本語](README.ja.md) · [Русский](README.ru.md)

# DSH Browser Pilot · 浏览器领航员

### 用你自己的浏览器，打出专用 agent 浏览器的效果。

把 [DeepSeek Harness](https://github.com/deepseek-ai) 的 agent 直接接到**你已经打开的那个 Edge/Chrome 窗口**上——登录态在、插件在、密码管理器在、指纹就是你日常用的那个。它可以读页面、点按钮、填表单、等状态、截图、**改实时 DOM**、**跑 JavaScript**。

不用再开第二个浏览器，不用暴露调试端口，更不用重新登录一遍。

[![npm](https://img.shields.io/npm/v/dsh-browser-pilot.svg)](https://www.npmjs.com/package/dsh-browser-pilot)
[![License](https://img.shields.io/badge/license-MIT-2ea44f.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A5%2020-339933?logo=nodedotjs&logoColor=white)](#开发)
[![Chrome MV3](https://img.shields.io/badge/Chrome-MV3-4285F4?logo=googlechrome&logoColor=white)](#它怎么工作)
[![Chrome 116+](https://img.shields.io/badge/Chrome-%E2%89%A5%20116-4285F4.svg)](#已知边界)
[![Tests](https://img.shields.io/badge/tests-204%20unit%20%C2%B7%208%20E2E-brightgreen)](#开发)
[![Stars](https://img.shields.io/github/stars/xkzm123/dsh-browser-pilot?style=social)](https://github.com/xkzm123/dsh-browser-pilot)

</div>

---

## 为什么不用「专用 agent 浏览器」

Puppeteer、Playwright、云端的 "browser for agents" 都是**另起一个**浏览器。它很干净——问题就在这：没有登录态、没有 cookie、没有插件、没有历史记录，而且它看起来完全不像你平时用的那台机器。于是每一步都在重新登录、重新过验证码、重新和风控斗智斗勇。

|                                | 专用 agent 浏览器（CDP / 云端）              | **DSH Browser Pilot**                        |
| ------------------------------ | -------------------------------------------- | -------------------------------------------- |
| 用的是哪个浏览器               | 另一个空 profile（或远端容器）               | **你桌面上已经开着的那个**                   |
| 登录态 / 二次验证 / cookie     | 每次都要重新登录                              | **本来就在**                                 |
| 插件、密码管理器、代理设置     | 全都没有                                      | **和你配置的一模一样**                       |
| 指纹 / 风控                    | 新 profile，容易被判定为异常                 | **就是你平常用的浏览器**                     |
| 启动成本                       | 起浏览器、开 `--remote-debugging-port`        | **扩展主动外连，没有东西需要启动**           |
| 数据去哪                       | 可能经过第三方云                              | **只走回环，数据不出本机**                   |
| 能碰你正在看的那一页吗         | 不能，它有自己的标签页                        | **能——就是那个标签页**                       |

代价也说清楚：你没法 `SIGKILL` 一个标签页让它回到干净状态，页面把浏览器搞崩，agent 也会跟着崩。换回来的是：agent 工作在你任务真正所在的那个环境里。

## 它能做什么

- **按文本模型该有的方式看页面**：无障碍结构的快照 + 稳定的 `ref`、可见文本、HTML、链接、计算样式、祖先链、"这个坐标上是哪个元素"。
- **像用户一样操作**：按 `ref` / 选择器 / 可见文本点击；走原生 value setter 输入，React/Vue 受控组件真的会更新；组合键、滚动、下拉选择、真实文件上传。
- **既能看，也能改实时 DOM**：`page.query` 带上了 Elements 面板那一半——读属性、读计算样式，然后 `setText`、`setHtml`、`setAttr`、`removeAttr`、`setStyle`、`remove`。**这些不需要 debugger**，所以 DevTools 开着也能改。
- **你同意就能跑 JavaScript**：`browser_run_js` 通过 CDP 在页面上下文里执行，每次都要显式 `allowCdp`——这就是注入脚本、给刁钻页面打补丁的入口。
- **读页面真正发生了什么**：控制台报错、失败请求、cookie、`localStorage`、视口与整页截图，每一项都有自己的开关。
- **一次往返干完一串活**：`browser_batch` 在同一个时间预算里跑完一整组步骤（包括只能走 CDP 的方法），逐条返回结果。
- **没有扩展时退回 Windows UI Automation**：按无障碍名点击、键入、窗口截图——没有 DOM、没有 JS，但也不需要扩展。

## 三步开始

```bash
# 1. 安装插件（三选一）
dsh plugin --profile <profile> add dsh-browser-pilot   # npm 装，带版本号、可一键更新
#    或：DSH → 设置 → 插件市场，搜「浏览器领航员」点安装
#    离线：npm pack → dsh-browser-pilot-2.5.2.tgz，解压替换 <profile>/node_modules/dsh-browser-pilot

# 2. 装扩展
#    edge://extensions → 开发人员模式 → 加载解压缩的扩展 → 选本仓库的 extension/ 目录
#    （chrome://extensions 同理）

# 3. 配对
#    DSH → 设置 → 浏览器领航员 → 「一键获取配对串」
#    把 127.0.0.1:18765#<token> 这行粘进扩展弹窗 → 保存
```

然后正常说话就行：

```text
你    看看 Pro 套餐还有没有货，顺便确认一下价格是不是今早改过。

Agent  browser_use        → 目标：你正在看的那一页
       browser_get_text   → "Pro 套餐 · ¥199/月 · 剩 3 个名额"
       browser_navigate   → 刷新定价页
       browser_wait_for   { text: "Pro 套餐" }
       browser_pixel      { ref: "e21", props: ["color", "opacity"] }
```

弹窗里能看到链路状态、debugger 授权，以及一个"长挂"开关（保持 debugger 附着，避免反复 attach）：

<p align="center"><img src="references/images/popup-connected.png" alt="扩展弹窗：已连接、已配对、debugger 已授权" width="420"></p>

## 24 个工具

每个工具都接受可选 `tabId`；不传就作用于 `browser_use` 选中的标签页。`—` 表示不需要额外权限。`browser_page_query` 出现两次是有意的——它是一个工具，一半读、一半改。

### 定位

| 工具                 | 做什么                                                                                     | 需要 |
| -------------------- | ------------------------------------------------------------------------------------------ | ---- |
| `browser_status`     | 桥现在怎么接的：引擎、连接状态、配对串、协议版本、debugger 授权。调用失败时先看它。          | —    |
| `browser_use`        | 选定后续调用作用的标签页，并显示当前选择。                                                  | —    |
| `browser_windows`    | 列出所有窗口及其标签页，标出当前目标。                                                      | —    |
| `browser_tabs`       | 列出标签页的 `tabId`、窗口、序号、标题。                                                    | —    |
| `browser_switch_tab` | 按窗口内序号（1 起）或 `tabId` 切换目标。                                                   | —    |
| `browser_page_info`  | 标题、URL、`readyState`、视口大小与滚动位置——最便宜的"我在哪"。                            | —    |

### 读

| 工具                 | 做什么                                                                                     | 需要 |
| -------------------- | ------------------------------------------------------------------------------------------ | ---- |
| `browser_snapshot`   | 每个可交互节点一行：角色、无障碍名、稳定 `ref`、CSS 选择器。纯文本，不烧图片 token。        | —    |
| `browser_get_text`   | 整页或单个元素的可见文本。                                                                  | —    |
| `browser_page_query` | DOM 词表：`items`、`attrs`、`query`、`count`、`text`、`title`、`url`、`html`、`links`、`meta`、`elementAt`、`styles`，以及下面的编辑操作。 | `cookies`/`storage` 需要 `allowSensitive` |
| `browser_pixel`      | 读某个元素的计算样式（颜色、display、opacity…），不用截图就能验证状态变化。                 | —    |
| `browser_element_at` | 某个视口坐标上是哪个元素，外加它的祖先链。                                                  | —    |

### 操作

| 工具                    | 做什么                                                                                   | 需要 |
| ----------------------- | ---------------------------------------------------------------------------------------- | ---- |
| `browser_navigate`      | 真正导航到绝对 `http(s)` URL，或在新标签页打开。绝不重启浏览器。                           | —    |
| `browser_click_element` | 按 `ref` 或 CSS 选择器点击；自动滚入视口、检查可见/可用，并回报点击后的状态。               | —    |
| `browser_click_text`    | 点击可见文本命中的最小元素——不需要坐标，也不截屏。                                          | —    |
| `browser_type_text`     | 走原生 value setter 并触发 `input`/`change`，React/Vue 受控输入框真的会更新。               | —    |
| `browser_press_key`     | 组合键（`Enter`、`Escape`、`CTRL+A`、`CTRL+Enter`）；仅页面级，够不到浏览器 UI。            | —    |
| `browser_scroll`        | 滚动整页或某个可滚动元素，支持绝对位置与增量。                                              | —    |
| `browser_wait_for`      | 等选择器、可见文本、URL 规则或 `readyState`；`gone: true` 等消失。                          | —    |
| `browser_upload`        | 往 file input 塞真实文件；路径先过 `uploadRoots` 白名单并写审计。                            | debugger + `uploadRoots` |

### 深看、改写、注入

| 工具                 | 做什么                                                                                         | 需要 |
| -------------------- | ---------------------------------------------------------------------------------------------- | ---- |
| `browser_page_query` | 编辑类操作：`setText`、`setHtml`、`setAttr`、`removeAttr`、`setStyle`、`remove`——Elements 面板，但不用开 DevTools。 | —    |
| `browser_screenshot` | 把视口或整页存成 PNG/JPEG，最长边自动降采样到合理尺寸。                                          | `fullPage` 需要 debugger |
| `browser_run_js`     | 通过 CDP 在页面里执行 JS 并返回值（超长截断、带异常信息）。                                       | debugger + `allowCdp` |
| `browser_batch`      | 一次往返跑多步；任何协议方法都能用，包括 `page.consoleErrors` / `page.networkErrors`。            | 取决于步骤 |
| `browser_fetch`      | 从页面发一个请求：`world:"isolated"`（默认）走内容脚本，不受页面 `connect-src` 限制、**DevTools 开着也能发**；`world:"main"` 用页面自己的 `fetch` 发，页面拦截器和 `browser_capture` 都看得见。`sameOriginOnly:true` 在发出前拒掉跨域目标。 | — |
| `browser_capture`    | 主世界采集器抓 `fetch`/XHR/WebSocket：`start` 装钩子、`read` 取记录、`stop` 暂停。worker 被回收后 `read` 会从页面环形缓冲兜底，不会误报空采集。同样不碰 debugger。 | — |

> `page.cookies`、`page.storage`、`page.consoleErrors`、`page.networkErrors` 是协议方法但没有独立工具——
> 用 `browser_batch` 调，涉及凭证时带 `allowSensitive: true`。

## 对照 DevTools

agent 不需要 DevTools 窗口，它需要的是同一套动词。对应关系：

| 你想干什么                       | DevTools        | 用哪个工具                                                                                 |
| -------------------------------- | --------------- | ------------------------------------------------------------------------------------------ |
| 找到该点的按钮                   | Elements        | `browser_snapshot`、`browser_click_text`                                                    |
| 读属性 / 计算样式                | Elements        | `browser_page_query {op:"attrs"\|"styles"}`、`browser_pixel`                                |
| 改文本、改属性、改样式、删节点   | Elements        | `browser_page_query {op:"setText"\|"setAttr"\|"setStyle"\|"remove"}`（不需要 debugger）      |
| 跑一段脚本                       | Console         | `browser_run_js`（`allowCdp`）                                                              |
| 看控制台报错                     | Console         | `browser_batch` → `page.consoleErrors`                                                      |
| 看失败请求                       | Network         | `browser_batch` → `page.networkErrors`                                                      |
| 发一个请求、改参数重放            | Network 的「Copy as fetch」 | `browser_fetch`（同源自动带 Cookie，不需要 debugger）                                        |
| 看某个接口的请求与响应正文        | Network → Fetch/XHR | `browser_capture {action:"start"}` → 操作页面 → `{action:"read"}`                          |
| 读 cookie / `localStorage`       | Application     | `browser_batch` → `page.cookies` / `page.storage`（`allowSensitive`）                        |
| 看光标下面是什么元素             | Elements 取色器 | `browser_element_at {x, y}`                                                                |
| 截图                             | —               | `browser_screenshot`、`browser_pixel`                                                       |

## 它怎么工作

```mermaid
flowchart LR
  A["DSH 会话<br/>browser_* 工具（24 个）"] -->|进程内调用| B["桥服务<br/>127.0.0.1:18765<br/>token + Origin 白名单"]
  B <-->|"WebSocket（回环）"| C["MV3 扩展<br/>跑在你的 Edge / Chrome 里"]
  C -->|chrome.tabs / scripting| D["你正在看的页面"]
  C -.->|按需 chrome.debugger| D
  C -.->|"Windows 回退：UI Automation"| E["无障碍树 + SendInput"]
```

- **扩展主动外连。** 服务端只监听 `127.0.0.1`，扩展带 64 位 hex token 和 `chrome-extension://` 白名单 origin 连上来。没有 `--remote-debugging-port`，不重启浏览器，也不在 `0.0.0.0` 上开端口。
- **DOM 操作不需要 debugger。** 读、点、输入、截图和编辑类操作走 `chrome.tabs` + `chrome.scripting`；`chrome.debugger` 只在真正需要 CDP 的方法上懒附着，空闲 30 秒自动释放（长挂模式除外）。
- **ref 不碰页面 DOM。** `browser_snapshot` 的 ref 只存在隔离世界的内存 Map 里——不写 `data-*`、不加 class，MutationObserver 和框架 diff 都看不见。
- **发包与抓包不占 debugger。** `browser_fetch` 在内容脚本里发请求（同源自动带页面 Cookie），`browser_capture` 用 MAIN world 采集器 hook `fetch` / XHR / WebSocket，再经 `document` 上的 `CustomEvent`（`__dsh_cap_event__`）桥转给 worker——宿主页面自己的 `message` 监听看不到扩展流量。两条路都不碰 `chrome.debugger`，所以你开着 F12 调试时它们照样能用。
- **UI Automation 是可选项。** 仅 Windows、只有能力子集，而且现在是常驻 PowerShell JSON-RPC 宿主，不再每次调用冷启动。

## 安全模型

| 边界             | 规则                                                                                                              |
| ---------------- | ----------------------------------------------------------------------------------------------------------------- |
| 网络             | 只走回环。token 存在 `~/.dsh/browser-pilot/ws-token`（`0600`），绝不进 URL；握手限时 3 秒。                         |
| Origin           | `Host` 必须是 `127.0.0.1:<port>`（防 DNS rebinding），`Origin` 必须是白名单里的扩展 ID。                            |
| 任意 JS          | `page.runJs` 每次都要 `allowCdp: true` **并且**要有 debugger 权限；每次拒绝都写审计。                              |
| 发包             | `page.fetch` 同源请求带页面 Cookie，跨域受 CORS 约束且**不做 CORS 绕过**；`sameOriginOnly` 可在发出前拒绝跨域目标；正文默认截断 2 万字符（上限 20 万），`bytes` 按真实 UTF-8 计。 |
| 凭证             | cookie / storage 每次都要 `allowSensitive: true`；审计日志只记数量，不落值。                                       |
| 文件             | 上传必须落在 `uploadRoots` 内；`.ssh`、`.dsh`、`AppData` 等敏感目录和 `.pem`、`.key` 等后缀，即使在白名单内也拒绝。 |
| 破坏性操作       | 关掉窗口最后一个标签页需要 `allowClose: true`；没有任何工具会关掉整个浏览器。                                       |
| 扩展代码         | 没有 `eval`、没有 `new Function`、不加载远程脚本；CSP 是 `script-src 'self'`，由 `verify-extension` 强制。          |
| 审计             | `~/.dsh/browser-pilot/audit.log` 记录被拒的凭证读取、上传和 JS 执行尝试。                                           |

## 已知边界

- **只支持 `http(s)`。** `chrome://`、`edge://`、扩展商店页、Web Store 都注入不进去。
- **一个标签页只能有一个 debugger。** DevTools 或别的扩展已经附着在该标签页时，走 CDP 的方法（`runJs`、`screenshot`、`cookies`、`upload`、`consoleErrors`、`networkErrors`）会报 `DEBUGGER_ALREADY_ATTACHED`；而**不依赖 debugger 的那一半照常工作**：`page.query` 的读写、`page.fetch`、`page.capture {action:"start"|"read"|"stop"}` 都不受影响。
- **UI Automation 回退是能力子集**（仅 Windows）：没有 DOM、没有 cookie、没有 JS。
- **不做请求拦截或响应 mock。** 它是驱动浏览器，不是模拟浏览器。
- **不做 CORS 绕过。** 跨域响应没有 `Access-Control-Allow-Origin` 时页面上下文就是读不到；`browser_fetch` 会在 `hint` 里说明这一点而不是当成网络错误，`sameOriginOnly: true` 会提前拒掉这种目标。
- **页面停在断点上时渲染线程是挂起的。** 这时 `browser_fetch` 既发不出也等不到请求，`browser_capture` 也不会出现新条目——恢复执行（F8）后重试；读取已记录条目的 `read` 照常可用。
- **扩展是解压缩安装的。** 更新包之后要去 `edge://extensions` 重新加载一次。

## 开发

```bash
npm run build        # src/ → extension/ + lib/client.js（esbuild，约 50 ms）
npm test             # 204 个单测 / mock 端到端（node:test）
npm run typecheck    # tsc --noEmit（checkJs + @types/chrome、@types/node、@types/react）
npm run lint         # Biome lint + 格式
npm run verify       # 产物新鲜度 + MV3 契约 + 方法表/错误码覆盖
npm run e2e          # Playwright：真实 Edge + 解压扩展，8 条验收链路
```

浏览器这一半的源码在 `src/extension/**`（service worker 按职责拆分，content script 按 DOM 关注点拆分），设置页在 `src/client/**`（JSX + CSS）。`extension/` 和 `lib/client.js` 是**提交进仓库的构建产物**：用户侧依旧零构建，开发者拥有正常的源树。版本号只在 `package.json` 写一次，`npm run build` 负责注入 manifest、`hello` 帧、popup 和握手，`npm run verify` 会在产物过期时直接失败。

## 文档

| 文档 | 内容 |
| ---- | ---- |
| [docs/zh/tutorial.md](docs/zh/tutorial.md) | 完整中文教程：安装、配对、权限、排障、卸载 |
| [references/commands.md](references/commands.md) | 每个工具与协议方法的参数参考 |
| [references/agent-checks.md](references/agent-checks.md) | 可以让 agent 自己跑的验收协议 |
| [references/troubleshooting.md](references/troubleshooting.md) | 错误码 → 原因 → 处理 |

## License

[MIT](LICENSE) © xkzm123
