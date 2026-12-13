<div align="center">

[English](README.en.md) · [简体中文](README.md) · **日本語** · [Русский](README.ru.md)

# DSH Browser Pilot

### いつものブラウザを、エージェント専用ブラウザのように。

[DeepSeek Harness](https://github.com/deepseek-ai) のエージェントを、**すでに開いている Edge / Chrome のウィンドウ**にそのまま繋ぎます。ログイン状態も、拡張機能も、パスワードマネージャーも、普段のフィンガープリントもそのまま。ページを読み、クリックし、入力し、状態を待ち、スクリーンショットを撮り、**ライブ DOM を編集**し、**JavaScript を実行**できます。

2 つ目のブラウザも、デバッグポートも、再ログインも要りません。

[![npm](https://img.shields.io/npm/v/dsh-browser-pilot.svg)](https://www.npmjs.com/package/dsh-browser-pilot)
[![License](https://img.shields.io/badge/license-MIT-2ea44f.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A5%2020-339933?logo=nodedotjs&logoColor=white)](#開発)
[![Chrome MV3](https://img.shields.io/badge/Chrome-MV3-4285F4?logo=googlechrome&logoColor=white)](#仕組み)
[![Chrome 116+](https://img.shields.io/badge/Chrome-%E2%89%A5%20116-4285F4.svg)](#既知の制限)
[![Tests](https://img.shields.io/badge/tests-204%20unit%20%C2%B7%208%20E2E-brightgreen)](#開発)
[![Stars](https://img.shields.io/github/stars/xkzm123/dsh-browser-pilot?style=social)](https://github.com/xkzm123/dsh-browser-pilot)

</div>

---

## なぜ「専用エージェントブラウザ」ではないのか

Puppeteer、Playwright、クラウドの "browser for agents" は、どれも**別の**ブラウザを起動します。きれいな環境です——そこが問題です。ログインも cookie も拡張機能も履歴もなく、あなたが実際に使っているマシンとは似ても似つきません。その結果、毎回ログインし直し、CAPTCHA を解き直し、不正検知と格闘することになります。

|                                | 専用エージェントブラウザ（CDP / クラウド）    | **DSH Browser Pilot**                          |
| ------------------------------ | --------------------------------------------- | ---------------------------------------------- |
| 使うブラウザ                   | 別の空プロファイル（またはリモートコンテナ）  | **デスクトップで開いているあのブラウザ**       |
| ログイン / 二段階認証 / cookie | セッションごとに再ログイン                    | **すでに入っている**                           |
| 拡張機能・パスワード管理・プロキシ | 何もない                                  | **設定したとおり**                             |
| フィンガープリント / ボット判定 | 新規プロファイルで怪しまれる                  | **普段のブラウザそのもの**                     |
| 起動コスト                     | ブラウザ起動 + `--remote-debugging-port`       | **拡張機能が外へ接続。起動するものはない**     |
| データの行き先                 | 第三者クラウドを経由することもある            | **ループバックのみ、この端末から出ない**       |
| いま見ているタブを触れるか     | 触れない（自前のタブを持つ）                  | **触れる。それがそのタブ**                     |

トレードオフも正直に書きます。タブを `SIGKILL` してきれいな状態に戻すことはできませんし、ページがブラウザを落とせばエージェントも落ちます。その代わり、エージェントはあなたのタスクが実際にある環境で動きます。

## できること

- **テキストモデルに適した形でページを見る**：アクセシビリティ構造のスナップショットと安定した `ref`、可視テキスト、HTML、リンク、計算スタイル、祖先、その座標にある要素。
- **ユーザーのように操作する**：`ref` / セレクタ / 可視テキストでクリック。ネイティブの value setter 経由で入力するので React/Vue の制御コンポーネントも本当に更新されます。キーコンビネーション、スクロール、select、実ファイルのアップロード。
- **見るだけでなく、ライブ DOM を編集する**：`page.query` には Elements パネルの半分があります。属性や計算スタイルを読み、`setText`、`setHtml`、`setAttr`、`removeAttr`、`setStyle`、`remove` で変更。**デバッガー不要**なので、DevTools を開いたままでも動きます。
- **頼まれたときだけ JavaScript を実行する**：`browser_run_js` は CDP 経由でページコンテキストで評価します。毎回 `allowCdp` の明示が必要——スクリプト注入や厄介なページへのパッチはここから。
- **ページが実際に何をしたかを読む**：コンソールエラー、失敗したリクエスト、cookie、`localStorage`、ビューポート / 全ページのスクリーンショット。それぞれに専用のオプトインがあります。
- **1 往復でまとめて実行**：`browser_batch` は 1 つの時間予算の中で一連のステップ（CDP 専用メソッドを含む）を実行し、全結果を返します。
- **拡張機能がないときは Windows UI Automation に退避**：アクセシブル名でクリック、入力、ウィンドウのスクリーンショット。DOM も JS もありませんが、拡張機能も不要です。

## クイックスタート

```bash
# 1. プラグインを入れる（いずれか）
dsh plugin --profile <profile> add dsh-browser-pilot   # npm から（バージョン表示・ワンクリック更新）
#    または DSH → 設定 → プラグインマーケットで「Browser Pilot」を検索してインストール
#    オフライン:
npm pack                        # → dsh-browser-pilot-2.5.1.tgz
#    展開したディレクトリで <profile>/node_modules/dsh-browser-pilot を置き換え、DSH を再起動

# 2. 拡張機能を読み込む
#    edge://extensions → 開発者モード → パッケージ化されていない拡張機能を読み込む → このリポジトリの extension/
#    （chrome://extensions でも同じ）

# 3. ペアリング
#    DSH → 設定 → ブラウザ・パイロット → 「ペアリング文字列を取得」
#    127.0.0.1:18765#<token> の行を拡張機能のポップアップに貼り付けて保存
```

あとは普通に話しかけるだけです。

```text
あなた  Pro プランがまだ在庫あるか、今朝から価格が変わったか確認して。

Agent   browser_use        → 対象：いま見ているタブ
        browser_get_text   → "Pro プラン · 月額 2,900 円 · 残り 3"
        browser_navigate   → 料金ページを再読み込み
        browser_wait_for   { text: "Pro プラン" }
        browser_pixel      { ref: "e21", props: ["color", "opacity"] }
```

ポップアップには接続状態、デバッガー授权、「ホールド」スイッチが表示されます：

<p align="center"><img src="references/images/popup-connected.png" alt="拡張機能ポップアップ：接続済み・ペアリング済み・デバッガー許可済み" width="420"></p>

## 24 のツール

どのツールも省略可能な `tabId` を受け取ります。省略時は `browser_use` が選んだタブが対象です。`—` は追加権限なし。`browser_page_query` が 2 回出てくるのは意図的で、読み取り半分と編集半分を持つ 1 つのツールです。

### 現在地を知る

| ツール               | 内容                                                                                     | 必要 |
| -------------------- | ---------------------------------------------------------------------------------------- | ---- |
| `browser_status`     | ブリッジの現状：エンジン、接続、ペアリング文字列、プロトコル、デバッガー許可。失敗時に最初に見る。 | —    |
| `browser_use`        | 以降の呼び出しが対象とするタブを選ぶ（現在の選択も表示）。                                | —    |
| `browser_windows`    | すべてのウィンドウとタブを一覧し、現在の対象を印す。                                      | —    |
| `browser_tabs`       | `tabId`、ウィンドウ、インデックス、タイトルを一覧。                                       | —    |
| `browser_switch_tab` | ウィンドウ内 1 始まりのインデックス、または `tabId` で切り替え。                          | —    |
| `browser_page_info`  | タイトル、URL、`readyState`、ビューポート、スクロール位置——最も安い「今どこ」。           | —    |

### 読む

| ツール               | 内容                                                                                     | 必要 |
| -------------------- | ---------------------------------------------------------------------------------------- | ---- |
| `browser_snapshot`   | 操作可能なノードを 1 行ずつ：ロール、アクセシブル名、安定した `ref`、CSS セレクタ。テキストのみ。 | —    |
| `browser_get_text`   | ページ全体、または 1 要素の可視テキスト。                                                 | —    |
| `browser_page_query` | DOM 語彙：`items`、`attrs`、`query`、`count`、`text`、`title`、`url`、`html`、`links`、`meta`、`elementAt`、`styles`、そして下記の編集系。 | `cookies`/`storage` は `allowSensitive` |
| `browser_pixel`      | 1 要素の計算スタイル（色、display、opacity など）。画像なしで状態変化を検証。             | —    |
| `browser_element_at` | そのビューポート座標にある要素と祖先。                                                    | —    |

### 操作する

| ツール                  | 内容                                                                                    | 必要 |
| ----------------------- | --------------------------------------------------------------------------------------- | ---- |
| `browser_navigate`      | 絶対 `http(s)` URL へ実際に遷移、または新しいタブで開く。ブラウザは再起動しない。        | —    |
| `browser_click_element` | `ref` または CSS セレクタでクリック。スクロールして可視・有効を確認し、結果を返す。      | —    |
| `browser_click_text`    | 可視テキストが一致する最小要素をクリック。座標もスクショも不要。                        | —    |
| `browser_type_text`     | ネイティブ value setter と `input`/`change` で入力。React/Vue の制御入力も更新される。   | —    |
| `browser_press_key`     | キーコンビネーション（`Enter`、`Escape`、`CTRL+A`、`CTRL+Enter`）。ページ内のみ、ブラウザ UI には届かない。 | —    |
| `browser_scroll`        | ページまたは 1 つのスクロール要素を、絶対位置または差分でスクロール。                    | —    |
| `browser_wait_for`      | セレクタ、可視テキスト、URL パターン、`readyState` を待つ。`gone: true` で消えるのを待つ。 | —    |
| `browser_upload`        | file input に実ファイルを設定。パスは `uploadRoots` で検査され、監査ログに残る。         | debugger + `uploadRoots` |

### 深く見る・書き換える・注入する

| ツール               | 内容                                                                                          | 必要 |
| -------------------- | --------------------------------------------------------------------------------------------- | ---- |
| `browser_page_query` | 編集系：`setText`、`setHtml`、`setAttr`、`removeAttr`、`setStyle`、`remove`——DevTools を開かずに Elements パネル相当。 | —    |
| `browser_screenshot` | ビューポートまたは全ページを PNG/JPEG で保存。長辺は自動で縮小。                              | `fullPage` は debugger |
| `browser_run_js`     | CDP 経由でページ内の JS を評価し、値を返す（長い結果は切り詰め、例外情報付き）。              | debugger + `allowCdp` |
| `browser_batch`      | 多数のステップを 1 往復で実行。`page.consoleErrors` / `page.networkErrors` を含む任意のプロトコルメソッドが使える。 | ステップに依存 |

> `page.cookies`、`page.storage`、`page.consoleErrors`、`page.networkErrors` は専用ツールを持たないプロトコルメソッドです。
> `browser_batch` から呼び出し、認証情報を扱う場合は `allowSensitive: true` を付けます。

## DevTools との対応

エージェントに DevTools ウィンドウは不要です。必要なのは同じ動詞です。

| やりたいこと                     | DevTools         | 使うツール                                                                              |
| -------------------------------- | ---------------- | --------------------------------------------------------------------------------------- |
| クリックすべきボタンを探す       | Elements         | `browser_snapshot`、`browser_click_text`                                                 |
| 属性 / 計算スタイルを読む        | Elements         | `browser_page_query {op:"attrs"\|"styles"}`、`browser_pixel`                             |
| テキスト・属性・スタイルを変更、ノードを削除 | Elements | `browser_page_query {op:"setText"\|"setAttr"\|"setStyle"\|"remove"}`（デバッガー不要）    |
| スニペットを実行                 | Console          | `browser_run_js`（`allowCdp`）                                                           |
| コンソールエラーを見る           | Console          | `browser_batch` → `page.consoleErrors`                                                   |
| 失敗したリクエストを見る         | Network          | `browser_batch` → `page.networkErrors`                                                   |
| cookie / `localStorage` を読む   | Application      | `browser_batch` → `page.cookies` / `page.storage`（`allowSensitive`）                     |
| カーソル下の要素を調べる         | Elements ピッカー | `browser_element_at {x, y}`                                                              |
| スクリーンショット               | —                | `browser_screenshot`、`browser_pixel`                                                    |

## 仕組み

```mermaid
flowchart LR
  A["DSH セッション<br/>browser_* ツール（24）"] -->|プロセス内呼び出し| B["ブリッジサーバー<br/>127.0.0.1:18765<br/>token + Origin 許可リスト"]
  B <-->|"WebSocket（ループバック）"| C["MV3 拡張機能<br/>あなたの Edge / Chrome 内"]
  C -->|chrome.tabs / scripting| D["いま見ているページ"]
  C -.->|必要時のみ chrome.debugger| D
  C -.->|"Windows フォールバック：UI Automation"| E["アクセシビリティツリー + SendInput"]
```

- **拡張機能から接続しに行く。** サーバーは `127.0.0.1` のみで待ち受け、拡張機能は 64 hex の token と許可された `chrome-extension://` origin で接続します。`--remote-debugging-port` も、ブラウザ再起動も、`0.0.0.0` の待ち受けもありません。
- **DOM 操作にデバッガーは不要。** 読み取り・クリック・入力・スクリーンショット・編集系は `chrome.tabs` + `chrome.scripting`。`chrome.debugger` は本当に CDP が必要なメソッドだけ遅延アタッチし、30 秒アイドルで解放します（ホールド時を除く）。
- **ref はページ DOM に触れない。** `browser_snapshot` の ref は分離ワールドのメモリ内 Map だけに存在します。`data-*` も class も付けず、MutationObserver やフレームワークの diff からは見えません。
- **UI Automation はオプション。** Windows 限定の能力サブセットで、いまは常駐 PowerShell JSON-RPC ホスト。呼び出しごとのコールドスタートはありません。

## セキュリティモデル

| 境界             | ルール                                                                                                            |
| ---------------- | ----------------------------------------------------------------------------------------------------------------- |
| ネットワーク     | ループバックのみ。token は `~/.dsh/browser-pilot/ws-token`（`0600`）、URL には載せない。ハンドシェイクは 3 秒以内。 |
| Origin           | `Host` は `127.0.0.1:<port>`（DNS rebinding 対策）、`Origin` は許可リストの拡張機能 ID。                          |
| 任意の JS        | `page.runJs` は毎回 `allowCdp: true` と debugger 権限が必要。拒否はすべて監査ログへ。                              |
| 認証情報         | cookie / storage は毎回 `allowSensitive: true`。監査ログは値ではなく件数のみ。                                     |
| ファイル         | アップロードは `uploadRoots` 内のみ。`.ssh`、`.dsh`、`AppData` などの機密ディレクトリと `.pem`、`.key` などはルート内でも拒否。 |
| 破壊的操作       | ウィンドウ最後のタブを閉じるには `allowClose: true`。ブラウザ自体を閉じるツールはない。                            |
| 拡張機能コード   | `eval` なし、`new Function` なし、リモートスクリプトなし。CSP は `script-src 'self'` で `verify-extension` が強制。 |
| 監査             | `~/.dsh/browser-pilot/audit.log` に拒否された読み取り・アップロード・JS 実行を記録。                               |

## 既知の制限

- **`http(s)` のみ。** `chrome://`、`edge://`、拡張機能ギャラリー、Web/Edge ストアには注入できません。
- **1 タブにつきデバッガーは 1 つ。** DevTools や他の拡張機能がアタッチしていると、CDP 専用メソッド（`runJs`、`cookies`、`upload`、`consoleErrors`、`networkErrors`）は `DEBUGGER_ALREADY_ATTACHED` で失敗します。そのタブの DevTools を閉じるか、デバッガー不要の編集系を使ってください。
- **UI Automation フォールバックは能力サブセット**（Windows のみ）：DOM なし、cookie なし、JS なし。
- **リクエスト傍受やレスポンスのモックはしない。** ブラウザを操作するのであって、エミュレートするのではありません。
- **拡張機能はアンパック。** パッケージ更新後は `edge://extensions` で再読み込みしてください。

## 開発

```bash
npm run build        # src/ → extension/ + lib/client.js（esbuild、約 50 ms）
npm test             # 204 のユニット / モック E2E（node:test）
npm run typecheck    # tsc --noEmit（checkJs + @types/chrome、@types/node、@types/react）
npm run lint         # Biome lint + フォーマット
npm run verify       # 成果物の鮮度 + MV3 契約 + メソッド / エラーコード網羅
npm run e2e          # Playwright：実 Edge + アンパック拡張、8 本の受け入れチェーン
```

ブラウザ側のソースは `src/extension/**`（service worker は責務ごと、content script は DOM の関心事ごとに分割）、設定ページは `src/client/**`（JSX + CSS）。`extension/` と `lib/client.js` は**リポジトリにコミットされたビルド成果物**です——ユーザー側はゼロビルドのまま、開発者には普通のソースツリーがあります。バージョンは `package.json` に一度だけ書き、`npm run build` が manifest、`hello` フレーム、ポップアップ、ハンドシェイクへ注入し、`npm run verify` が古い成果物を検出します。

## ドキュメント

| ドキュメント | 内容 |
| ------------ | ---- |
| [docs/zh/tutorial.md](docs/zh/tutorial.md) | 中国語の完全チュートリアル：インストール、ペアリング、権限、復旧、アンインストール |
| [references/commands.md](references/commands.md) | すべてのツールとプロトコルメソッドのパラメータ（中国語） |
| [references/agent-checks.md](references/agent-checks.md) | エージェント自身が実行できる受け入れプロトコル（中国語） |
| [references/troubleshooting.md](references/troubleshooting.md) | エラーコード → 原因 → 対処（中国語） |

## License

[MIT](LICENSE) © xkzm123
