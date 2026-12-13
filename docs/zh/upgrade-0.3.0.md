# dsh-browser-pilot × DSH 0.3.0-rc.1：兼容性测试与修复计划书

- 被测运行时：`@deepseek-ai/dsh@0.3.0-rc.1`（桌面版 `Deepseek Harness.exe`，Electron 44.11.5，内置 Node 24.22.3）
- 被测插件：`dsh-browser-pilot@2.5.1`
- 测试日期：2026-12-13
- 结论：**运行期代码完全兼容 0.3，唯一阻断是 `engines.dsh` 版本声明过期**

---

## 一、摘要

| 项 | 结果 |
| --- | --- |
| 症状 | 升级到 0.3 后插件整体消失：24 个 `browser_*` 工具不可见，设置页 `Settings → Plugins → dsh-browser-pilot` 也不出现 |
| 根因 | `engines.dsh` 的上界是 `<0.3.0-0`，node-semver 的预发布规则把 `0.3.0-rc.1` 判为不满足；DSH 在 **bundle 组装阶段**整体跳过，插件从未被 mount |
| 失败层级 | 加载期（版本门），**不是**运行期崩溃、不是 API 不兼容 |
| 运行期兼容性 | 24 个工具在 0.3 的 `defineTool` 下全部注册成功；client half 的 `configForms` / `settings.section` / `plugins.row.config` 契约未变 |
| 修复量 | 一个字段：`engines.dsh`（及同步的 `peerDependencies["@deepseek-ai/dsh-tools"]`） |
| 修复版本 | `2.5.2` |
| 风险 | 低。不需要改任何 `lib/`、`src/`、`extension/` 代码 |

---

## 二、症状与复现

### 2.1 用户可见症状

1. DSH 升级到 0.3.0-rc.1 后，新会话里 `browser_*` 系列工具全部消失，模型无法调用。
2. 插件管理页面里 `dsh-browser-pilot` 一行状态为不活跃。
3. `~/.dsh/browser-pilot/audit.log` 最后一条记录停在升级前（2026-12-13T06:03:55Z），此后无任何新条目 —— 说明 `apply()` 从未执行。
4. 插件自带的 loopback WebSocket 端口 `18765` 在桌面版进程里没有监听。

### 2.2 最小复现

```powershell
# 桌面版自带 CLI（不要用 PATH 里 npm 装的旧 dsh）
$dsh = "E:\software\Deepseek Harness\resources\runtime\cli\bin\dsh.cmd"

$dsh plugin --profile __probe add "link:C:/Users/xkzm/Desktop/Deepseek Harnesss/dsh-browser-bridge"
```

输出（节选，原文一行）：

```
dsh: installation rejected: Plugin dsh-browser-pilot@2.5.1 is incompatible with dsh 0.3.0-rc.1:
requirements {"engines.dsh":">=0.1.0-rc.1 <0.2.0 || >=0.1.5-rc.1 <0.1.6 || >=0.2.0-rc.1 <0.2.2-0 || >=0.2.1-rc.1 <0.2.2 || >=0.2.2-rc.1 <0.3.0-0"}.
Running it may cause crashes or data loss.
dsh: nothing was installed.
```

同一拒绝也发生在已有 profile 的启动期：`dsh: skipping profile bundle "dsh-browser-pilot": <reason>`，被跳过的 bundle 不产生任何 plugin 行，所以连「一行被禁用」都看不到 —— 这就是「插件凭空消失」的机制。

### 2.3 排除法

| 观察 | 结论 |
| --- | --- |
| 拒绝信息里的 `requirements` 只有 `engines.dsh`，没有 peer 项 | 版本门由 `engines.dsh` 单独决定（DSH 文档：`engines.dsh` 存在时 peer 被忽略） |
| `--dump-config` 组合后没有语法错误 | `cordis.patch.yml` 的 `insert` 语法合法 |
| 用 `allow-version` 豁免后能装、能组合 | 版本门是唯一闸口 |
| 豁免后 mount 成功、端口监听、扩展握手建立 | 运行期无第二层破坏 |

---

## 三、根因分析

### 3.1 为什么 `<0.3.0-0` 排除了 `0.3.0-rc.1`

node-semver 有一条常被忽略的规则：**一个预发布版本只有当范围里存在「比较符两侧元组与该版本 `major.minor.patch` 完全一致、且比较符自带预发布标签」时才会参与匹配。**

