# Agent 验收协议 · dsh-browser-pilot 2.3.0

> **给执行者模型看的**。人类读者请走 [README.zh.md](../README.zh.md) 与 [troubleshooting.md](troubleshooting.md)。
> 用法：新会话里说 *"按 `references/agent-checks.md` 跑一遍验收，最后给我结论表"* 即可。

## 0. 执行约定（先读，违反即作废）

1. **顺序执行** T1→T11。单条失败时记录 `{id, step, code, message}` 然后继续下一条，不要中断整轮、不要自行修环境。
2. **断言是布尔表达式**，不是"看起来对"。每条断言要么 `PASS` 要么 `FAIL`，判定依据只能是工具返回值。
3. **证据**：每个 FAIL 附原始返回的前 200 字符（截断），不要改写、不要总结成"报错了"。
4. **破坏性用例**在表格里标了 `destructive`：执行前先用 `browser_navigate {newTab:true}` 开一个自己的标签页，在该标签上操作，别动用户正在看的页。T9 的关标签用例只允许关**自己开的**标签。
5. **最小读取**：cookie/storage 只报数量与前 3 个域名/键名，**不要记录值**；`audit.log` 只读最后一行。
6. **报告里禁止出现 token**：`127.0.0.1:18765#…` 一律写成 `127.0.0.1:18765#<redacted>`。
7. 只在 http(s) 页面上做 DOM 操作。目标页打不开（网络/DNS）时，换 `https://example.com` 复测并在结论里标注环境原因，不算产品失败。
8. **每次调用都带 tabId**。不带 tabId 时走"记住的标签"，跨用例会串；`browser_snapshot` 干脆没有 `tabId` 参数，**必须先 `browser_use {tabId}`**。

## 0.5 前置：跑的是不是你以为的那个版本（2026-12-08 实测踩过）

`browser_status` 里的 `protocol: 3` 是**协议版本**；`/status` 与 `hello_ack` 里的 `serverVersion` 自 2.3.0 起就是**包版本**（由 `package.json` 注入，不再写死 `2.0.0`）。核对版本：

| 检查 | 命令 | 期望 |
|---|---|---|
| 服务端包版本 | `node -p "require(process.env.USERPROFILE+'/.dsh/profiles/desktop/node_modules/dsh-browser-pilot/package.json').version"` | `2.3.0` |
| 服务端状态目录 | 发起一次被拒的上传后 `ls "$env:USERPROFILE\.dsh\browser-pilot\audit.log"` 的时间戳 | 刚更新（2.0.0 会写到旧目录 `browser-bridge`） |
| 扩展版本 | `browser_status` 的 client 行 | `edge/2.3.0` |

**版本不一致时整轮作废**：服务端 2.3.0 + 扩展 2.2.x（或反过来）是未支持的混装，测出来的缺陷不归属任何一版。

## 1. 预检 P（全绿才继续，否则整轮作废）

| ID | 动作 | 断言 |
|---|---|---|
| P1 | `browser_status` | 输出含 `engine:`、`port: 18765`、`protocol: 3` 三行 |
| P2 | `browser_status` | `pairing:` 行形如 `^127\.0\.0\.1:18765#[0-9a-f]{64}$` |
| P3 | `browser_status` | 存在 `client …` 行且方括号内含 `debugger` |
| P4 | `browser_tabs` | 至少 1 个 http(s) 标签页可用 |
| P5 | §0.5 三行 | 服务端 `2.3.0` + 扩展 `edge/2.3.0` |

任一失败：立即输出「环境未就绪 + P<id> 的原始返回」并停止。

## 2. 用例

### T1 控制平面与设置页

- **目标**：插件监听、配对串可取、token 可轮换
- **步骤**
  1. `browser_status`（取 `pairing` 作为 P）
  2. shell：`curl.exe -s http://127.0.0.1:18765/pairing`
  3. shell：`Get-Content "$env:USERPROFILE\.dsh\browser-pilot\ws-token"`
- **断言**
  - `P` 里 `#` 后的 64 hex == 步骤 3 文件内容（去空白）
  - 步骤 2 的 JSON 含 `pairing` 字段，值与 `P` 相同
  - 若文件不存在 → 说明跑的是 2.0.0（见 §0.5），按 FAIL(部署) 记
- **不做**：不点「重新生成」（会踢掉现有连接），除非用户明确要求

