# e2e/ — real-Chromium acceptance suite

`tests/` runs the unit suite against a fake `chrome.*`. They are fast and hermetic, and they
cannot answer "does the extension actually load, do the frames actually cross a real
WebSocket, does a real DOM click move a real counter". This directory answers that: it
launches the **unpacked MV3 extension** in a real Chromium profile, starts the **real
bridge server** in-process, pairs the extension the same way a user would, and drives the
chains from `references/agent-checks.md` through `server.call(...)` — the same request
path `lib/router.js` → `lib/tools.js` use.

```
e2e/playwright.config.js   one worker, no webServer, channel/headless from env
e2e/fixtures.js            persistent context + extension + bridge server + fixture page
e2e/bridge.spec.js         S0–S6 chains + the MV3 35 s idle-survival check
```

## Run it

```bash
npm run e2e                        # same as: playwright test --config e2e/playwright.config.js
npm run e2e -- --grep S3           # one chain
npm run e2e -- --debug             # Playwright inspector (the suite is headed by default)
E2E_SKIP_SLOW=1 npm run e2e        # skip the 35 s MV3 test: ~10 s instead of ~38 s
```

No browser download is needed: the suite uses a channel that is already installed
(`playwright` is a devDependency, the browsers are Edge/Chrome on the machine). Do **not**
run `npx playwright install` for this.

| env | default | meaning |
| --- | --- | --- |
| `E2E_CHANNEL` | *(unset)* → `msedge`, then `chrome` | Playwright channel. Setting it disables the fallback. |
| `E2E_HEADLESS` | `0` | `1` runs the new headless mode (`--headless=new`, extensions supported). |
| `E2E_SKIP_SLOW` | `0` | `1` skips the 35 s service-worker idle test. |
| `CI` | — | `forbidOnly`; nothing else changes. |

Failure screenshots of the fixture page land in `e2e/.artifacts/` (gitignored).

## The chains