- `0.3.0-rc.1` 的元组是 `0.3.0`。
- 原范围里覆盖 0.3 的比较符是 `<0.3.0-0`，元组一致、也带预发布标签 —— 但它是**上界**，`0.3.0-rc.1 < 0.3.0-0` 为假（`0` 是预发布里最小的一段）。
- 范围内没有任何 `>=0.3.0-…` 的下界，于是 `0.3.0-rc.1` 被判为不满足。

这正是 2.5.1 为了「挡掉 0.3.0」而写的上界，在 0.3 真出现时反向伤害了自己。

### 3.2 原范围与候选范围的实测矩阵

用 DSH 自带 semver 7.8.6 跑 `satisfies()`：

| 版本 | 2.5.1 原范围 | 拟用新范围 |
| --- | --- | --- |
| 0.1.0-rc.1 | PASS | PASS |
| 0.1.5-rc.1 | PASS | PASS |
| 0.2.0-rc.1 | PASS | PASS |
| 0.2.1 | PASS | PASS |
| 0.2.2-rc.1 | PASS | PASS |
| 0.2.2 | PASS | PASS |
| 0.2.9 | PASS | PASS |
| **0.3.0-rc.1** | **fail** | **PASS** |
| **0.3.0** | **fail** | **PASS** |
| **0.3.1** | **fail** | **PASS** |
| 0.4.0-rc.1 | fail | fail |
| 0.4.0 | fail | fail |

拟用新范围：

```
>=0.1.0-rc.1 <0.2.0 || >=0.1.5-rc.1 <0.1.6 || >=0.2.0-rc.1 <0.2.2-0 || >=0.2.1-rc.1 <0.2.2 || >=0.2.2-rc.1 <0.3.0 || >=0.3.0-rc.1 <0.4.0-0
```

相对 2.5.1 只有两处改动：`<0.3.0-0` → `<0.3.0`，并追加 `|| >=0.3.0-rc.1 <0.4.0-0`。保留分段是为了让 `0.2.2-rc.1` 这类预发布仍能命中 —— 直接写 `>=0.2.0-rc.1 <0.3.0` 会把 `0.2.2-rc.1` 漏掉，因为 `0.2.2-rc.1` 的元组 `0.2.2` 在范围内没有对应的预发布比较符。

---

## 四、兼容面审计

逐项把插件用到的 DSH 表面与 0.3 的实际契约对照。**结论：无一处需要改代码。**

| 表面 | 插件用法 | 0.3.0-rc.1 现状 | 结论 |
| --- | --- | --- | --- |
| `engines.dsh` | 上界 `<0.3.0-0` | 运行时 `0.3.0-rc.1` | **不通过（唯一阻断）** |
| `peerDependencies["@deepseek-ai/dsh-tools"]` | 同上范围 | 安装的 `dsh-tools` 为 `0.3.0-rc.1` | 随 `engines.dsh` 一并放宽 |
| `peerDependencies["@deepseek-ai/schemastery"]` | `^3.18.0` | 安装 `3.20.0` | 通过 |
| `inject = ['tools']` | 硬依赖 host `tools` 服务 | `include:tools` active | 通过 |
| `ctx.tools.register(tool)` | 返回 disposer | 签名不变：`register(tool: ToolDefinition): () => void` | 通过 |
| `defineTool({...})` | 24 处调用 | 仍在导出列表，arity 1 | 通过 |
| `ToolDefinition.output` | `{ schema, render }` | `ToolOutputDefinition { schema, render, presentationMeta? }` | 通过 |
| `ToolDefinition.timeoutMs` | 每工具传入 | 仍在接口上（可选） | 通过 |
| `parameters` 嵌套对象 | 24 个工具的参数 schema | 0.3 会校验：嵌套 object 必须显式 `additionalProperties` | 通过（实测 24/24 注册成功） |
| `ctx.effect(fn, label)` | mount 与设置页注册 | Cordis 4.2.0，签名不变 | 通过 |
| `ctx.logger.info/warn/error` | 启动日志 | 不变 | 通过 |
| schemastery `Config` | `z.object` / `z.union` / `z.const` / `.volatile()` | `3.20.0`，`volatile()` 可用 | 通过 |
| client `inject = ['slots','locale','configForms']` | 设置页 | 三个服务都在（`configForms` 未进 inspect 目录但实现存在） | 通过 |
| `ctx.configForms.get(ns)` / `.whileServed(ns, cb)` | 设置页表单 | 实现一致 | 通过 |
| `form.mutate(ops, revision)` | 写配置 | 返回 `Promise<boolean>`，`false` 表示冲突 | 通过 |
| slot `settings.section` / `settings.section.icon` | 设置页入口 | 均存在，注册项 `id` / `order` / `label` | 通过 |
| slot `plugins.row.config` | 插件行卡片 | 存在（`dsh-experimental-inspector` 同样用法） | 通过 |
| `cordis.patch.yml` 的 `insert` | 单行 insert | YAML 1.2 校验下合法 | 通过 |