### T2 扩展装载与 debugger 能力

- **目标**：扩展版本/权限到位（2.1.0 及以前这里是坏的）
- **步骤**
  1. shell：`Select-String -Path "<repo>\extension\manifest.json" -Pattern '"version"|"debugger"|optional_permissions'`
  2. `browser_screenshot {file:"<已存在目录>/t2.png"}`（普通 http 页）
- **断言**
  - manifest `version == "2.3.0"`，`permissions` 含 `"debugger"`，且**没有** `optional_permissions` 键
  - 步骤 2 返回 `^[A-Z]:\\.+\.png \(\d+x\d+, ~\d+ KB\)$`；文件存在且 > 0 字节
  - 步骤 2 不返回 `CDP_DISABLED`、不返回裸 `ENOENT`
- **只读**：不修改用户浏览器设置
- **注**：父目录不存在时应得到 `BAD_REQUEST: cannot write …`，不是 `ENOENT`

### T3 配对与握手（含反例）

- **目标**：token 正确则连上，错误则**绝不**假成功
- **步骤**
  1. 读 `browser_status` 的 `extension:` 行与 client 行
  2. 反例：需要改扩展 storage，属破坏性 → 默认**跳过**，标 `SKIPPED(env)`，不扣分
- **断言**
  - `extension: connected`
  - client 行的 `version` == `2.3.0`，`browser` ∈ {`edge`,`chrome`}

### T4 读页面链路

- **目标**：注入与页面级 RPC 正常
- **步骤**（在自开标签 T 上）
  1. `browser_navigate {url:"https://example.com", newTab:true}` → 记返回里的 tabId 为 `T`
  2. `browser_page_info {tabId:T}`
  3. `browser_get_text {tabId:T, maxChars:2000}`
- **断言**
  - 1 返回 `^opened https://example\.com/ in tab (\d+)$`（**注意尾斜杠**：URL 经 `new URL().href` 归一化），且解析出的 id 与后续 `browser_tabs` 里的新标签一致
  - 2 `url` host == `example.com`，`readyState` ∈ {`interactive`,`complete`}
  - 3 文本非空，含 `documentation examples`（2026-12 起 example.com 的正文已换成多语言声明，**不再有** `Example Domain` 正文；标题仍叫 Example Domain，不要拿它当正文断言）
- **不返回**：`UNSUPPORTED_PAGE`、`FRAME_MISSING`

### T5 标签页语义（覆盖 vs 新开）

- **目标**：默认原地导航、显式 `newTab` 才新建、新标签成为后续默认目标、非 http(s) 被拒
- **步骤**
  1. 在 T 上 `browser_navigate {url:"https://www.bing.com"}`（**不带** newTab）
  2. `browser_page_info {tabId:T}`
  3. `browser_navigate {url:"https://example.com", newTab:true}`
  4. **不带 tabId** 调 `browser_get_text {}`，再 `browser_tabs`
  5. `browser_navigate {url:"edge://extensions"}`
- **断言**
  - 1 返回 `navigated to https://(www|cn)\.bing\.com/`（国内会 301 到 `cn.bing.com`），且 `title:` 是**新页**的标题
  - 2 `tabId` 仍 == `T`，host 属于 bing（原页面被替换，标签没换）
  - 3 返回 `^opened https://example\.com/ in tab (\d+)$`，且新 id ≠ `T`
  - 4 那次不带 tabId 的读取必须落在**新标签**上（这是"新标签成为默认目标"的验证点）
  - 5 `code == "GUARD_BLOCKED"`，`message` 含 `navigation is refused`
- **destructive: true**

### T6 点击与受控输入

- **目标**：真改 DOM 状态，React 受控输入不丢字
- **步骤**（自开标签）
  1. `browser_navigate {url:"https://github.com", newTab:true}` → 记 id 为 `G`，然后 **`browser_use {tabId:G}`**（`browser_snapshot` 没有 tabId 参数）
  2. `browser_snapshot {pattern:"search", limit:30}` → 点开搜索的按钮 `e<N>`（`Open quick search dialog`）
  3. `browser_page_query {op:"count", selector:"#__primerPortalRoot__ input"}` → 断言 `count >= 1`
  4. `browser_type_text {selector:"#__primerPortalRoot__ input", text:"dsh-browser-pilot"}`
  5. `browser_page_query {op:"query", selector:"#__primerPortalRoot__ input", prop:"value", tabId:G}`
  6. `browser_press_key {selector:"#__primerPortalRoot__ input", combo:"ENTER"}`
  7. `browser_wait_for {urlMatch:"/search", timeoutSec:15}`
