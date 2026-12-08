/**
 * dsh-browser-pilot — built from src/client/ by scripts/build.mjs; do not edit.
 */
window.__ModuleLoader__.load({
	id: "dsh-browser-pilot",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		var __create = Object.create;
		var __defProp = Object.defineProperty;
		var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
		var __getOwnPropNames = Object.getOwnPropertyNames;
		var __getProtoOf = Object.getPrototypeOf;
		var __hasOwnProp = Object.prototype.hasOwnProperty;
		var __export = (target, all) => {
		  for (var name in all)
		    __defProp(target, name, { get: all[name], enumerable: true });
		};
		var __copyProps = (to, from, except, desc) => {
		  if (from && typeof from === "object" || typeof from === "function") {
		    for (let key of __getOwnPropNames(from))
		      if (!__hasOwnProp.call(to, key) && key !== except)
		        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
		  }
		  return to;
		};
		var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
		  // If the importer is in node compatibility mode or this is not an ESM
		  // file that has been converted to a CommonJS file using a Babel-
		  // compatible transform (i.e. "__esModule" has not been set), then set
		  // "default" to the CommonJS "module.exports" for node compatibility.
		  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
		  mod
		));
		var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

		// src/client/index.jsx
		var index_exports = {};
		__export(index_exports, {
		  NAMESPACE: () => NAMESPACE,
		  NS: () => NS,
		  SECTION_ID: () => SECTION_ID,
		  apply: () => apply,
		  inject: () => inject
		});
		module.exports = __toCommonJS(index_exports);
		var react2 = __toESM(require("react"), 1);

		// src/client/locales.js
		var NS = "settings.browserBridge";
		var zh = {
		  nav: "\u6D4F\u89C8\u5668\u9886\u822A\u5458",
		  pageTitle: "\u6D4F\u89C8\u5668\u9886\u822A\u5458",
		  pageLead: "browser_* \u5DE5\u5177\u901A\u8FC7\u4E00\u4E2A\u672C\u5730\u56DE\u73AF WebSocket \u9A71\u52A8 MV3 \u6269\u5C55\uFF1BWindows \u4E0A\u8FD8\u53EF\u4EE5\u9000\u56DE UI Automation\u3002\u6539\u52A8\u5199\u5165 profile \u7684 cordis.patch.yml\uFF0C\u63D2\u4EF6\u968F\u5373\u70ED\u91CD\u8F7D\u3002",
		  summary: "\u5F15\u64CE\uFF1A{engine} \xB7 \u4E0A\u4F20\u76EE\u5F55\uFF1A{roots}",
		  engineTitle: "\u5F15\u64CE",
		  "opt.extension": "\u6269\u5C55\uFF08\u63A8\u8350\uFF09",
		  "opt.uia": "UI Automation",
		  "opt.auto": "\u81EA\u52A8\uFF08\u4F18\u5148\u6269\u5C55\uFF09",
		  "hint.extension": "\u53EA\u8D70 MV3 \u6269\u5C55\uFF1ADOM \u7EA7\u64CD\u4F5C\uFF0C\u80FD\u8BFB\u6587\u672C\u3001\u70B9\u5143\u7D20\u3001\u586B\u8868\u5355\u3001\u6574\u9875\u622A\u56FE\u3002\u6269\u5C55\u6CA1\u8FDE\u4E0A\u5C31\u62A5 SERVER_NOT_READY\uFF0C\u4E0D\u4F1A\u5077\u5077\u9000\u56DE\u522B\u7684\u5F15\u64CE\u3002",
		  "hint.uia": "\u53EA\u8D70 Windows UI Automation\uFF1A\u6309\u65E0\u969C\u788D\u540D\u70B9\u51FB\u3001\u952E\u5165\u3001\u8BFB\u6587\u672C\u3002\u6CA1\u6709 DOM\u3001\u6CA1\u6709 cookie\u3001\u4E0D\u80FD\u8DD1 JavaScript\uFF1B\u9700\u8981 bctl.ps1\u3002",
		  "hint.auto": "\u6269\u5C55\u8FDE\u4E0A\u5C31\u7528\u6269\u5C55\uFF1B\u5426\u5219\u5728 Windows \u4E0A\u9000\u56DE UI Automation\uFF0C\u5E76\u5728\u7ED3\u679C\u91CC\u6807\u660E\u672C\u6B21\u662F\u56DE\u9000\u3002",
		  pairTitle: "\u914D\u5BF9\u4E32",
		  pairLead: "\u70B9\u300C\u4E00\u952E\u83B7\u53D6\u914D\u5BF9\u4E32\u300D\uFF0C\u9875\u9762\u4F1A\u76F4\u63A5\u5411\u672C\u673A\u6865\u670D\u52A1\u8BFB\u53D6\u5E76\u590D\u5236\u4E00\u884C host:port#token\uFF1Btoken \u53EA\u5728\u672C\u673A\u4F7F\u7528\uFF0C\u4E0D\u8981\u8D34\u8FDB\u4EFB\u4F55\u7F51\u9875\u3002",
		  pairAuto: "\u8BFB\u4E0D\u5230\u670D\u52A1\u7AEF\u3002token \u5B58\u5728 ~/.dsh/browser-pilot/ws-token\uFF080600\uFF09\uFF0C\u4E5F\u53EF\u4EE5\u8BA9 agent \u8C03 browser_status \u53D6\u914D\u5BF9\u4E32\u3002",
		  pairHint: "\u300C\u91CD\u65B0\u751F\u6210\u300D\u4F1A\u6362\u4E00\u4E2A\u65B0 token\uFF0C\u5DF2\u8FDE\u63A5\u7684\u6269\u5C55\u7ACB\u523B\u6389\u7EBF\uFF0C\u9700\u8981\u628A\u65B0\u914D\u5BF9\u4E32\u91CD\u65B0\u7C98\u8D34\u4E00\u6B21\u3002",
		  pairGenerate: "\u4E00\u952E\u83B7\u53D6\u914D\u5BF9\u4E32",
		  pairCopy: "\u590D\u5236\u914D\u5BF9\u4E32",
		  pairCopied: "\u5DF2\u590D\u5236",
		  pairRotate: "\u91CD\u65B0\u751F\u6210",
		  pairLoading: "\u6B63\u5728\u8BFB\u53D6\u914D\u5BF9\u4E32\u2026",
		  pairStatusConnected: "\u6269\u5C55\u5DF2\u8FDE\u63A5\uFF1A{n} \u4E2A\u5BA2\u6237\u7AEF\uFF08{who}\uFF09",
		  pairStatusWaiting: "\u670D\u52A1\u7AEF\u5728\u8DD1\uFF08\u7AEF\u53E3 {port}\uFF09\uFF0C\u4F46\u6269\u5C55\u8FD8\u6CA1\u8FDE\u4E0A\u2014\u2014\u628A\u914D\u5BF9\u4E32\u7C98\u8D34\u5230 Edge \u6269\u5C55\u5F39\u7A97\u3002",
		  pairStatusError: "\u8BFB\u4E0D\u5230\u670D\u52A1\u7AEF\uFF08\u7AEF\u53E3 {port}\uFF09\uFF1A{error}",
		  pairError: "\u91CD\u65B0\u751F\u6210\u5931\u8D25\uFF1A",
		  copyFailed: "\u590D\u5236\u5931\u8D25\uFF0C\u8BF7\u624B\u52A8\u9009\u4E2D\u4E0A\u9762\u7684\u914D\u5BF9\u4E32\u590D\u5236\u3002",
		  uploadTitle: "\u4E0A\u4F20\u76EE\u5F55\u767D\u540D\u5355",
		  uploadHint: "\u6BCF\u884C\u4E00\u4E2A\u7EDD\u5BF9\u76EE\u5F55\u3002browser_upload \u53EA\u5141\u8BB8\u8BFB\u8FD9\u4E9B\u76EE\u5F55\u91CC\u7684\u6587\u4EF6\uFF1B\u7559\u7A7A\u5219\u62D2\u7EDD\u6240\u6709\u4E0A\u4F20\u3002\u654F\u611F\u76EE\u5F55\uFF08.ssh\u3001.dsh\u3001AppData \u7B49\uFF09\u548C\u51ED\u8BC1\u540E\u7F00\uFF08.pem\u3001.key \u7B49\uFF09\u5373\u4F7F\u843D\u5728\u767D\u540D\u5355\u5185\u4E5F\u4F1A\u88AB\u62D2\u7EDD\u3002",
		  uploadPlaceholder: "C:\\Users\\you\\Pictures\\upload",
		  maxUploadTitle: "\u5355\u6587\u4EF6\u4E0A\u9650\uFF08\u5B57\u8282\uFF09",
		  maxUploadHint: "\u9ED8\u8BA4 26214400\uFF0825 MB\uFF09\u3002\u8D85\u8FC7\u4E0A\u9650\u7684\u6587\u4EF6\u5728\u8BFB\u53D6\u524D\u5C31\u88AB\u62D2\u7EDD\u3002",
		  engineLive: "\u70B9\u4E00\u4E0B\u7ACB\u5373\u751F\u6548\uFF1A\u5207\u6362\u53EA\u5F71\u54CD\u540E\u7EED\u8C03\u7528\uFF0C\u4E0D\u91CD\u8F7D\u63D2\u4EF6\u3002cordis.patch.yml \u91CC\u7684 engine \u662F\u542F\u52A8\u9ED8\u8BA4\u503C\uFF0C\u8FD0\u884C\u4E2D\u7684\u9009\u62E9\u5B58\u5728 ~/.dsh/browser-pilot/engine.json\u3002",
		  engineFailed: "\u5207\u6362\u5F15\u64CE\u5931\u8D25\uFF1A",
		  liveNote: "\u4E0A\u4F20\u76EE\u5F55\u548C\u5355\u6587\u4EF6\u4E0A\u9650\u6539\u52A8\u4F1A\u5199\u56DE profile \u7684 cordis.patch.yml \u5E76\u70ED\u91CD\u8F7D\u63D2\u4EF6\uFF0C\u91CD\u6302\u4F1A\u65AD\u5F00\u6B63\u5728\u8DD1\u7684\u6D4F\u89C8\u5668\u8C03\u7528\u3002",
		  readOnly: "\u8FD9\u4E2A\u90E8\u7F72\u7684\u914D\u7F6E\u662F\u53EA\u8BFB\u7684\uFF0C\u6539\u4E86\u4E5F\u4E0D\u4F1A\u751F\u6548\u3002",
		  unavailable: "\u8FD9\u4E2A\u90E8\u7F72\u6CA1\u6709\u5F00\u653E\u8BE5\u63D2\u4EF6\u7684\u914D\u7F6E\uFF0C\u8BF7\u5728 profile \u7684 cordis.patch.yml \u91CC\u6539 engine\u3002",
		  saveFailed: "\u5BBF\u4E3B\u6CA1\u6709\u63A5\u53D7\u8FD9\u6B21\u5199\u5165\uFF0C\u503C\u5DF2\u56DE\u6EDA\u3002",
		  badNumber: "\u8BF7\u8F93\u5165\u4E00\u4E2A\u6B63\u6574\u6570\u3002"
		};
		var en = {
		  nav: "Browser bridge",
		  pageTitle: "Browser bridge",
		  pageLead: "The browser_* tools drive an MV3 extension over a loopback WebSocket, with a Windows UI Automation fallback. A change is written to the profile's cordis.patch.yml and the plugin remounts.",
		  summary: "Engine: {engine} \xB7 upload roots: {roots}",
		  engineTitle: "Engine",
		  "opt.extension": "Extension (recommended)",
		  "opt.uia": "UI Automation",
		  "opt.auto": "Automatic (prefer the extension)",
		  "hint.extension": "Extension only: DOM-level reads, clicks, form fills and full-page screenshots. When no extension is connected it fails with SERVER_NOT_READY instead of silently switching engines.",
		  "hint.uia": "Windows UI Automation only: click by accessible name, type, read text. No DOM, no cookies, no JavaScript; needs bctl.ps1.",
		  "hint.auto": "Uses the extension when connected, otherwise falls back to UI Automation on Windows and says so in the result.",
		  pairTitle: "Pairing string",
		  pairLead: "Get pairing string asks the local bridge server directly and copies one host:port#token line. The token is local to this machine \u2014 never paste it into a web page.",
		  pairAuto: "The server did not answer. The token also lives in ~/.dsh/browser-pilot/ws-token (0600), or ask the agent for browser_status.",
		  pairHint: "Generate a new one replaces the token; every connected extension drops off and must be re-paired.",
		  pairGenerate: "Get pairing string",
		  pairCopy: "Copy pairing string",
		  pairCopied: "Copied",
		  pairRotate: "Generate a new one",
		  pairLoading: "Reading the pairing string\u2026",
		  pairStatusConnected: "Extension connected: {n} client(s) ({who})",
		  pairStatusWaiting: "The server is up on port {port}, but no extension is connected yet \u2014 paste the pairing string into the Edge popup.",
		  pairStatusError: "Cannot reach the server on port {port}: {error}",
		  pairError: "Rotation failed:",
		  copyFailed: "Copy failed; select the string above and copy it manually.",
		  uploadTitle: "Upload roots",
		  uploadHint: "One absolute directory per line. browser_upload may only read inside these roots; empty refuses every upload. Sensitive directories (.ssh, .dsh, AppData\u2026) and credential extensions (.pem, .key\u2026) stay refused even inside a root.",
		  uploadPlaceholder: "C:\\Users\\you\\Pictures\\upload",
		  maxUploadTitle: "Max file size (bytes)",
		  maxUploadHint: "Default 26214400 (25 MB). A larger file is refused before it is read.",
		  engineLive: "A click applies immediately: the switch changes later calls only and does not remount the plugin. engine in cordis.patch.yml is the bootstrap default; the live choice lives in ~/.dsh/browser-pilot/engine.json.",
		  engineFailed: "Engine switch failed:",
		  liveNote: "Upload roots and the size ceiling are written to the profile's cordis.patch.yml and the plugin remounts; remounting interrupts browser calls that are in flight.",
		  readOnly: "This deployment stores configuration read-only; a change would not take effect.",
		  unavailable: "This deployment does not expose the plugin's configuration. Set engine in the profile's cordis.patch.yml instead.",
		  saveFailed: "The host rejected the write, so the value was rolled back.",
		  badNumber: "Enter a positive whole number."
		};

		// src/client/ui.js
		var react = __toESM(require("react"), 1);

		// src/client/settings.css
		var settings_default = `/*\r
		 * Settings surfaces for dsh-browser-pilot.\r
		 *\r
		 * One stylesheet serves both places the controls appear: the standalone page\r
		 * (settings.section) and the card on the plugin row (plugins.row.config). Only\r
		 * DSH's own tokens are used, so a theme change needs no edit here.\r
		 *\r
		 * The build inlines this file into lib/client.js as a string and injects it as\r
		 * a single <style data-plugin="dsh-browser-pilot"> tag, never into the page CSS\r
		 * the host controls.\r
		 */\r
		\r
		.bbx_page {\r
		  display: flex;\r
		  flex-direction: column;\r
		  gap: 14px;\r
		  max-width: 620px;\r
		  padding-top: 4px;\r
		}\r
		\r
		.bbx_h2 {\r
		  margin: 0;\r
		  font-size: 18px;\r
		  font-weight: 600;\r
		  line-height: 26px;\r
		  color: var(--dsw-alias-label-primary);\r
		}\r
		\r
		.bbx_lead {\r
		  margin: 0;\r
		  font-size: 13px;\r
		  line-height: 20px;\r
		  color: var(--dsw-alias-label-tertiary);\r
		}\r
		\r
		.bbx_root {\r
		  display: flex;\r
		  flex-direction: column;\r
		  gap: 8px;\r
		  max-width: 620px;\r
		}\r
		\r
		.bbx_label {\r
		  font-size: 13px;\r
		  font-weight: 500;\r
		  line-height: 20px;\r
		  color: var(--dsw-alias-label-primary);\r
		}\r
		\r
		.bbx_modes {\r
		  display: flex;\r
		  flex-wrap: wrap;\r
		  gap: 8px;\r
		}\r
		\r
		.bbx_mode {\r
		  border: 0.5px solid var(--dsw-alias-border-l4);\r
		  border-radius: var(--dsw-radius-md);\r
		  background: var(--dsw-alias-bg-layer-2);\r
		  color: var(--dsw-alias-label-primary);\r
		  font: inherit;\r
		  font-size: 13px;\r
		  line-height: 20px;\r
		  cursor: pointer;\r
		  padding: 7px 14px;\r
		}\r
		\r
		.bbx_mode[data-active="true"] {\r
		  border-color: var(--dsw-alias-state-business-primary);\r
		  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 12%, transparent);\r
		  color: var(--dsw-alias-label-primary);\r
		}\r
		\r
		.bbx_mode:disabled {\r
		  opacity: 0.55;\r
		  cursor: default;\r
		}\r
		\r
		@media (hover: hover) {\r
		  .bbx_mode:not(:disabled):not([data-active="true"]):hover {\r
		    background: var(--dsw-alias-interactive-bg-hover);\r
		  }\r
		}\r
		\r
		.bbx_mode:focus-visible {\r
		  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));\r
		  outline-offset: 2px;\r
		}\r
		\r
		.bbx_hint {\r
		  margin: 0;\r
		  font-size: 12px;\r
		  line-height: 18px;\r
		  color: var(--dsw-alias-label-secondary);\r
		}\r
		\r
		.bbx_note {\r
		  margin: 0;\r
		  font-size: 12px;\r
		  line-height: 18px;\r
		  color: var(--dsw-alias-label-tertiary);\r
		}\r
		\r
		.bbx_error {\r
		  margin: 0;\r
		  font-size: 12px;\r
		  line-height: 18px;\r
		  color: var(--dsw-alias-state-error-primary);\r
		}\r
		\r
		.bbx_area {\r
		  box-sizing: border-box;\r
		  width: 100%;\r
		  min-height: 72px;\r
		  resize: vertical;\r
		  border: 0.5px solid var(--dsw-alias-border-l4);\r
		  border-radius: var(--dsw-radius-md);\r
		  background: var(--dsw-alias-bg-layer-2);\r
		  color: var(--dsw-alias-label-primary);\r
		  font: inherit;\r
		  font-size: 13px;\r
		  line-height: 20px;\r
		  padding: 8px 10px;\r
		}\r
		\r
		.bbx_area:focus-visible {\r
		  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));\r
		  outline-offset: 1px;\r
		}\r
		\r
		.bbx_num {\r
		  box-sizing: border-box;\r
		  width: 180px;\r
		  border: 0.5px solid var(--dsw-alias-border-l4);\r
		  border-radius: var(--dsw-radius-md);\r
		  background: var(--dsw-alias-bg-layer-2);\r
		  color: var(--dsw-alias-label-primary);\r
		  font: inherit;\r
		  font-size: 13px;\r
		  line-height: 20px;\r
		  padding: 7px 10px;\r
		}\r
		\r
		.bbx_card {\r
		  border: 0.5px solid var(--dsw-alias-border-l4);\r
		  border-radius: var(--dsw-radius-md);\r
		  background: var(--dsw-alias-bg-layer-2);\r
		  padding: 12px;\r
		}\r
		\r
		.bbx_code {\r
		  font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);\r
		  font-size: 12px;\r
		  line-height: 18px;\r
		  color: var(--dsw-alias-label-primary);\r
		  word-break: break-all;\r
		}\r
		\r
		.bbx_sep {\r
		  border: 0;\r
		  border-top: 0.5px solid var(--dsw-alias-border-l4);\r
		  margin: 2px 0;\r
		}\r
		\r
		.bbx_primary {\r
		  border: 0.5px solid var(--dsw-alias-state-business-primary);\r
		  border-radius: var(--dsw-radius-md);\r
		  background: var(--dsw-alias-state-business-primary);\r
		  color: #fff;\r
		  font: inherit;\r
		  font-size: 13px;\r
		  line-height: 20px;\r
		  cursor: pointer;\r
		  padding: 7px 14px;\r
		}\r
		\r
		.bbx_primary:disabled {\r
		  opacity: 0.55;\r
		  cursor: default;\r
		}\r
		\r
		@media (hover: hover) {\r
		  .bbx_primary:not(:disabled):hover {\r
		    filter: brightness(1.06);\r
		  }\r
		}\r
		\r
		.bbx_primary:focus-visible {\r
		  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));\r
		  outline-offset: 2px;\r
		}\r
		`;

		// src/client/ui.js
		var STYLE_TAG = "dsh-browser-pilot/Settings.css";
		var styles = {
		  page: "bbx_page",
		  h2: "bbx_h2",
		  lead: "bbx_lead",
		  root: "bbx_root",
		  label: "bbx_label",
		  modes: "bbx_modes",
		  mode: "bbx_mode",
		  hint: "bbx_hint",
		  note: "bbx_note",
		  error: "bbx_error",
		  area: "bbx_area",
		  num: "bbx_num",
		  card: "bbx_card",
		  code: "bbx_code",
		  sep: "bbx_sep",
		  primary: "bbx_primary"
		};
		var ENGINE_OPTIONS = ["extension", "uia", "auto"];
		var ENGINE_OF = { extension: "opt.extension", uia: "opt.uia", auto: "opt.auto" };
		function ensureStyles() {
		  if (typeof document === "undefined") return;
		  if (document.querySelector(`style[data-plugin-css="${STYLE_TAG}"]`) !== null) return;
		  const tag = document.createElement("style");
		  tag.dataset.plugin = "dsh-browser-pilot";
		  tag.dataset.pluginCss = STYLE_TAG;
		  tag.textContent = settings_default;
		  document.head.appendChild(tag);
		}
		function translator(props) {
		  const bound = typeof props.t === "function" ? props.t : null;
		  return (key) => {
		    const value = bound ? bound(key) : void 0;
		    return typeof value === "string" && value !== "" ? value : zh[key] ?? key;
		  };
		}
		function engineOf(state) {
		  const value = state?.value?.engine;
		  return ENGINE_OPTIONS.includes(value) ? value : "auto";
		}
		function rootsOf(state) {
		  const value = state?.value?.uploadRoots;
		  return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
		}
		function maxUploadOf(state) {
		  const value = state?.value?.maxUploadBytes;
		  return Number.isFinite(value) && value > 0 ? value : 26214400;
		}
		function useWriter(props, onError) {
		  const [pending, setPending] = react.useState(false);
		  const write = (path, value) => {
		    if (!props.mutate || props.disabled) return;
		    setPending(true);
		    onError("");
		    const t = typeof props.t === "function" ? props.t : (key) => key;
		    Promise.resolve(props.mutate([{ op: "set", path: [path], value }], props.state?.revision)).then((accepted) => {
		      if (accepted === false) onError(t("saveFailed"));
		    }).catch((reason) => {
		      const code = reason && reason.code ? String(reason.code) : "";
		      const message = reason && reason.message ? String(reason.message) : String(reason || "");
		      console.warn("dsh-browser-pilot: settings write rejected", path, code, message);
		      onError(t("saveFailed") + (code || message ? ` [${[code, message].filter(Boolean).join(": ")}]` : ""));
		    }).then(() => setPending(false));
		  };
		  return { pending, write };
		}

		// src/client/index.jsx
		var import_jsx_runtime = require("react/jsx-runtime");
		function EngineControl(props) {
		  const t = props.t;
		  const port = Number.isFinite(props.state?.value?.wsPort) ? props.state.value.wsPort : 18765;
		  const base = `http://127.0.0.1:${port}`;
		  const configured = engineOf(props.state);
		  const [engine, setEngine] = react2.useState(configured);
		  const [busy, setBusy] = react2.useState(false);
		  const [error, setError] = react2.useState("");
		  react2.useEffect(() => {
		    globalThis.fetch(`${base}/pairing`, { cache: "no-store" }).then((response) => response.json()).then((data) => {
		      if (data && data.ok === true && typeof data.engine === "string") setEngine(data.engine);
		    }).catch(() => {
		    });
		  }, []);
		  const choose = (next) => {
		    if (next === engine || busy) return;
		    setBusy(true);
		    setError("");
		    globalThis.fetch(`${base}/engine`, {
		      method: "POST",
		      headers: { "content-type": "application/json" },
		      body: JSON.stringify({ engine: next }),
		      cache: "no-store"
		    }).then((response) => response.json()).then((data) => {
		      if (!data || data.ok !== true) throw new Error(data && data.error || "switch failed");
		      setEngine(typeof data.engine === "string" ? data.engine : next);
		    }).catch((reason) => setError(`${t("engineFailed")} ${String(reason && reason.message || reason)}`)).then(() => setBusy(false));
		  };
		  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: styles.root, children: [
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: styles.label, children: t("engineTitle") }),
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: styles.modes, role: "toolbar", "aria-label": t("engineTitle"), children: ENGINE_OPTIONS.map((option) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
		      "button",
		      {
		        type: "button",
		        className: styles.mode,
		        "aria-pressed": option === engine,
		        "data-active": option === engine ? "true" : void 0,
		        disabled: busy,
		        onClick: () => choose(option),
		        children: t(ENGINE_OF[option])
		      },
		      option
		    )) }),
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: styles.hint, children: t(`hint.${engine}`) }),
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: styles.note, children: t("engineLive") }),
		    error !== "" ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: styles.error, children: error }) : null
		  ] });
		}
		function UploadRootsControl(props) {
		  const t = props.t;
		  const roots = rootsOf(props.state);
		  const [draft, setDraft] = react2.useState(roots.join("\n"));
		  const [error, setError] = react2.useState("");
		  const { pending, write } = useWriter(props, setError);
		  const disabled = props.disabled === true || pending;
		  const joined = roots.join("\n");
		  react2.useEffect(() => {
		    setDraft(joined);
		  }, [joined]);
		  const commit = () => {
		    const next = draft.split("\n").map((line) => line.trim()).filter((line) => line !== "");
		    const same = next.length === roots.length && next.every((item, index) => item === roots[index]);
		    if (same) return;
		    write("uploadRoots", next);
		  };
		  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: styles.root, children: [
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: styles.label, children: t("uploadTitle") }),
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
		      "textarea",
		      {
		        "aria-label": t("uploadTitle"),
		        className: styles.area,
		        value: draft,
		        disabled,
		        placeholder: t("uploadPlaceholder"),
		        spellCheck: false,
		        onChange: (event) => setDraft(event.target.value),
		        onBlur: commit
		      }
		    ),
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: styles.hint, children: t("uploadHint") }),
		    error !== "" ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: styles.error, children: t(error) }) : null
		  ] });
		}
		function MaxUploadControl(props) {
		  const t = props.t;
		  const value = maxUploadOf(props.state);
		  const [draft, setDraft] = react2.useState(String(value));
		  const [error, setError] = react2.useState("");
		  const { pending, write } = useWriter(props, setError);
		  const disabled = props.disabled === true || pending;
		  react2.useEffect(() => {
		    setDraft(String(value));
		  }, [value]);
		  const commit = () => {
		    const next = Number(draft);
		    if (!Number.isInteger(next) || next < 1) {
		      setError("badNumber");
		      return;
		    }
		    if (next !== value) write("maxUploadBytes", next);
		  };
		  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: styles.root, children: [
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: styles.label, children: t("maxUploadTitle") }),
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
		      "input",
		      {
		        "aria-label": t("maxUploadTitle"),
		        className: styles.num,
		        type: "number",
		        min: 1,
		        step: 1,
		        value: draft,
		        disabled,
		        onChange: (event) => setDraft(event.target.value),
		        onBlur: commit
		      }
		    ),
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: styles.hint, children: t("maxUploadHint") }),
		    error !== "" ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: styles.error, children: t(error) }) : null
		  ] });
		}
		function PairingCard(props) {
		  const t = props.t;
		  const state = props.state;
		  const port = Number.isFinite(state?.value?.wsPort) ? state.value.wsPort : 18765;
		  const base = `http://127.0.0.1:${port}`;
		  const [remote, setRemote] = react2.useState({ phase: "loading" });
		  const [copied, setCopied] = react2.useState(false);
		  const [error, setError] = react2.useState("");
		  const load = () => {
		    setError("");
		    return globalThis.fetch(`${base}/pairing`, { cache: "no-store" }).then((response) => response.json()).then((data2) => {
		      if (!data2 || data2.ok !== true || typeof data2.pairing !== "string") throw new Error("unexpected answer");
		      setRemote({ phase: "ok", data: data2 });
		      return data2;
		    }).catch((reason) => {
		      const message = String(reason && reason.message || reason);
		      setRemote({ phase: "error", message });
		      return null;
		    });
		  };
		  react2.useEffect(() => {
		    void load();
		  }, []);
		  const done = () => {
		    setCopied(true);
		    globalThis.setTimeout(() => setCopied(false), 2e3);
		  };
		  const copy = (value) => {
		    const fallback = () => {
		      try {
		        const area = document.createElement("textarea");
		        area.value = value;
		        area.style.position = "fixed";
		        area.style.opacity = "0";
		        document.body.appendChild(area);
		        area.select();
		        const ok = document.execCommand("copy");
		        document.body.removeChild(area);
		        if (ok) done();
		        else setError(t("copyFailed"));
		      } catch {
		        setError(t("copyFailed"));
		      }
		    };
		    try {
		      const clipboard = globalThis.navigator && globalThis.navigator.clipboard;
		      if (clipboard && typeof clipboard.writeText === "function") {
		        Promise.resolve(clipboard.writeText(value)).then(done).catch(fallback);
		      } else {
		        fallback();
		      }
		    } catch {
		      fallback();
		    }
		  };
		  const grab = () => {
		    load().then((data2) => {
		      if (data2 && typeof data2.pairing === "string") copy(data2.pairing);
		    });
		  };
		  const rotate = () => {
		    setError("");
		    globalThis.fetch(`${base}/rotate`, { method: "POST", cache: "no-store" }).then((response) => response.json()).then((data2) => {
		      if (!data2 || data2.ok !== true) throw new Error(data2 && data2.error || "rotation failed");
		      setRemote({ phase: "ok", data: data2 });
		      copy(data2.pairing);
		    }).catch((reason) => {
		      setError(`${t("pairError")} ${String(reason && reason.message || reason)}`);
		    });
		  };
		  const data = remote.phase === "ok" ? remote.data : null;
		  const pairing = data && typeof data.pairing === "string" ? data.pairing : "";
		  const clients = data && Array.isArray(data.clients) ? data.clients : [];
		  const who = clients.map((client) => `${client.browser}/${client.version}`).join(", ");
		  const statusText = remote.phase === "loading" ? t("pairLoading") : remote.phase === "error" ? t("pairStatusError").replace("{port}", String(port)).replace("{error}", remote.message) : data && data.connected ? t("pairStatusConnected").replace("{n}", String(clients.length)).replace("{who}", who) : t("pairStatusWaiting").replace("{port}", String(port));
		  const actions = [
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: styles.primary, onClick: grab, children: t("pairGenerate") }, "grab")
		  ];
		  if (pairing !== "") {
		    actions.push(
		      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: styles.mode, onClick: () => copy(pairing), children: copied ? t("pairCopied") : t("pairCopy") }, "copy"),
		      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: styles.mode, onClick: rotate, children: t("pairRotate") }, "rotate")
		    );
		  }
		  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: styles.card, children: [
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: styles.label, children: t("pairTitle") }),
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: styles.hint, children: t("pairLead") }),
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: styles.note, children: statusText }),
		    pairing !== "" ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: styles.code, children: pairing }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: styles.hint, children: t("pairAuto") }),
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: styles.modes, children: actions }),
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: styles.note, children: t("pairHint") }),
		    error !== "" ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: styles.error, children: error }) : null
		  ] });
		}
		function RowCard(props) {
		  const t = translator(props);
		  const form = props.form;
		  const state = form?.state;
		  if (props.view === "summary") {
		    return t("summary").replace("{engine}", t(ENGINE_OF[engineOf(state)])).replace("{roots}", String(rootsOf(state).length));
		  }
		  if (!form) {
		    return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: styles.note, children: t("unavailable") });
		  }
		  const shared = { t, state, mutate: form.mutate, disabled: state?.writable === false };
		  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: styles.root, children: [
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(EngineControl, { ...shared }),
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("hr", { className: styles.sep }),
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(UploadRootsControl, { ...shared }),
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(MaxUploadControl, { ...shared })
		  ] });
		}
		function Section(props) {
		  const t = translator(props);
		  const state = props.useBrowserBridgeForm((snapshot) => snapshot);
		  const shared = {
		    t,
		    state,
		    mutate: props.browserBridgeMutate,
		    disabled: state?.writable === false
		  };
		  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: styles.page, children: [
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h2", { className: styles.h2, children: t("pageTitle") }),
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: styles.lead, children: t("pageLead") }),
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(EngineControl, { ...shared }),
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(PairingCard, { ...shared }),
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(UploadRootsControl, { ...shared }),
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(MaxUploadControl, { ...shared }),
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: styles.note, children: t("liveNote") })
		  ] });
		}
		function BrowserIcon(props) {
		  const size = props && props.size ? props.size : 16;
		  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("svg", { width: size, height: size, viewBox: "0 0 16 16", fill: "none", "aria-hidden": "true", children: [
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("rect", { x: 1.6, y: 2.6, width: 12.8, height: 10.8, rx: 2, stroke: "currentColor", strokeWidth: 1.2 }),
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M1.6 5.7h12.8", stroke: "currentColor", strokeWidth: 1.2 }),
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: 3.7, cy: 4.15, r: 0.55, fill: "currentColor" }),
		    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: 5.5, cy: 4.15, r: 0.55, fill: "currentColor" })
		  ] });
		}
		var NAMESPACE = "dsh-browser-pilot";
		var SECTION_ID = "browser-pilot";
		var inject = ["slots", "locale", "configForms"];
		function apply(ctx) {
		  ensureStyles();
		  const t = ctx.locale.bind(NS);
		  ctx.effect(() => ctx.locale.register(NS, { zh, en }), "dsh-browser-pilot: dictionaries");
		  const form = ctx.configForms.get(NAMESPACE);
		  ctx.effect(
		    () => () => {
		      try {
		        form.dispose();
		      } catch {
		      }
		    },
		    "dsh-browser-pilot: configuration form"
		  );
		  ctx.effect(
		    () => ctx.configForms.whileServed([NAMESPACE], () => {
		      const face = () => ({
		        t,
		        browserBridgeMutate: (ops, revision) => form.mutate(ops, revision),
		        hooks: { browserBridgeForm: form }
		      });
		      const offSection = ctx.slots.inject(
		        "settings.section",
		        () => ctx.slots.register(
		          {
		            name: "settings.section",
		            id: SECTION_ID,
		            order: 25,
		            label: () => t("nav"),
		            locale: NS,
		            inject: face
		          },
		          Section
		        )
		      );
		      const offIcon = ctx.slots.inject(
		        "settings.section.icon",
		        () => ctx.slots.register(
		          {
		            name: "settings.section.icon",
		            id: SECTION_ID
		          },
		          BrowserIcon
		        )
		      );
		      const offRow = ctx.slots.inject(
		        "plugins.row.config",
		        () => ctx.slots.register(
		          {
		            name: "plugins.row.config",
		            key: "dsh-browser-pilot#dsh-browser-pilot",
		            locale: NS
		          },
		          RowCard
		        )
		      );
		      return () => {
		        offRow();
		        offIcon();
		        offSection();
		      };
		    }),
		    "dsh-browser-pilot: settings surfaces"
		  );
		}

		return module.exports;
	}
});