### 4.1 决定性验证：24 个工具在 0.3 的 `defineTool` 下全部注册

把插件的 `lib/tools.js` 用模块解析钩子重定向到 0.3 的 `@deepseek-ai/dsh-tools`，用一个只收集 `register()` 调用的假 ctx 跑一遍 `registerTools()`：

```
REGISTERED 24 tools, disposers=24
  - browser_use … browser_status   （24 项全列）
```

0.3 的 `defineTool` 会在注册时校验 `parameters` 的 JSON Schema（嵌套 object 缺 `additionalProperties` 会抛 `JsonSchemaError`）。24 个工具无一抛错，说明参数声明合规。

### 4.2 版本门豁免后的端到端证据

在临时 profile（`@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-web-app` + `dsh-browser-pilot`）里：

1. `dsh plugin --profile __probe allow-version dsh-browser-pilot@2.5.1 --dsh-version 0.3.0-rc.1 --accept-risk` 通过；
2. 重新 `add` 成功，`--dump-config` 组合出插件行与完整 config（`timeoutMs` / `engine` / `wsPort` / `allowedExtensionIds` / `uploadRoots` / `maxUploadBytes` / `scriptPath` / `token`）；
3. 启动 web 实例后 `127.0.0.1:18765` 处于 `Listen`；
4. 已安装的浏览器扩展自动连上该端口（`Established`），说明 token + Origin 握手正常；
5. 关闭该实例后端口释放。

**这证明：把版本门放开，插件在 0.3 上功能完整。**

> 豁免（`allow-version`）只用于定位问题，它不是修复：它把风险接受写在本地 profile 里，任何其他用户、任何其他 profile 仍然会被拒。修复必须落在 `engines.dsh`。

### 4.3 与 0.3 升级指南逐条对照

读过 `docs/upgrade-guide/README.md` 索引（394 行，24 个版本段），并精读了可能与插件表面相交的 4 篇：

| 指南 | 是否影响本插件 |
| --- | --- |
| `v0.3.0-alpha.1/client-ui-rewind-removed` | 否，插件不用 `ctx.rewind` |
| `v0.2.3-alpha.2/tool-registry-roots` | 否，插件只用 `ctx.tools.register`，未用 `setExecutor` / `register(tool,{when})` |
| `v0.2.3-alpha.2/bundle-row-package-selection` | 否，插件行由自己的 bundle 插入，包由 profile 的 `node_modules` 解析 |
| `v0.2.2-rc.3/cordis-loader-entry-validation` | 否，`cordis.patch.yml` 在 YAML 1.2 下合法 |
| `v0.2.2-rc.2/client-module-metadata` | **部分**：见下节「非阻断差异」 |

---

## 五、非阻断差异（不修，但要记录）

1. **`output.schema` 里的 `required: true` 不是合法 JSON Schema。**
   `lib/tools.js` 的 `TEXT_OUTPUT.schema` 写作 `properties: { text: { type: 'string', required: true } }`，而 JSON Schema 的 `required` 应是 object 层的字符串数组。
   0.3 的 `assertSupportedJsonSchema()` 会明确拒绝它：
   ```
   JsonSchemaError: unsupported JSON schema: schema.properties.text.required is not supported on type "string"
   ```
   但 `defineTool()` 目前**不校验** `output.schema`，运行时 `validateJsonSchemaValue()` 也放行，所以现在不影响使用。**若后续版本开始在注册时校验 output schema，插件会立刻加载失败** —— 建议在 2.5.3 或 2.6.0 里改成
   ```js
   { type: 'object', additionalProperties: false, properties: { text: { type: 'string' } }, required: ['text'] }
   ```

