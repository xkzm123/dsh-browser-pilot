/**
 * Dictionaries for both settings surfaces.
 *
 * `NS` is the locale namespace the loader entry registers; the section and the
 * row card both ask for it. A missing key falls back to Chinese in
 * `translator()`, so a deployment that injects no `t` still reads sensibly.
 *
 * @module dsh-browser-pilot/client/locales
 */

/** Locale namespace, also used as the slot `locale` option. */
export const NS = 'settings.browserBridge'

/** Chinese copy: the default when the host injects no translator. */
export const zh = {
  nav: '浏览器领航员',
  pageTitle: '浏览器领航员',
  pageLead:
    'browser_* 工具通过一个本地回环 WebSocket 驱动 MV3 扩展；Windows 上还可以退回 UI Automation。改动写入 profile 的 cordis.patch.yml，插件随即热重载。',
  summary: '引擎：{engine} · 上传目录：{roots}',
  engineTitle: '引擎',
  'opt.extension': '扩展（推荐）',
  'opt.uia': 'UI Automation',
  'opt.auto': '自动（优先扩展）',
  'hint.extension':
    '只走 MV3 扩展：DOM 级操作，能读文本、点元素、填表单、整页截图。扩展没连上就报 SERVER_NOT_READY，不会偷偷退回别的引擎。',
  'hint.uia': '只走 Windows UI Automation：按无障碍名点击、键入、读文本。没有 DOM、没有 cookie、不能跑 JavaScript；需要 bctl.ps1。',
  'hint.auto': '扩展连上就用扩展；否则在 Windows 上退回 UI Automation，并在结果里标明本次是回退。',
  pairTitle: '配对串',
  pairLead: '点「一键获取配对串」，页面会直接向本机桥服务读取并复制一行 host:port#token；token 只在本机使用，不要贴进任何网页。',
  pairAuto: '读不到服务端。token 存在 ~/.dsh/browser-pilot/ws-token（0600），也可以让 agent 调 browser_status 取配对串。',
  pairHint: '「重新生成」会换一个新 token，已连接的扩展立刻掉线，需要把新配对串重新粘贴一次。',
  pairGenerate: '一键获取配对串',
  pairCopy: '复制配对串',
  pairCopied: '已复制',
  pairRotate: '重新生成',
  pairLoading: '正在读取配对串…',
  pairStatusConnected: '扩展已连接：{n} 个客户端（{who}）',
  pairStatusWaiting: '服务端在跑（端口 {port}），但扩展还没连上——把配对串粘贴到 Edge 扩展弹窗。',
  pairStatusError: '读不到服务端（端口 {port}）：{error}',
  pairError: '重新生成失败：',
  copyFailed: '复制失败，请手动选中上面的配对串复制。',
  uploadTitle: '上传目录白名单',
  uploadHint:
    '每行一个绝对目录。browser_upload 只允许读这些目录里的文件；留空则拒绝所有上传。敏感目录（.ssh、.dsh、AppData 等）和凭证后缀（.pem、.key 等）即使落在白名单内也会被拒绝。',
  uploadPlaceholder: 'C:\\Users\\you\\Pictures\\upload',
  maxUploadTitle: '单文件上限（字节）',
  maxUploadHint: '默认 26214400（25 MB）。超过上限的文件在读取前就被拒绝。',
  engineLive:
    '点一下立即生效：切换只影响后续调用，不重载插件。cordis.patch.yml 里的 engine 是启动默认值，运行中的选择存在 ~/.dsh/browser-pilot/engine.json。',
  engineFailed: '切换引擎失败：',
  liveNote: '上传目录和单文件上限改动会写回 profile 的 cordis.patch.yml 并热重载插件，重挂会断开正在跑的浏览器调用。',
  readOnly: '这个部署的配置是只读的，改了也不会生效。',
  unavailable: '这个部署没有开放该插件的配置，请在 profile 的 cordis.patch.yml 里改 engine。',
  saveFailed: '宿主没有接受这次写入，值已回滚。',
  badNumber: '请输入一个正整数。',
}

/** English copy, used wherever the host binds `t` to `en`. */
export const en = {
  nav: 'Browser bridge',
  pageTitle: 'Browser bridge',
  pageLead:
    "The browser_* tools drive an MV3 extension over a loopback WebSocket, with a Windows UI Automation fallback. A change is written to the profile's cordis.patch.yml and the plugin remounts.",
  summary: 'Engine: {engine} · upload roots: {roots}',
  engineTitle: 'Engine',
  'opt.extension': 'Extension (recommended)',
  'opt.uia': 'UI Automation',
  'opt.auto': 'Automatic (prefer the extension)',
  'hint.extension':
    'Extension only: DOM-level reads, clicks, form fills and full-page screenshots. When no extension is connected it fails with SERVER_NOT_READY instead of silently switching engines.',
  'hint.uia': 'Windows UI Automation only: click by accessible name, type, read text. No DOM, no cookies, no JavaScript; needs bctl.ps1.',
  'hint.auto': 'Uses the extension when connected, otherwise falls back to UI Automation on Windows and says so in the result.',
  pairTitle: 'Pairing string',
  pairLead:
    'Get pairing string asks the local bridge server directly and copies one host:port#token line. The token is local to this machine — never paste it into a web page.',
  pairAuto: 'The server did not answer. The token also lives in ~/.dsh/browser-pilot/ws-token (0600), or ask the agent for browser_status.',
  pairHint: 'Generate a new one replaces the token; every connected extension drops off and must be re-paired.',
  pairGenerate: 'Get pairing string',
  pairCopy: 'Copy pairing string',
  pairCopied: 'Copied',
  pairRotate: 'Generate a new one',
  pairLoading: 'Reading the pairing string…',
  pairStatusConnected: 'Extension connected: {n} client(s) ({who})',
  pairStatusWaiting: 'The server is up on port {port}, but no extension is connected yet — paste the pairing string into the Edge popup.',
  pairStatusError: 'Cannot reach the server on port {port}: {error}',
  pairError: 'Rotation failed:',
  copyFailed: 'Copy failed; select the string above and copy it manually.',
  uploadTitle: 'Upload roots',
  uploadHint:
    'One absolute directory per line. browser_upload may only read inside these roots; empty refuses every upload. Sensitive directories (.ssh, .dsh, AppData…) and credential extensions (.pem, .key…) stay refused even inside a root.',
  uploadPlaceholder: 'C:\\Users\\you\\Pictures\\upload',
  maxUploadTitle: 'Max file size (bytes)',
  maxUploadHint: 'Default 26214400 (25 MB). A larger file is refused before it is read.',
  engineLive:
    'A click applies immediately: the switch changes later calls only and does not remount the plugin. engine in cordis.patch.yml is the bootstrap default; the live choice lives in ~/.dsh/browser-pilot/engine.json.',
  engineFailed: 'Engine switch failed:',
  liveNote:
    "Upload roots and the size ceiling are written to the profile's cordis.patch.yml and the plugin remounts; remounting interrupts browser calls that are in flight.",
  readOnly: 'This deployment stores configuration read-only; a change would not take effect.',
  unavailable: "This deployment does not expose the plugin's configuration. Set engine in the profile's cordis.patch.yml instead.",
  saveFailed: 'The host rejected the write, so the value was rolled back.',
  badNumber: 'Enter a positive whole number.',
}
