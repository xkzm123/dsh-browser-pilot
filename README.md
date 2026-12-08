# DSH Browser Pilot · 浏览器领航员

> 让 DeepSeek Harness 直接操控你**已经打开、正在运行**的 Edge / Chrome。
> 不重启浏览器，不开 `--remote-debugging-port`，不另起一个干净实例——你登录的账号、会员、草稿都还在。

[中文完整教程](README.zh.md) · [逐参数手册](references/commands.md) · [按错误码排障](references/troubleshooting.md)

---

## 能做什么

在会话里说人话就行，agent 会自己挑工具：

| 你说 | 它做 |
|---|---|
| 打开 example.com，告诉我标题和第一段 | 导航 → 读文本 |
| 在这个页面点「登录」，把表单填了 | 按 ref/文字点击、受控输入填值、等状态 |
| 把这一页截图发我 | 视口截图 / 整页截图（CDP） |
| 读一下这个站点的 cookie / localStorage | 需要显式 `allowSensitive` |
| 在这页里跑一段 JS | 需要显式 `allowCdp` |
| 把本地文件塞进这个上传框 | 白名单目录 + 敏感后缀拦截 |

22 个工具：`browser_use` / `browser_windows` / `browser_tabs` / `browser_switch_tab` / `browser_page_info` / `browser_navigate` / `browser_snapshot` / `browser_get_text` / `browser_click_element` / `browser_click_text` / `browser_type_text` / `browser_press_key` / `browser_scroll` / `browser_wait_for` / `browser_screenshot` / `browser_pixel` / `browser_element_at` / `browser_page_query` / `browser_run_js` / `browser_batch` / `browser_upload` / `browser_status`。

## 它怎么工作

```
DSH 会话 ── tools ──▶ 插件（回环 WebSocket 服务，127.0.0.1:18765）
                                   ▲
                                   │ JSON 帧，token + Origin 白名单
                                   │
                       MV3 扩展 ────┘── chrome.tabs / scripting / debugger
```

- **扩展通道（默认）**：真 DOM。读结构、按 ref 点、原生 setter 填 React 受控输入、整页截图、读控制台与网络错误、跑 JS、塞文件。
- **UI Automation 回退（仅 Windows）**：无障碍树 + SendInput，够读文本、按名字点击、键入中文；没有 DOM、cookie、JS。扩展连不上时 `engine: auto` 会自动退。
- **不用 CDP 端口**：浏览器不用带 `--remote-debugging-port` 启动，也不占 9222。

## 安装（三段）

1. **插件进 DSH**：`npm pack` 后替换 profile 里的包目录，完整退出 DSH 再打开 —— 见 [README.zh.md §2](README.zh.md)。
2. **扩展进 Edge**：`edge://extensions` → 开发人员模式 → 加载解压缩的扩展 → 选本仓库的 `extension/` 目录（仓库里就是构建好的产物，不用先编译）。扩展 ID 由 `manifest.key` 固定，白名单默认认得它。
3. **配对**：设置 → 浏览器领航员 → **一键获取配对串**，粘进扩展弹窗，保存。

## 安全边界

- 只监听 `127.0.0.1`；握手要 64 位 hex token（`~/.dsh/browser-pilot/ws-token`，0600）+ `chrome-extension://` Origin 白名单。token 只出现在 `hello` 帧里，不进 URL。
- 读 cookie / storage 需要 `allowSensitive`，跑任意 JS 需要 `allowCdp`，上传需要 `uploadRoots` 白名单；`.ssh`、`.dsh`、`AppData` 等目录和 `.pem`、`.key` 等后缀一律拒绝，每次尝试都写 `audit.log`。
- `edge://`、商店页、扩展页不可注入；结果超过 8 MB 报 `PAYLOAD_TOO_LARGE`。

## 开发

```bash
npm run build        # src/ → extension/ + lib/client.js（esbuild）
npm test             # 165 个单测 / mock 端到端（node:test）
npm run typecheck    # tsc --noEmit（checkJs，@types/chrome + @types/node）
npm run lint         # Biome lint + 格式
npm run verify       # 构建产物新鲜度 + MV3 契约 + 方法表/错误码覆盖
npm run e2e          # Playwright：真实 Edge/Chrome 加载扩展跑 S1–S5
```

源码在 `src/`（service worker 按职责拆分、content script 模块化、设置页是 JSX + CSS），`extension/` 与 `lib/client.js` 是提交进仓库的构建产物，用户侧依旧零构建。版本号只在 `package.json` 手写一次，其余由 `npm run build` 注入。

真机验收：[references/agent-checks.md](references/agent-checks.md) —— 给 agent 跑的验收协议（P 预检 + T1–T11 用例 + 断言表达式 + 结论表）；无人值守回归用 `npm run e2e`。

零 eval：`lib/` 是纯 ESM；截图靠 `python scripts/make-popup-shots.py` 从真实 popup HTML 渲染，图标靠 `python scripts/make-icons.py`（这两个是发版期的一次性工具，不参与构建）。

## License

MIT