2. **样式注入用的是旧 preset 的约定。**
   `src/client/ui.js` 的 `ensureStyles()` 注入 `<style data-plugin-css="…">`。0.3 的 Modules 已改为 `meta.stylesheets` + `data-plugin` / `data-path`，不再管理 `data-plugin-css`。旧约定仍能工作（插件自己创建、自己查询），代价是禁用或热替换插件后样式残留到刷新为止。可接受，暂不处理。

3. **`configForms` 未出现在 `cordis_inspect` 的 client Service 目录里。**
   这是 inspect 目录的收录范围问题，不是服务缺失：`@deepseek-ai/dsh-client-ui-settings/lib/client.js` 里 `get(entryId)` / `whileServed(namespaces, register)` 的实现与插件用法逐字一致。

---

## 六、修复计划

### 阶段 0：准备（无副作用）

- 记录基线：`2.5.1`，npm `latest` 指向它，sha1 `dcb80a74…`。
- 确认工作区干净（`git status` 无改动）。

### 阶段 1：改版本声明（唯一代码改动）

`package.json`：

```jsonc
{
  "version": "2.5.2",
  "engines": {
    "node": ">=20",
    "dsh": ">=0.1.0-rc.1 <0.2.0 || >=0.1.5-rc.1 <0.1.6 || >=0.2.0-rc.1 <0.2.2-0 || >=0.2.1-rc.1 <0.2.2 || >=0.2.2-rc.1 <0.3.0 || >=0.3.0-rc.1 <0.4.0-0"
  },
  "peerDependencies": {
    "@deepseek-ai/dsh-tools": "（与 engines.dsh 同值）",
    "@deepseek-ai/schemastery": "^3.18.0"
  }
}
```

两处必须同值：`engines.dsh` 存在时 DSH 只读它，但 pnpm 的 peer 警告和第三方审计工具读 `peerDependencies`，不同步会给出误导性的不兼容提示。

不改 `lib/`、`src/`、`extension/`：它们是构建产物或运行期代码，与本次问题无关。

### 阶段 2：本地验证（发布前必须全绿）

```powershell
npm run build      # 产物与 src 一致
npm run verify     # 25 项扩展/产物检查
npm run typecheck  # tsc --noEmit
npm run lint       # biome，92 文件
npm test           # 204 条单测
```

外加本次专属的回归：

```powershell
# 版本门：必须通过（0.3.0-rc.1 被接受）
$dsh plugin --profile __v03 add "link:$PWD"

# 版本门：0.4.0-rc.1 必须仍被拒（防止把上界写丢）
```

### 阶段 3：发布

1. `npm publish`（`prepublishOnly` 会重跑 build + verify + test）。
2. 打 tag `v2.5.2`，建 GitHub Release，附件名保持**不带版本**的 `dsh-browser-pilot.tgz`，让市场条目里的 `releases/latest/download/…` 永久有效。
3. 校验发布产物而不是发布命令的回显：
   - `dist-tags.latest === "2.5.2"`
   - `dist.tarball` 可 200 下载
   - 解包后 `package.json` 的 `engines.dsh` 是新范围
   - tarball 的 sha1 与本地 `npm pack` 一致

   > 新版本发布可能短暂进入 staging 队列（`latest` 先指向占位包、tarball 404）。判据只能是上面三条，不是 `npm publish` 的退出码。

### 阶段 4：本机 profile 升级

```powershell
dsh plugin --profile desktop remove dsh-browser-pilot
dsh plugin --profile desktop add dsh-browser-pilot@2.5.2
```

若 desktop 里此前为定位问题加过版本豁免，一并清掉，避免它掩盖真实的兼容性判定：

```powershell
dsh plugin --profile desktop allow-version --list      # 确认没有残留
```

### 阶段 5：重启并端到端确认

重启桌面版后逐条确认：

1. 插件管理页里 `dsh-browser-pilot` 行为 active，版本显示 `2.5.2`；
2. 新会话的工具列表里出现 24 个 `browser_*`；
3. `127.0.0.1:18765` 在 `Listen`；
4. 浏览器扩展弹出面板显示已连接，配对串一致；
5. 实际跑一次 `browser_tabs` 与一次 `browser_snapshot`，返回真实标签页与页面内容；
6. `Settings → Plugins → dsh-browser-pilot` 能打开，`engine` 与 `wsPort` 可写。

