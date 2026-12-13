<div align="center">

**English** · [简体中文](README.md) · [日本語](README.ja.md) · [Русский](README.ru.md)

# DSH Browser Pilot

### Your own browser, driven like an agent browser.

Point a [DeepSeek Harness](https://github.com/deepseek-ai) agent at the Edge/Chrome window you already have open —
logged in, with your extensions, your saved passwords and your normal fingerprint — and let it read the page, click,
type, wait, screenshot, **edit the live DOM** and **run JavaScript**.

No second browser. No debug port. No "log in again".

[![npm](https://img.shields.io/npm/v/dsh-browser-pilot.svg)](https://www.npmjs.com/package/dsh-browser-pilot)
[![License](https://img.shields.io/badge/license-MIT-2ea44f.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A5%2020-339933?logo=nodedotjs&logoColor=white)](#development)
[![Chrome MV3](https://img.shields.io/badge/Chrome-MV3-4285F4?logo=googlechrome&logoColor=white)](#how-it-works)
[![Chrome 116+](https://img.shields.io/badge/Chrome-%E2%89%A5%20116-4285F4.svg)](#known-limits)
[![Tests](https://img.shields.io/badge/tests-204%20unit%20%C2%B7%208%20E2E-brightgreen)](#development)
[![Stars](https://img.shields.io/github/stars/xkzm123/dsh-browser-pilot?style=social)](https://github.com/xkzm123/dsh-browser-pilot)

</div>

---

## Why not a dedicated agent browser?

Puppeteer, Playwright and hosted "browser for agents" services launch a **separate** browser. It is a clean room — and
that is the problem: it has no logins, no cookies, no extensions, no history, and it looks nothing like the machine you
actually use. You end up re-authenticating, re-solving captchas and fighting fraud checks, on a browser nobody wanted.

|                                       | Dedicated agent browser (CDP / cloud)         | **DSH Browser Pilot**                                  |
| ------------------------------------- | --------------------------------------------- | ------------------------------------------------------ |
| Which browser                        | a second, empty profile (or a remote container) | **the one already open on your desktop**             |
| Logins, 2FA, cookies                 | you sign in again, every session              | **already there**                                      |
| Extensions, password manager, proxy  | missing                                       | **exactly as you configured them**                     |
| Fingerprint / bot checks             | new profile, often flagged                    | **your normal browser**                                |
| Start-up cost                         | launch a browser, expose `--remote-debugging-port` | **the extension dials out; nothing to launch**   |
| Where your data goes                 | possibly a third-party cloud                  | **loopback only, stays on this machine**               |
| Can it touch the tab you are reading? | no, it has its own tabs                       | **yes — it is that tab**                               |

The trade-off is honest: you cannot `SIGKILL` a tab into a clean state, and a page that breaks your browser breaks the
agent too. In exchange, the agent works in the environment where your task actually lives.

## What it can do

- **See the page the way a text model should.** An accessibility-shaped snapshot with stable `ref`s, visible text,
  HTML, links, computed styles, ancestors, and "what element is at this pixel".
- **Act like a user.** Click by ref, selector or visible text; type through the native value setter so React/Vue
  controlled inputs actually update; key combos, scrolling, selects, real file uploads.
- **Inspect *and edit* the live DOM.** `page.query` has the Elements-panel half: read attributes and computed styles,
  then `setText`, `setHtml`, `setAttr`, `removeAttr`, `setStyle`, `remove` — **no debugger needed**, so it still works
  while DevTools is open on that tab.
- **Run JavaScript when you ask for it.** `browser_run_js` evaluates in the page context through CDP, behind an
  explicit `allowCdp` acknowledgement — that is how you inject a script or patch a hostile page.
- **Read what the page really did.** Console errors and failed requests, cookies and `localStorage`, viewport and
  full-page screenshots — each behind its own opt-in.
- **Do it in one round trip.** `browser_batch` runs a whole sequence of steps (including CDP-only methods) under one
  time budget and returns every result.
- **Fall back to Windows UI Automation** when no extension is connected: accessible-name clicks, typing, window
  screenshots — no DOM, no JavaScript, but no extension required either.

## Quick start

```bash
# 1. install the plugin — pick one
dsh plugin --profile <profile> add dsh-browser-pilot   # from npm: versioned, one-click updates
#    or: DSH → Settings → Plugin market → search "Browser Pilot" → Install
#    offline: npm pack → dsh-browser-pilot-2.5.2.tgz, unpack over <profile>/node_modules/dsh-browser-pilot

# 2. load the extension
#    edge://extensions  →  Developer mode  →  Load unpacked  →  this repo's extension/ folder
#    (chrome://extensions works the same way)

# 3. pair it
#    DSH → Settings → Browser Pilot → "Get pairing string"
#    paste the 127.0.0.1:18765#<token> line into the extension popup → Save
```

Then just ask:

```text
You    Check whether the "Pro" plan is still in stock, and if the price changed since this morning.

Agent  browser_use        → target: the tab you are reading
       browser_get_text   → "Pro plan · $29/mo · 3 seats left"
       browser_navigate   → reload the pricing page
       browser_wait_for   { text: "Pro plan" }
       browser_pixel      { ref: "e21", props: ["color", "opacity"] }
```

The popup shows the live link state, the debugger grant and a "hold" switch that keeps the debugger attached:

<p align="center"><img src="references/images/popup-connected.png" alt="Extension popup: connected, paired, debugger granted" width="420"></p>

## The 24 tools

Every tool accepts an optional `tabId`; without one it acts on the tab `browser_use` selected. `—` means no extra
permission. `browser_page_query` appears twice on purpose — it is one tool with a read half and an edit half.

### Find your way around

| Tool                 | What it does                                                                                   | Needs |
| -------------------- | ---------------------------------------------------------------------------------------------- | ----- |
| `browser_status`     | How the bridge is wired right now: engine, connection, pairing string, protocol, debugger grant. Start here when a call fails. | — |
| `browser_use`        | Choose the tab later calls act on (and show what is currently chosen).                          | —     |
| `browser_windows`    | List every open window and its tabs, marking the current target.                                | —     |
| `browser_tabs`       | List tabs with `tabId`, window, index and title.                                                | —     |
| `browser_switch_tab` | Switch target by 1-based index or `tabId`.                                                      | —     |
| `browser_page_info`  | Title, URL, `readyState`, viewport size and scroll offset — the cheapest "where am I".          | —     |

### Read

| Tool                 | What it does                                                                                              | Needs |
| -------------------- | --------------------------------------------------------------------------------------------------------- | ----- |
| `browser_snapshot`   | One line per interactive node: role, accessible name, a stable `ref`, a CSS selector. Text only, no images. | —     |
| `browser_get_text`   | Visible text of the page, or of one element.                                                              | —     |
| `browser_page_query` | The DOM vocabulary: `items`, `attrs`, `query`, `count`, `text`, `title`, `url`, `html`, `links`, `meta`, `elementAt`, `styles` — and the edit ops below. | `allowSensitive` for `cookies`/`storage` |
| `browser_pixel`      | Computed style values of one element (colour, display, opacity…). Verify a state change without an image.  | —     |
| `browser_element_at` | Which element sits at a viewport point, plus its ancestors.                                               | —     |

### Act

| Tool                  | What it does                                                                                                | Needs |
| --------------------- | ----------------------------------------------------------------------------------------------------------- | ----- |
| `browser_navigate`    | Real navigation to an absolute `http(s)` URL, or open it in a new tab. Never restarts the browser.           | —     |
| `browser_click_element` | Click by `ref` or CSS selector; scrolls into view, checks visibility/enabled state, reports the result.    | —     |
| `browser_click_text`  | Click the smallest element whose visible text matches — no coordinates, no screenshot.                       | —     |
| `browser_type_text`   | Type through the native value setter and fire `input`/`change`, so React/Vue controlled inputs see it.       | —     |
| `browser_press_key`   | Key combos (`Enter`, `Escape`, `CTRL+A`, `CTRL+Enter`); page-scoped, cannot reach browser chrome.            | —     |
| `browser_scroll`      | Scroll the page or one scrollable element, by absolute position or delta.                                    | —     |
| `browser_wait_for`    | Wait for a selector, visible text, URL pattern or `readyState`; `gone: true` waits for disappearance.        | —     |
| `browser_upload`      | Put real files into a file input. Paths are checked against `uploadRoots` and audited.                      | debugger + `uploadRoots` |

### Inspect deeper, edit, inject

| Tool                 | What it does                                                                                                        | Needs |
| -------------------- | ------------------------------------------------------------------------------------------------------------------- | ----- |
| `browser_page_query` | Edit ops: `setText`, `setHtml`, `setAttr`, `removeAttr`, `setStyle`, `remove` — the Elements panel, without DevTools. | —     |
| `browser_screenshot` | Save the viewport or the full page as PNG/JPEG, downscaled to a sane longest edge.                                  | debugger for `fullPage` |
| `browser_run_js`     | Evaluate JavaScript in the page through CDP and return its value (truncated, with exception details).                | debugger + `allowCdp` |
| `browser_batch`      | Run many steps in one round trip; any protocol method works, including `page.consoleErrors` / `page.networkErrors`.  | inherits from the steps |
| `browser_fetch`      | Send one request from the page: `world:"isolated"` (default) runs in the content script — no page `connect-src` limit, **works while DevTools owns the tab**; `world:"main"` uses the page's own `fetch`, so page interceptors and `browser_capture` see it. `sameOriginOnly:true` refuses a cross-origin target before anything is sent. | — |
| `browser_capture`    | MAIN-world collector for fetch / XHR / WebSocket: `start`, `read`, `stop`. A read falls back to the page's own ring after a worker restart, so it never reports an empty capture. | — |

> `page.cookies`, `page.storage`, `page.consoleErrors` and `page.networkErrors` are protocol methods without a
> dedicated tool — reach them through `browser_batch`, with `allowSensitive: true` where credentials are involved.

## DevTools, mapped

The agent does not need a DevTools window; it needs the same verbs. This is where they live:

| You would…                       | DevTools        | Tool                                                                                   |
| -------------------------------- | --------------- | -------------------------------------------------------------------------------------- |
| find the button to click         | Elements        | `browser_snapshot`, `browser_click_text`                                                |
| read an attribute / computed CSS | Elements        | `browser_page_query {op:"attrs"\|"styles"}`, `browser_pixel`                            |
| change text, an attribute, a style, delete a node | Elements | `browser_page_query {op:"setText"\|"setAttr"\|"setStyle"\|"remove"}` (no debugger) |
| run a snippet                    | Console         | `browser_run_js` (`allowCdp`)                                                           |
| read console errors              | Console         | `browser_batch` → `page.consoleErrors`                                                  |
| see failed requests              | Network         | `browser_batch` → `page.networkErrors`                                                  |
| send a request from the page     | Network → "Copy as fetch" | `browser_fetch` (`world:"main"` puts it in the page's own context)               |
| watch a request and its response | Network → Fetch/XHR | `browser_capture {action:"start"}` → drive the page → `{action:"read"}`              |
| read cookies / `localStorage`    | Application     | `browser_batch` → `page.cookies` / `page.storage` (`allowSensitive`)                     |
| inspect the element under the cursor | Elements picker | `browser_element_at {x, y}`                                                        |
| take a screenshot                 | —               | `browser_screenshot`, `browser_pixel`                                                   |

## How it works

```mermaid
flowchart LR
  A["DSH session<br/>browser_* tools (24)"] -->|in-process call| B["Bridge server<br/>127.0.0.1:18765<br/>token + Origin allowlist"]
  B <-->|"WebSocket (loopback)"| C["MV3 extension<br/>in your Edge / Chrome"]
  C -->|chrome.tabs / scripting| D["The page you are looking at"]
  C -.->|chrome.debugger, on demand| D
  C -.->|"Windows fallback: UI Automation"| E["Accessible tree + SendInput"]
```

- **The extension dials out.** The server listens on `127.0.0.1` only; the extension connects with a 64-hex token and a
  whitelisted `chrome-extension://` origin. No `--remote-debugging-port`, no browser restart, no open port on `0.0.0.0`.
- **DOM work needs no debugger.** Reading, clicking, typing, screenshots and the edit ops ride `chrome.tabs` +
  `chrome.scripting`. `chrome.debugger` is attached lazily, only for methods that truly need CDP, and released after
  30 s idle unless held.
- **Refs never touch the page.** `browser_snapshot` refs live in an in-memory map in the isolated world — no
  `data-*`, no class, no marker a MutationObserver or a framework diff could see.
- **Network work needs no debugger.** `browser_fetch` sends from the content script (page cookies included) and
  `browser_capture` hooks `fetch` / XHR / WebSocket in the page's MAIN world, relaying entries through a
  `CustomEvent` on `document` — never `window.postMessage`, so a page's own `message` listeners stay untouched.
  Neither path touches `chrome.debugger`, which is why both keep working with F12 open.
- **The UI Automation engine is optional.** Windows-only, no DOM/cookies/JS, and now a persistent PowerShell
  JSON-RPC host instead of a cold start per call.

## Security model

| Boundary              | Rule                                                                                                              |
| --------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Network               | Loopback only. Token in `~/.dsh/browser-pilot/ws-token` (`0600`), never in a URL. Handshake within 3 s.           |
| Origins               | `Host` must be `127.0.0.1:<port>` (DNS-rebinding guard) and `Origin` must be an allowlisted extension id.          |
| Arbitrary JavaScript  | `page.runJs` requires `allowCdp: true` per call **and** the debugger permission; every refusal is audited.         |
| Network requests      | `page.fetch` sends same-origin with the page cookies; cross-origin stays bounded by CORS and is never bypassed. `sameOriginOnly` refuses a cross-origin target up front; bodies are capped at 20 000 chars (200 000 max) and `bytes` counts real UTF-8. |
| Credentials           | Cookies / storage need `allowSensitive: true` per call; results are counted, not dumped, in the audit log.         |
| Files                 | Uploads must sit inside `uploadRoots`; sensitive directories (`.ssh`, `.dsh`, `AppData`…) and credential extensions (`.pem`, `.key`) are refused even inside a root. |
| Destructive actions   | Closing the last tab of a window needs `allowClose: true`; no tool closes the browser.                             |
| Extension code        | No `eval`, no `new Function`, no remote script; the CSP is `script-src 'self'`. `verify-extension` enforces it.    |
| Audit trail           | `~/.dsh/browser-pilot/audit.log` records blocked reads, uploads and JavaScript attempts.                          |

## Known limits

- **`http(s)` only.** `chrome://`, `edge://`, the extension gallery and the Web/Edge stores cannot be scripted.
- **One debugger per tab.** If DevTools (or another extension) is attached to a tab, the CDP-only methods
  (`runJs`, `cookies`, `upload`, `consoleErrors`, `networkErrors`) fail with `DEBUGGER_ALREADY_ATTACHED`. Close DevTools
  on that tab — or use the edit ops, which do not need it.
- **The UI Automation fallback is a capability subset** (Windows): no DOM, no cookies, no JavaScript.
- **No CORS bypass.** A cross-origin response without `Access-Control-Allow-Origin` cannot be read from a page realm;
  `browser_fetch` names that in its hint instead of reporting a generic network error, and `sameOriginOnly: true`
  refuses the target before a byte is sent.
- **A paused breakpoint freezes the page.** While the renderer sits on a breakpoint, `browser_fetch` can neither send
  nor resolve a request and `browser_capture` records nothing new: resume (F8) and retry. Reading entries that were
  already recorded still works.
- **No request interception or response mocking.** This drives a browser, it does not emulate one.
- **The extension is unpacked.** After updating the package, reload it in `edge://extensions`.

## Development

```bash
npm run build        # src/ → extension/ + lib/client.js (esbuild, ~50 ms)
npm test             # 204 unit / mock end-to-end tests (node:test)
npm run typecheck    # tsc --noEmit (checkJs + @types/chrome, @types/node, @types/react)
npm run lint         # Biome lint + format
npm run verify       # artifact freshness + MV3 contract + method/error-code coverage
npm run e2e          # Playwright: real Edge, unpacked extension, 8 acceptance chains
```

The browser half is written as modules in `src/extension/**` (the service worker is split by responsibility, the
content script by DOM concern) and the settings page as JSX + CSS in `src/client/**`. `extension/` and `lib/client.js`
are **committed build artifacts** — users still get zero build, developers get a normal source tree. The version lives
once, in `package.json`; `npm run build` injects it into the manifest, the `hello` frame, the popup and the server
handshake, and `npm run verify` fails when an artifact is stale.

## Docs

| Document | What is inside |
| -------- | -------------- |
| [docs/zh/tutorial.md](docs/zh/tutorial.md) | Full Chinese walkthrough: install, pairing, permissions, recovery, uninstall |
| [references/commands.md](references/commands.md) | Every tool and protocol method with parameters (Chinese) |
| [references/agent-checks.md](references/agent-checks.md) | Acceptance protocol an agent can run end to end (Chinese) |
| [references/troubleshooting.md](references/troubleshooting.md) | Error code → cause → fix (Chinese) |

## License

[MIT](LICENSE) © xkzm123