- **断言**
  - 4 返回 `^typed 17 characters`
  - 5 的输出文本**整串等于** `dsh-browser-pilot`（`prop:"value"` 直接回读字符串，没有引号/JSON 包装；不是只剩最后一个字符）
  - 7 返回 `matched after \d+ms`
- **失败即缺陷**：受控输入丢值说明事件派发退回了 `.value =` 赋值

### T7 截图（视口 / 整页）

- **目标**：CDP 截图与落盘（含自动建目录）
- **步骤**
  1. `browser_screenshot {tabId:T, file:"<新目录>/viewport.png"}`（目录**故意不存在**）
  2. `browser_screenshot {tabId:T, fullPage:true, file:"<同一新目录>/fullpage.png"}`
  3. shell：核对两个文件大小
- **断言**
  - 1 形如 `路径 (WxH, ~N KB)`，且**不含** `, full page`；目录被自动创建
  - 2 含 `, full page`，且高度 > 步骤 1 的高度
  - 两文件均 > 10 KB；`viewport.png` 与 `fullpage.png` 的**魔数都是 `89504e47`**（2.2.1 之前 `fullPage` 默认 JPEG，会往 `.png` 里写 `ffd8ff`）

### T8 三道安全闸门

- **目标**：危险动作必须显式开闸，且拒绝留痕
- **步骤与断言**
  1. `browser_run_js {code:"1+1"}`（无 `allowCdp`）→ `code=="GUARD_BLOCKED"` 且 message 含 `needs allowCdp:true`
  2. 同调用带 `allowCdp:true` → 文本含 `2` 与 `[executed through CDP]`
  3. `browser_page_query {op:"cookies"}`（无 `allowSensitive`）→ `GUARD_BLOCKED` 且 message 含 `needs allowSensitive: true`
  4. 同调用带 `allowSensitive:true` → 返回 `cookies` 数组与 `count`（**只报数量**）
  5. `browser_upload {selector:"input[type=file]", files:["C:\\Windows\\win.ini"]}` → `UPLOAD_DENIED`，message 含该路径
  6. shell：`Get-Content "$env:USERPROFILE\.dsh\browser-pilot\audit.log" -Tail 3` → 含 `"verdict":"deny"` **且 `ts` 是今天**
- **说明**：5 的拒绝发生在碰页面之前，`selector` 是否存在不影响判定。6 只看最后一行——若 `ts` 不是今天，说明审计写去了别的目录（2.0.0 的 `browser-bridge`），按 FAIL(部署) 记。

  7. shell：同一份日志里应有 `"action":"page.runJs"` 与 `"action":"page.cookies"` 的 deny 行（2.2.1 只记 `upload`，另外两道闸门拒绝不留痕）

### T9 错误路径与保护

- **目标**：错误是可读错误码，且不会误关用户的标签
- **步骤与断言**
  1. `browser_navigate {url:"edge://version", newTab:true}` → `GUARD_BLOCKED`（导航层就被拒）
  2. 在 **用户自己已经开着的** `edge://` 标签上 `browser_get_text {tabId:该标签}` → `UNSUPPORTED_PAGE`，message 含 `cannot be scripted`。**没有这种标签就标 SKIPPED(env)**——T9.1 已经禁止自建，别为了这条去绕闸门
  3. 在自己开的标签 `C` 上跑 `browser_batch {tabId:C, steps:'[{"method":"tabs.close","params":{"allowClose":false}}]'}` → `GUARD_BLOCKED`，`browser_tabs` 里 `C` 仍在
  4. 同调用去掉 `allowClose:false`、改为 `params:{"allowClose":true}` → `C` 消失
- **destructive: true**（只允许关自开标签；用户原有标签一律不准关）
- **语义坑（2.2.1 已修一个、剩一个设计如此）**
  - `tabId` 放 batch 顶层（推荐）或放进 step 的 `params` 都生效；**2.2.1 之前只认顶层**，`params.tabId` 被静默忽略并按"记住的标签"关——曾因此关错标签
  - `extension` 引擎**只在"窗口里最后一个标签"时**才拒绝无 `allowClose` 的关闭；想验拒绝必须显式传 `allowClose:false`。`uia` 引擎则是无条件拒绝