| test | what it proves | dispatch |
| --- | --- | --- |
| S0 | server has one connected client, `debugger` capability, extension version == server version (a `package.json` skew is annotated, not failed) | control plane |
| S1 | `tabs.list` lists the fixture tab, `tabs.get` agrees on id/url/title/windowId | `chrome.tabs` |
| S2 | `page.text` reads it; `page.snapshot` returns unique `eN` refs and walks an **open shadow root** | page-side (`scripting.executeScript`) |
| S3 | `page.click` **by ref** increments the page counter, and the extension never attached `chrome.debugger` to that tab | page-side DOM events |
| S4 | `page.type` writes through the **native value setter** (React's tracked-value trap stays at 0) and the page's own `input` listener runs with `inputType: "insertText"` | page-side |
| S5 | `page.screenshot` returns real JPEG bytes (`/9j/` prefix) with plausible dimensions; `debugger.status` reports `permission: true` | `captureVisibleTab` |
| S6 | `page.query` edits the live DOM (`setText`, `setAttr`, `setStyle`, `removeAttr`, `remove`) and the page itself agrees | page-side (no debugger) |
| slow | the MV3 worker survives 35 s idle (~30 s eviction) and still answers **on the same socket** (`connectedAt` unchanged, zero `disconnect` events) | keepalive |

"Independent evidence" in the spec: after a bridge call the test also reads the fixture
page's own counters through Playwright (`window.__e2e`). A bridge bug cannot make a
broken DOM action look green, and a Playwright-only success cannot hide a broken frame.

## What this suite cannot exercise

Playwright keeps its own CDP session on every page target, and Chromium allows **one** debugger per tab. Every CDP-only
method (`page.runJs`, `page.cookies`, `page.upload`, `page.consoleErrors`, `page.networkErrors`) therefore fails here with
`DEBUGGER_ALREADY_ATTACHED` — that is a limitation of the harness, not of the extension. Those paths are covered by
`tests/guard.test.js`, `tests/extension-boot.test.js` and the manual protocol in `references/agent-checks.md`; the
page-side chains (S1–S6) are the ones this suite proves end to end.

## Channels, measured on this machine (2026-12)

| browser | version | `--load-extension` | suite |
| --- | --- | --- | --- |
| Microsoft Edge | 158.0.4370.61 | works | 7/7 green, headed **and** `E2E_HEADLESS=1` |
| Google Chrome (branded) | 158.0.8127.108 | **ignored** (no service worker, extension never enters the profile) | fails fast with a diagnosis, by design |
| Chrome for Testing (`chromium`) | not installed | would work | needs `npx playwright install chromium` + `E2E_CHANNEL=chromium` |

Measured against this repo's 2.3.0 build (extension + `lib/` rebuilt together). The flag that
makes branded builds accept the switch again is
`--disable-features=DisableLoadExtensionCommandLineSwitch`; `fixtures.js` passes it
unconditionally. If a channel still produces no service worker, the fixture closes that
profile and throws with `tried: <channel>: …` so the reason is never a mystery.

## How pairing works (and why it is not "poking internals")

1. `lib/ws-server.js` is started in-process on an **ephemeral port** with a token
   generated for this run (`randomBytes(32)`). Nothing is written to `~/.dsh`.
2. The extension id comes from the MV3 service worker
   (`context.serviceWorkers()` / `waitForEvent('serviceworker')`), and is passed as
   `allowedExtensionIds` so the Origin check is exercised for real. The manifest's `"key"`
   keeps that id stable.
3. The fixture writes `chrome.storage.local.pair = "127.0.0.1:<port>#<token>"` from inside
   the worker and calls `chrome.runtime.reload()`. The extension only reads that key at
   boot, so the reload is the honest way to make `connect("boot")` run again.
4. `server.waitForClient()` must resolve before any test starts; the setup also fails if
   the client does not advertise `debugger`.
5. Teardown runs in a `finally` chain: context close → `server.dispose()` → fixture HTTP
   server close → temp profile removal. A failing test leaves no browser, no socket, no
   port and no directory behind (verified: zero `%TEMP%\dsh-browser-pilot-e2e-*` dirs after
   a green run and after the deliberate Chrome-channel failure).

## Why this is not in `npm test`

`npm test` is `node --test "tests/*.test.js"`: no browser, no display, no ports, ~2 s, and
it must stay that way for `prepublishOnly`. The e2e suite needs an installed Edge/Chrome, a
30 MB temp profile, a real window (or new headless), and ~38 s. Mixing them would make the
unit suite fail on machines without a browser and would hide protocol regressions behind a
browser-startup timeout. The lead wired `npm run e2e` separately on purpose.

## CI notes

- **Windows**: use `E2E_HEADLESS=1`. Headed Chromium needs an interactive desktop session,
  which a Windows runner does not have; `xvfb` is a Linux answer and does not exist here.
  Headless is not a degraded mode for this extension: Edge 158 loads unpacked extensions in
  new headless and all 7 tests pass there, on both the 2.2.2 and 2.3.0 builds.
- **Linux** (if the suite ever moves): `channel: 'chromium'` (Chrome for Testing, installed
  by `npx playwright install chromium`) or `xvfb-run -a npm run e2e` for headed. Edge is not
  on Linux; the default `msedge` channel would fail with the documented message.
- Give the job ~3 minutes: one worker, no parallelism, 35 s of it is deliberate idle.
- Keep `retries: 0`. A retry here is a silent product regression.
- Do not add `--load-extension` yourself; `fixtures.js` owns the launch args, including the
  `DisableLoadExtensionCommandLineSwitch` kill switch.
- Artifacts: `e2e/.artifacts/` (failure screenshots). Add `--trace on` when debugging a CI
  failure locally.

## Flakiness budget

- 0 retries, target 0 flakes. Measured on this machine while finishing the suite: every
  full run after the first bad assertion was corrected went green (4 headed, 3 headless),
  0 flaky. Per-test wall clock is 100–220 ms except the deliberate 35 s idle test, so a red
  run is almost always a real breakage rather than timing.
- **The one soft spot** is the MV3 idle test. Playwright keeps a CDP session attached to the
  service-worker target, which by itself can defer Chrome's eviction, so the test proves
  "the socket and the worker survive 35 s of real idling and still answer" rather than
  reproducing a bare-browser eviction experiment. If it goes red, treat it as a keepalive
  regression in `extension/background.js` (20 s ping + WebSocket activity), not as a flake.
- Known hard limits of this suite: no UIA engine, no guard gates (`allowCdp`,
  `allowSensitive`, upload denial), no popup UI, no fullPage screenshot, no cookies/storage,
  no tab-close semantics. Those stay in `tests/` (mocks) and in the manual chains in
  `references/agent-checks.md`.