### 阶段 6：市场条目（可选）

插件市场条目（`data/plugins/xkzm123__dsh-browser-pilot.yml`）里描述的是能力，不含版本号，无需改动。若 PR 仍开着，可在描述里补一句「支持 DSH 0.3」，但非必须。

---

## 七、回滚方案

| 触发条件 | 动作 |
| --- | --- |
| 五条命令任一失败 | 不发布；`git checkout package.json` 回到 2.5.1 |
| npm 已发但 tarball 不可用 | 不发 GitHub Release；修好后发 2.5.3（同版本重发会 409） |
| 桌面版重启后插件报错 | `dsh plugin --profile desktop remove dsh-browser-pilot`，回到 2.5.1 + `allow-version` 临时豁免，同时收集 `dsh: skipping profile bundle` 日志 |
| 0.3 出现运行期回归 | 把上界收回到 `<0.3.0`，发 2.5.3，并在 README 标注「0.3 暂不支持」 |

---

## 八、后续改进（防复发）

1. **`engines.dsh` 用开区间写法，不写死上界。** 当前写法每次 DSH 发版都要跟。建议改成「下界 + 主版本内开区间」，并在 CI 里加一条 `satisfies(runningVersion, range)` 的自检。
2. **把版本门做成 CI 任务。** 在 `scripts/` 加一个 `check-dsh-range.mjs`：读 `package.json` 的 `engines.dsh`，对一组代表版本（含各段预发布）跑 `semver.satisfies`，把结果表打印出来。这样改范围时不会手滑漏掉某个预发布段。
3. **修 `TEXT_OUTPUT.schema` 的非标准 `required`。** 见第五节第 1 条，属于定时炸弹。
4. **订阅 DSH 的 `docs/upgrade-guide`。** 每次 DSH 发版先读索引里与本插件表面（tools / slots / configForms / client modules）相交的条目，再决定是否放宽 `engines.dsh`。

---

## 九、已执行的验证结果

阶段 1 与阶段 2 已在本工作区完成，结果如下。

| 步骤 | 命令 | 结果 |
| --- | --- | --- |
| 构建 | `npm run build` | `build: OK (16 files, v2.5.2)` |
| 产物校验 | `npm run verify` | `OK (25 checks)` |
| 类型 | `npm run typecheck` | 通过，无输出 |
| 静态检查 | `npm run lint` | `Checked 92 files … No fixes applied` |
| 单测 | `npm test` | `tests 204 / pass 204 / fail 0` |
| 版本门（0.3） | `dsh plugin --profile __v03ok add "link:<repo>"` | 通过，无 `installation rejected` |
| 组合树 | `dsh --profile __v03ok --dump-config` | 出现 `# == dsh-browser-pilot` 段与完整 config |

改动范围（`git diff --stat`，12 文件 / 17 增 17 删）：

```
 package.json                      | 6 +++---   version + engines.dsh + peer 范围
 lib/version.js                    | 2 +-       构建产物
 extension/manifest.json           | 2 +-       构建产物
 extension/*.js (4)                | 各 2–4 行   构建产物中的版本常量
 README{,.en,.ja,.ru}.md (4)       | 各 2 +-     npm pack 产物文件名 2.5.1 → 2.5.2
 docs/zh/tutorial.md               | 6 +++---    同上
 docs/zh/upgrade-0.3.0.md          | 新增        本文档
```

源码层面**零改动**：`lib/index.js`、`lib/tools.js`、`src/**` 未动，符合「产物由构建生成」的约束。

阶段 3 及以后（`npm publish`、打 tag、建 Release、升级本机 profile、重启端到端确认）尚未执行。

---

## 附录：本次测试用到的命令

```powershell
# 运行时版本（权威来源）
$env:DSH_INSTALL_DIR   # …\app.asar\dsh\node_modules\@deepseek-ai\dsh
Get-Content "$env:DSH_INSTALL_DIR\package.json" | ConvertFrom-Json | Select version

# 组合树（不 mount）
dsh --profile __probe --dump-config

# 版本门复现
dsh plugin --profile __probe add "link:C:/…/dsh-browser-bridge"

# 豁免（仅诊断用）
dsh plugin --profile __probe allow-version dsh-browser-pilot@2.5.1 --dsh-version 0.3.0-rc.1 --accept-risk

# 端口与握手
Get-NetTCPConnection -LocalPort 18765
```