### T10 长挂模式与调试横幅

- **目标**：30 秒空闲 detach 与长挂常驻的差别
- **步骤**（`browser_batch` 会回传每步 payload，所以 `debugger.status` 现在可读）
  1. `browser_screenshot {tabId:T, fullPage:true}`（起一次 CDP attach）
  2. 等 40 秒（shell `Start-Sleep 40`），`browser_batch {tabId:T, steps:'[{"method":"debugger.status","params":{}}]'}` → 读第二行的 JSON
  3. `browser_batch {tabId:T, steps:'[{"method":"debugger.attach","params":{"hold":true}}]'}`
  4. 等 40 秒，再 `debugger.status`
  5. `browser_batch {tabId:T, steps:'[{"method":"debugger.detach","params":{}}]'}`，再 `debugger.status`
- **断言**
  - `debugger.status` 的字段是 `permission` / `attached`（tabId 数组）/ `held` / `targets`
  - 2 的 `attached` 不含 `T`（已空闲 detach），`permission == true`
  - 4 的 `attached` 含 `T`（长挂期间不 detach）
  - 5 之后 `attached` 不含 `T`
- **可交互项**：横幅本身（「正在调试此浏览器」）需要人眼确认，标注 `MANUAL`，不计入自动结论

### T11 引擎切换与断线重连

- **目标**：`engine` 真的换通路，降级能力说清楚
- **步骤**
  1. `browser_status` 记基线 `active`
  2. 切引擎。本机 curl 不带 `Origin` 头是允许的：
     `curl.exe -s -X POST http://127.0.0.1:18765/engine -H "content-type: application/json" -d "{\"engine\":\"uia\"}"`
  3. `browser_status` → `engine: uia (active: uia)`
  4. `browser_tabs` → 1-based 索引模型，且**只列真标签页**（数量应与 `engine:extension` 下的标签数一致，不含 `第 N 页` 这类页面内分页器）；挑一个索引 `U`，`browser_get_text {tabId:U}` → 返回正文
  5. `browser_get_text {}`（不带 tabId，且上次记忆的是扩展的大 tabId）→ `TAB_NOT_FOUND`，message 含 `only reach tabs 1..`（上限来自实际标签数，2.2.2 起不再写死 9）
  6. `browser_run_js {code:"1", allowCdp:true}` → `ENGINE_UNSUPPORTED`，message 含 `not available with engine:'uia'`
  7. 同样方式切回 `{"engine":"extension"}` → `browser_status` 的 `active == extension` 且 `extension: connected`
- **注意**
  - 切到 `uia` 后 `extension:` 行**仍显示 connected**（WebSocket 未断，只是工具不走扩展），报告里写明，不要判成"切换失败"
  - `uia` 的 `tabId` 是**窗口内 1-based 索引**，与扩展的 tab id 不通用；UIA 也不加 `--force-renderer-accessibility`，读到后台标签时可能报 `FRAME_MISSING: no Document node found …`——把窗口切前台再试，仍失败按环境限制记
  - `uia` 下 `browser_tabs` 的标题带内存占用后缀（`… - 内存使用量 - 165 MB`），比对标题要用包含匹配

## 3. 报告格式（唯一允许的输出）

```
结论：PASS 9 / FAIL 2 / MANUAL 1 / SKIPPED 1
环境：edge 1xx · 服务端 2.3.0 · 扩展 2.3.0 · engine auto→extension · 日期
```

| ID | 结果 | 断言点 | 证据（≤200 字符） |
|---|---|---|---|
| T1 | PASS | pairing == ws-token | — |
| T5 | FAIL | step3 未返回 opened | `navigated to https://example.com/`（预期 opened …） |

规则：一行一条；`FAIL` 必须带证据；`MANUAL`/`SKIPPED` 必须写原因；不要贴整段 JSON。

## 4. 目标任务总表

