window.__ModuleLoader__.load({
	id: "dsh-browser-pilot",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let react_jsx_runtime = require("react/jsx-runtime");

		//#region css
		// 一份样式两处用：设置页的独立入口（settings.section）和插件行上的配置卡片
		// （plugins.row.config）。只用 DSH 自己的 token，换主题不用跟着改。
		const css = ".bbx_page{display:flex;flex-direction:column;gap:14px;max-width:620px;padding-top:4px}.bbx_h2{margin:0;font-size:18px;font-weight:600;line-height:26px;color:var(--dsw-alias-label-primary)}.bbx_lead{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary)}.bbx_root{display:flex;flex-direction:column;gap:8px;max-width:620px}.bbx_label{font-size:13px;font-weight:500;line-height:20px;color:var(--dsw-alias-label-primary)}.bbx_modes{display:flex;flex-wrap:wrap;gap:8px}.bbx_mode{border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;cursor:pointer;padding:7px 14px}.bbx_mode[data-active=true]{border-color:var(--dsw-alias-state-business-primary);background:color-mix(in srgb, var(--dsw-alias-state-business-primary) 12%, transparent);color:var(--dsw-alias-label-primary)}.bbx_mode:disabled{opacity:.55;cursor:default}@media (hover:hover){.bbx_mode:not(:disabled):not([data-active=true]):hover{background:var(--dsw-alias-interactive-bg-hover)}}.bbx_mode:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}.bbx_hint{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}.bbx_note{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}.bbx_error{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}.bbx_area{box-sizing:border-box;width:100%;min-height:72px;resize:vertical;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;padding:8px 10px}.bbx_area:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}.bbx_num{box-sizing:border-box;width:180px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;padding:7px 10px}.bbx_card{border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-2);padding:12px}.bbx_code{font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary);word-break:break-all}.bbx_sep{border:0;border-top:.5px solid var(--dsw-alias-border-l4);margin:2px 0}.bbx_primary{border:.5px solid var(--dsw-alias-state-business-primary);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-state-business-primary);color:#fff;font:inherit;font-size:13px;line-height:20px;cursor:pointer;padding:7px 14px}.bbx_primary:disabled{opacity:.55;cursor:default}@media (hover:hover){.bbx_primary:not(:disabled):hover{filter:brightness(1.06)}}.bbx_primary:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}";
		const tagId = "dsh-browser-pilot/Settings.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId) + "]") === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "dsh-browser-pilot";
			tag.dataset.pluginCss = tagId;
			tag.textContent = css;
			document.head.appendChild(tag);
		}
		const styles = {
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
		//#endregion

		//#region locales
		const NS = "settings.browserBridge";
		const zh = {
			nav: "浏览器领航员",
			pageTitle: "浏览器领航员",
			pageLead: "browser_* 工具通过一个本地回环 WebSocket 驱动 MV3 扩展；Windows 上还可以退回 UI Automation。改动写入 profile 的 cordis.patch.yml，插件随即热重载。",
			summary: "引擎：{engine} · 上传目录：{roots}",
			engineTitle: "引擎",
			"opt.extension": "扩展（推荐）",
			"opt.uia": "UI Automation",
			"opt.auto": "自动（优先扩展）",
			"hint.extension": "只走 MV3 扩展：DOM 级操作，能读文本、点元素、填表单、整页截图。扩展没连上就报 SERVER_NOT_READY，不会偷偷退回别的引擎。",
			"hint.uia": "只走 Windows UI Automation：按无障碍名点击、键入、读文本。没有 DOM、没有 cookie、不能跑 JavaScript；需要 bctl.ps1。",
			"hint.auto": "扩展连上就用扩展；否则在 Windows 上退回 UI Automation，并在结果里标明本次是回退。",
			pairTitle: "配对串",
			pairLead: "点「一键获取配对串」，页面会直接向本机桥服务读取并复制一行 host:port#token；token 只在本机使用，不要贴进任何网页。",
			pairAuto: "读不到服务端。token 存在 ~/.dsh/browser-pilot/ws-token（0600），也可以让 agent 调 browser_status 取配对串。",
			pairHint: "「重新生成」会换一个新 token，已连接的扩展立刻掉线，需要把新配对串重新粘贴一次。",
			pairGenerate: "一键获取配对串",
			pairCopy: "复制配对串",
			pairCopied: "已复制",
			pairRotate: "重新生成",
			pairLoading: "正在读取配对串…",
			pairStatusConnected: "扩展已连接：{n} 个客户端（{who}）",
			pairStatusWaiting: "服务端在跑（端口 {port}），但扩展还没连上——把配对串粘贴到 Edge 扩展弹窗。",
			pairStatusError: "读不到服务端（端口 {port}）：{error}",
			pairError: "重新生成失败：",
			copyFailed: "复制失败，请手动选中上面的配对串复制。",
			uploadTitle: "上传目录白名单",
			uploadHint: "每行一个绝对目录。browser_upload 只允许读这些目录里的文件；留空则拒绝所有上传。敏感目录（.ssh、.dsh、AppData 等）和凭证后缀（.pem、.key 等）即使落在白名单内也会被拒绝。",
			uploadPlaceholder: "C:\\Users\\you\\Pictures\\upload",
			maxUploadTitle: "单文件上限（字节）",
			maxUploadHint: "默认 26214400（25 MB）。超过上限的文件在读取前就被拒绝。",
			engineLive: "点一下立即生效：切换只影响后续调用，不重载插件。cordis.patch.yml 里的 engine 是启动默认值，运行中的选择存在 ~/.dsh/browser-pilot/engine.json。",
			engineFailed: "切换引擎失败：",
			liveNote: "上传目录和单文件上限改动会写回 profile 的 cordis.patch.yml 并热重载插件，重挂会断开正在跑的浏览器调用。",
			readOnly: "这个部署的配置是只读的，改了也不会生效。",
			unavailable: "这个部署没有开放该插件的配置，请在 profile 的 cordis.patch.yml 里改 engine。",
			saveFailed: "宿主没有接受这次写入，值已回滚。",
			badNumber: "请输入一个正整数。"
		};
		const en = {
			nav: "Browser bridge",
			pageTitle: "Browser bridge",
			pageLead: "The browser_* tools drive an MV3 extension over a loopback WebSocket, with a Windows UI Automation fallback. A change is written to the profile's cordis.patch.yml and the plugin remounts.",
			summary: "Engine: {engine} · upload roots: {roots}",
			engineTitle: "Engine",
			"opt.extension": "Extension (recommended)",
			"opt.uia": "UI Automation",
			"opt.auto": "Automatic (prefer the extension)",
			"hint.extension": "Extension only: DOM-level reads, clicks, form fills and full-page screenshots. When no extension is connected it fails with SERVER_NOT_READY instead of silently switching engines.",
			"hint.uia": "Windows UI Automation only: click by accessible name, type, read text. No DOM, no cookies, no JavaScript; needs bctl.ps1.",
			"hint.auto": "Uses the extension when connected, otherwise falls back to UI Automation on Windows and says so in the result.",
			pairTitle: "Pairing string",
			pairLead: "Get pairing string asks the local bridge server directly and copies one host:port#token line. The token is local to this machine — never paste it into a web page.",
			pairAuto: "The server did not answer. The token also lives in ~/.dsh/browser-pilot/ws-token (0600), or ask the agent for browser_status.",
			pairHint: "Generate a new one replaces the token; every connected extension drops off and must be re-paired.",
			pairGenerate: "Get pairing string",
			pairCopy: "Copy pairing string",
			pairCopied: "Copied",
			pairRotate: "Generate a new one",
			pairLoading: "Reading the pairing string…",
			pairStatusConnected: "Extension connected: {n} client(s) ({who})",
			pairStatusWaiting: "The server is up on port {port}, but no extension is connected yet — paste the pairing string into the Edge popup.",
			pairStatusError: "Cannot reach the server on port {port}: {error}",
			pairError: "Rotation failed:",
			copyFailed: "Copy failed; select the string above and copy it manually.",
			uploadTitle: "Upload roots",
			uploadHint: "One absolute directory per line. browser_upload may only read inside these roots; empty refuses every upload. Sensitive directories (.ssh, .dsh, AppData…) and credential extensions (.pem, .key…) stay refused even inside a root.",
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
		//#endregion

		//#region helpers
		const ENGINE_OPTIONS = ["extension", "uia", "auto"];
		const ENGINE_OF = { extension: "opt.extension", uia: "opt.uia", auto: "opt.auto" };

		/**
		 * Resolve a translation function for either surface.
		 *
		 * The section gets `t` through its inject face, the row card through the
		 * slot's locale option; a deployment that injects neither still renders
		 * readable Chinese instead of raw keys.
		 */
		function translator(props) {
			const bound = typeof props.t === "function" ? props.t : null;
			return (key) => {
				const value = bound ? bound(key) : void 0;
				return typeof value === "string" && value !== "" ? value : zh[key] ?? key;
			};
		}

		/** Read the saved engine out of a settings namespace snapshot. */
		function engineOf(state) {
			const value = state?.value?.engine;
			return ENGINE_OPTIONS.includes(value) ? value : "auto";
		}

		/** Read the upload roots out of a snapshot, always as an array. */
		function rootsOf(state) {
			const value = state?.value?.uploadRoots;
			return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
		}

		/** Read the upload ceiling, falling back to the schema default. */
		function maxUploadOf(state) {
			const value = state?.value?.maxUploadBytes;
			return Number.isFinite(value) && value > 0 ? value : 26214400;
		}

		/**
		 * One write per action.
		 *
		 * `mutate` sends a single path op with the revision the snapshot was read
		 * at, so a concurrent edit is rejected by the host instead of being
		 * silently overwritten.
		 */
		function useWriter(props, onError) {
			const [pending, setPending] = react.useState(false);
			const write = (path, value) => {
				if (!props.mutate || props.disabled) return;
				setPending(true);
				onError("");
				const t = typeof props.t === "function" ? props.t : (key) => key;
				Promise.resolve(props.mutate([{ op: "set", path: [path], value }], props.state?.revision))
					.then((accepted) => { if (accepted === false) onError(t("saveFailed")); })
					.catch((reason) => {
						// Keep the host's own words: "saveFailed" alone hides the code
						// (settings/conflict vs settings/rejected) that says what to fix.
						const code = reason && reason.code ? String(reason.code) : "";
						const message = reason && reason.message ? String(reason.message) : String(reason || "");
						console.warn("dsh-browser-pilot: settings write rejected", path, code, message);
						onError(t("saveFailed") + (code || message ? " [" + [code, message].filter(Boolean).join(": ") + "]" : ""));
					})
					.then(() => setPending(false));
			};
			return { pending, write };
		}
		//#endregion

		//#region EngineControl
		/**
		 * Engine switch, applied through the bridge server.
		 *
		 * The server owns the live engine (`POST /engine`, persisted next to the
		 * token), so a switch is immediate and needs neither a config write nor a
		 * plugin remount. `engine` in cordis.patch.yml stays the bootstrap default.
		 */
		function EngineControl(props) {
			const t = props.t;
			const port = Number.isFinite(props.state?.value?.wsPort) ? props.state.value.wsPort : 18765;
			const base = "http://127.0.0.1:" + port;
			const configured = engineOf(props.state);
			const [engine, setEngine] = react.useState(configured);
			const [busy, setBusy] = react.useState(false);
			const [error, setError] = react.useState("");

			react.useEffect(() => {
				globalThis.fetch(base + "/pairing", { cache: "no-store" })
					.then((response) => response.json())
					.then((data) => { if (data && data.ok === true && typeof data.engine === "string") setEngine(data.engine); })
					.catch(() => { /* keep the configured value when the server is down */ });
			}, []);

			const choose = (next) => {
				if (next === engine || busy) return;
				setBusy(true);
				setError("");
				globalThis.fetch(base + "/engine", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ engine: next }),
					cache: "no-store"
				})
					.then((response) => response.json())
					.then((data) => {
						if (!data || data.ok !== true) throw new Error((data && data.error) || "switch failed");
						setEngine(typeof data.engine === "string" ? data.engine : next);
					})
					.catch((reason) => setError(t("engineFailed") + " " + String((reason && reason.message) || reason)))
					.then(() => setBusy(false));
			};

			return (0, react_jsx_runtime.jsxs)("div", {
				className: styles.root,
				children: [
					(0, react_jsx_runtime.jsx)("div", { className: styles.label, children: t("engineTitle") }),
					(0, react_jsx_runtime.jsx)("div", {
						className: styles.modes,
						role: "radiogroup",
						"aria-label": t("engineTitle"),
						children: ENGINE_OPTIONS.map((option) => (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							role: "radio",
							className: styles.mode,
							"aria-checked": option === engine,
							"data-active": option === engine ? "true" : void 0,
							disabled: busy,
							onClick: () => choose(option),
							children: t(ENGINE_OF[option])
						}, option))
					}),
					(0, react_jsx_runtime.jsx)("p", { className: styles.hint, children: t("hint." + engine) }),
					(0, react_jsx_runtime.jsx)("p", { className: styles.note, children: t("engineLive") }),
					error !== ""
						? (0, react_jsx_runtime.jsx)("p", { className: styles.error, children: error })
						: null
				]
			});
		}
		//#endregion

		//#region UploadRootsControl
		function UploadRootsControl(props) {
			const t = props.t;
			const roots = rootsOf(props.state);
			const [draft, setDraft] = react.useState(roots.join("\n"));
			const [error, setError] = react.useState("");
			const { pending, write } = useWriter(props, setError);
			const disabled = props.disabled === true || pending;

			react.useEffect(() => { setDraft(roots.join("\n")); }, [roots.join("\n")]);

			const commit = () => {
				const next = draft.split("\n").map((line) => line.trim()).filter((line) => line !== "");
				const same = next.length === roots.length && next.every((item, index) => item === roots[index]);
				if (same) return;
				write("uploadRoots", next);
			};

			return (0, react_jsx_runtime.jsxs)("div", {
				className: styles.root,
				children: [
					(0, react_jsx_runtime.jsx)("label", { className: styles.label, children: t("uploadTitle") }),
					(0, react_jsx_runtime.jsx)("textarea", {
						className: styles.area,
						value: draft,
						disabled,
						placeholder: t("uploadPlaceholder"),
						spellCheck: false,
						onChange: (event) => setDraft(event.target.value),
						onBlur: commit
					}),
					(0, react_jsx_runtime.jsx)("p", { className: styles.hint, children: t("uploadHint") }),
					error !== ""
						? (0, react_jsx_runtime.jsx)("p", { className: styles.error, children: t(error) })
						: null
				]
			});
		}
		//#endregion

		//#region MaxUploadControl
		function MaxUploadControl(props) {
			const t = props.t;
			const value = maxUploadOf(props.state);
			const [draft, setDraft] = react.useState(String(value));
			const [error, setError] = react.useState("");
			const { pending, write } = useWriter(props, setError);
			const disabled = props.disabled === true || pending;

			react.useEffect(() => { setDraft(String(value)); }, [value]);

			const commit = () => {
				const next = Number(draft);
				if (!Number.isInteger(next) || next < 1) {
					setError("badNumber");
					return;
				}
				if (next !== value) write("maxUploadBytes", next);
			};

			return (0, react_jsx_runtime.jsxs)("div", {
				className: styles.root,
				children: [
					(0, react_jsx_runtime.jsx)("label", { className: styles.label, children: t("maxUploadTitle") }),
					(0, react_jsx_runtime.jsx)("input", {
						className: styles.num,
						type: "number",
						min: 1,
						step: 1,
						value: draft,
						disabled,
						onChange: (event) => setDraft(event.target.value),
						onBlur: commit
					}),
					(0, react_jsx_runtime.jsx)("p", { className: styles.hint, children: t("maxUploadHint") }),
					error !== ""
						? (0, react_jsx_runtime.jsx)("p", { className: styles.error, children: t(error) })
						: null
				]
			});
		}
		//#endregion

		//#region PairingCard
		/**
		 * Pairing, read straight from the bridge server.
		 *
		 * The settings page cannot read the token file, so it asks the server over
		 * its loopback HTTP endpoint (`GET /pairing`) instead of writing config. That
		 * keeps the line live, needs no remount, and works even when the config form
		 * refuses writes. Rotation is `POST /rotate`, which rewrites the token and
		 * drops every connected extension.
		 */
		function PairingCard(props) {
			const t = props.t;
			const state = props.state;
			const port = Number.isFinite(state?.value?.wsPort) ? state.value.wsPort : 18765;
			const base = "http://127.0.0.1:" + port;
			const [remote, setRemote] = react.useState({ phase: "loading" });
			const [copied, setCopied] = react.useState(false);
			const [error, setError] = react.useState("");

			const load = () => {
				setError("");
				return globalThis.fetch(base + "/pairing", { cache: "no-store" })
					.then((response) => response.json())
					.then((data) => {
						if (!data || data.ok !== true || typeof data.pairing !== "string") throw new Error("unexpected answer");
						setRemote({ phase: "ok", data });
						return data;
					})
					.catch((reason) => {
						const message = String((reason && reason.message) || reason);
						setRemote({ phase: "error", message });
						return null;
					});
			};

			react.useEffect(() => { void load(); }, []);

			const done = () => {
				setCopied(true);
				globalThis.setTimeout(() => setCopied(false), 2000);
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
				load().then((data) => {
					if (data && typeof data.pairing === "string") copy(data.pairing);
				});
			};

			const rotate = () => {
				setError("");
				globalThis.fetch(base + "/rotate", { method: "POST", cache: "no-store" })
					.then((response) => response.json())
					.then((data) => {
						if (!data || data.ok !== true) throw new Error((data && data.error) || "rotation failed");
						setRemote({ phase: "ok", data });
						copy(data.pairing);
					})
					.catch((reason) => {
						setError(t("pairError") + " " + String((reason && reason.message) || reason));
					});
			};

			const data = remote.phase === "ok" ? remote.data : null;
			const pairing = data && typeof data.pairing === "string" ? data.pairing : "";
			const clients = data && Array.isArray(data.clients) ? data.clients : [];
			const who = clients.map((client) => client.browser + "/" + client.version).join(", ");
			const statusText = remote.phase === "loading"
				? t("pairLoading")
				: remote.phase === "error"
					? t("pairStatusError").replace("{port}", String(port)).replace("{error}", remote.message)
					: data && data.connected
						? t("pairStatusConnected").replace("{n}", String(clients.length)).replace("{who}", who)
						: t("pairStatusWaiting").replace("{port}", String(port));

			const actions = [];
			actions.push((0, react_jsx_runtime.jsx)("button", {
				type: "button",
				className: styles.primary,
				onClick: grab,
				children: t("pairGenerate")
			}, "grab"));
			if (pairing !== "") {
				actions.push((0, react_jsx_runtime.jsx)("button", {
					type: "button",
					className: styles.mode,
					onClick: () => copy(pairing),
					children: copied ? t("pairCopied") : t("pairCopy")
				}, "copy"));
				actions.push((0, react_jsx_runtime.jsx)("button", {
					type: "button",
					className: styles.mode,
					onClick: rotate,
					children: t("pairRotate")
				}, "rotate"));
			}

			return (0, react_jsx_runtime.jsxs)("div", {
				className: styles.card,
				children: [
					(0, react_jsx_runtime.jsx)("div", { className: styles.label, children: t("pairTitle") }),
					(0, react_jsx_runtime.jsx)("p", { className: styles.hint, children: t("pairLead") }),
					(0, react_jsx_runtime.jsx)("p", { className: styles.note, children: statusText }),
					pairing !== ""
						? (0, react_jsx_runtime.jsx)("div", { className: styles.code, children: pairing })
						: (0, react_jsx_runtime.jsx)("p", { className: styles.hint, children: t("pairAuto") }),
					(0, react_jsx_runtime.jsxs)("div", { className: styles.modes, children: actions }),
					(0, react_jsx_runtime.jsx)("p", { className: styles.note, children: t("pairHint") }),
					error !== ""
						? (0, react_jsx_runtime.jsx)("p", { className: styles.error, children: error })
						: null
				]
			});
		}
		//#endregion

		//#region RowCard
		/**
		 * The plugin row's configuration card (Settings -> Plugins -> configure).
		 *
		 * The owner hands over `form` = { state, mutate }. There is no save button
		 * on purpose: one commit is one write.
		 */
		function RowCard(props) {
			const t = translator(props);
			const form = props.form;
			const state = form?.state;

			if (props.view === "summary") {
				return t("summary")
					.replace("{engine}", t(ENGINE_OF[engineOf(state)]))
					.replace("{roots}", String(rootsOf(state).length));
			}
			if (!form) {
				return (0, react_jsx_runtime.jsx)("p", { className: styles.note, children: t("unavailable") });
			}

			const shared = { t, state, mutate: form.mutate, disabled: state?.writable === false };
			return (0, react_jsx_runtime.jsxs)("div", {
				className: styles.root,
				children: [
					(0, react_jsx_runtime.jsx)(EngineControl, shared),
					(0, react_jsx_runtime.jsx)("hr", { className: styles.sep }),
					(0, react_jsx_runtime.jsx)(UploadRootsControl, shared),
					(0, react_jsx_runtime.jsx)(MaxUploadControl, shared)
				]
			});
		}
		//#endregion

		//#region Section
		/**
		 * The standalone settings page (Settings -> Browser bridge).
		 *
		 * The shell passes only `close`; the form arrives through this entry's
		 * inject face as the `browserBridgeForm` store, which the slot turns into
		 * the `useBrowserBridgeForm` hook.
		 */
		function Section(props) {
			const t = translator(props);
			const state = props.useBrowserBridgeForm((snapshot) => snapshot);
			const shared = {
				t,
				state,
				mutate: props.browserBridgeMutate,
				disabled: state?.writable === false
			};
			return (0, react_jsx_runtime.jsxs)("div", {
				className: styles.page,
				children: [
					(0, react_jsx_runtime.jsx)("h2", { className: styles.h2, children: t("pageTitle") }),
					(0, react_jsx_runtime.jsx)("p", { className: styles.lead, children: t("pageLead") }),
					(0, react_jsx_runtime.jsx)(EngineControl, shared),
					(0, react_jsx_runtime.jsx)(PairingCard, shared),
					(0, react_jsx_runtime.jsx)(UploadRootsControl, shared),
					(0, react_jsx_runtime.jsx)(MaxUploadControl, shared),
					(0, react_jsx_runtime.jsx)("p", { className: styles.note, children: t("liveNote") })
				]
			});
		}

		/** Navigation glyph: a browser window with its tab strip. */
		function BrowserIcon(props) {
			const size = props && props.size ? props.size : 16;
			return (0, react_jsx_runtime.jsxs)("svg", {
				width: size,
				height: size,
				viewBox: "0 0 16 16",
				fill: "none",
				"aria-hidden": "true",
				children: [
					(0, react_jsx_runtime.jsx)("rect", {
						x: 1.6, y: 2.6, width: 12.8, height: 10.8, rx: 2,
						stroke: "currentColor", strokeWidth: 1.2
					}),
					(0, react_jsx_runtime.jsx)("path", { d: "M1.6 5.7h12.8", stroke: "currentColor", strokeWidth: 1.2 }),
					(0, react_jsx_runtime.jsx)("circle", { cx: 3.7, cy: 4.15, r: 0.55, fill: "currentColor" }),
					(0, react_jsx_runtime.jsx)("circle", { cx: 5.5, cy: 4.15, r: 0.55, fill: "currentColor" })
				]
			});
		}
		//#endregion

		//#region index
		/** Settings namespace = the loader entry id this package's patch inserts. */
		const NAMESPACE = "dsh-browser-pilot";

		/** Section id in the settings navigation. */
		const SECTION_ID = "browser-pilot";

		/** Required services (cordis fiber inject). */
		const inject = ["slots", "locale", "configForms"];

		/**
		 * Mount both configuration surfaces.
		 *
		 * 1. `settings.section` + `settings.section.icon`: a page of its own.
		 * 2. `plugins.row.config`: the same controls on the plugin row.
		 *
		 * Both write the same namespace field, so the two surfaces can never
		 * drift. Neither is registered until the Host serves the namespace.
		 */
		function apply(ctx) {
			const t = ctx.locale.bind(NS);
			ctx.effect(() => ctx.locale.register(NS, { zh, en }), "dsh-browser-pilot: dictionaries");

			const form = ctx.configForms.get(NAMESPACE);
			ctx.effect(() => () => {
				try { form.dispose(); } catch { /* already gone */ }
			}, "dsh-browser-pilot: configuration form");

			ctx.effect(() => ctx.configForms.whileServed([NAMESPACE], () => {
				const face = () => ({
					t,
					browserBridgeMutate: (ops, revision) => form.mutate(ops, revision),
					hooks: { browserBridgeForm: form }
				});
				const offSection = ctx.slots.inject("settings.section", () => ctx.slots.register({
					name: "settings.section",
					id: SECTION_ID,
					order: 25,
					label: () => t("nav"),
					locale: NS,
					inject: face
				}, Section));
				const offIcon = ctx.slots.inject("settings.section.icon", () => ctx.slots.register({
					name: "settings.section.icon",
					id: SECTION_ID
				}, BrowserIcon));
				const offRow = ctx.slots.inject("plugins.row.config", () => ctx.slots.register({
					name: "plugins.row.config",
					key: "dsh-browser-pilot#dsh-browser-pilot",
					locale: NS
				}, RowCard));
				return () => {
					offRow();
					offIcon();
					offSection();
				};
			}), "dsh-browser-pilot: settings surfaces");
		}
		//#endregion

		exports.NS = NS;
		exports.NAMESPACE = NAMESPACE;
		exports.SECTION_ID = SECTION_ID;
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