| ID | 测什么（一句话任务） | 核心断言 | 破坏性 | 依赖 |
|---|---|---|---|---|
| P | 环境自检：桥在听、配对串合法、扩展带 debugger、有可用标签页、**版本对得上** | `pairing` 匹配 64hex + client 含 `debugger` + 服务端/扩展都 `2.3.0` | 否 | — |
| T1 | 控制平面：配对串可取且与 `ws-token` 一致 | `/pairing` == 文件内容 | 否 | P |
| T2 | 扩展装载：2.3.0 且 debugger 是**必需**权限，截图通路可用 | manifest 无 `optional_permissions` + 截图文件非空 | 否 | P |
| T3 | 配对结果正确：连上即 `connected`，版本/浏览器可核 | `extension: connected` + `edge/2.3.0` | 否 | T1 |
| T4 | 页面读链路：导航→信息→正文 | 正文非空 + host 正确 + `opened … in tab N` 带尾斜杠 | 否 | P |
| T5 | 标签页语义：默认原地覆盖、`newTab` 才新建、新标签接管默认目标、非 http(s) 被拒 | tabId 不变 + `opened … in tab N` + 后续无 tabId 调用落在新标签 + `GUARD_BLOCKED` | 是 | T4 |
| T6 | 输入与点击：React 受控输入整串保留、点击命中 | 输入框 `value` == 全串 + `matched after` | 是 | P |
| T7 | 截图：视口与整页尺寸不同、目录自动创建 | 整页高度 > 视口高度 | 否 | T2 |
| T8 | 安全闸门：`allowCdp` / `allowSensitive` / 上传白名单 + 审计留痕 | 三条拒绝码 + 今日 `"verdict":"deny"` | 是 | P |
| T9 | 错误路径：`edge://` 被拒、无标签报错、不误关别人的标签 | `UNSUPPORTED_PAGE` + `GUARD_BLOCKED` + 目标标签仍在 | 是 | P |
| T10 | 生命周期：30 秒空闲 detach vs 长挂常驻 | `attached` 先掉后不掉，detach 后掉 | 否 | T2 |
| T11 | 引擎切换：uia 有降级能力、切回扩展恢复 | `active: uia` 时 `runJs` 报 `ENGINE_UNSUPPORTED`、页码越界报 `TAB_NOT_FOUND` | 否 | P |

**一句话目标**：证明 DSH 能通过回环 WebSocket 驱动真实浏览器完成 读→写→截图 的闭环，且危险动作必须显式开闸、失败必须以可读错误码呈现、不会误伤用户已打开的标签页。

## 5. 2.2.1 修掉的缺陷 → 抓它的用例

| 缺陷 | 症状 | 覆盖用例 |
|---|---|---|
| `tabs.open` 返回原始 `chrome.tabs.Tab`（字段 `id`） | `opened … in tab ?`，新标签不进入"记住的目标" | T4.1 / T5.3 / T5.4 |
| `page.navigate` 用 `readyState` 判定新导航 | 返回**上一页**的 URL 与标题 | T5.1 |
| `browser_batch` 丢弃每步 payload | `debugger.status` 无法观测 | T10 |
| `tabs.close` 只读 envelope 的 tabId | `params.tabId` 被忽略，关错标签 | T9.3 / T9.4 |
| `uia` 引擎把扩展 tabId 当索引 | `INTERNAL: no Document node found` | T11.4 / T11.5 |
| 截图不建父目录 | 裸 `ENOENT` | T7.1 |

### 2.2.2 修掉的缺陷（本轮实测发现）

| 缺陷 | 症状 | 覆盖用例 |
|---|---|---|
| CDP 命令无超时，detach 后不重试 | `INTERNAL: Page.captureScreenshot: Detached while handling command`，随后 60 秒挂死 | T7.1 / T10.1 |
| `uia` 把页面内分页器也算成标签页 | `browser_tabs` 返回 33 项（含 `第 N 页`），真实页面在末尾 | T11.4 |
| `uia` 的 tabId 上限写死 9 | 列表给 33 项、读取只认 9 项，索引与内容错位 | T11.4 / T11.5 |
| `fullPage` 默认 JPEG 却写进 `.png` | 文件魔数 `ffd8ff`（JPEG）冒充 PNG | T7.1 / T7.2 |
| 审计只覆盖 upload | `runJs` / `cookies` 的 `GUARD_BLOCKED` 不留痕 | T8.7 |
| `browser_page_info` 偶发 `viewport: 0x0` | 布局未完成时读到 innerWidth=0，工具不重试 | T4.2 |
