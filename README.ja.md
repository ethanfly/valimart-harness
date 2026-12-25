<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/"><img src="docs/intro/flower.svg" width="188" alt="Valimart"></a>
</p>
<h1 align="center">Valimart Harness 5.0</h1>
<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/">製品紹介</a> · <a href="https://github.com/ethanfly/valimart-harness/releases">ダウンロード</a> · <a href="company/gateway/README.md">社内ゲートウェイ</a> · <a href="https://github.com/ethanfly/valimart-harness/actions/workflows/valimart-production.yml">GitHub Actions</a>
</p>

<p align="center"><a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <strong>日本語</strong></p>

<details>
<summary>🌐 日本語 · Languages</summary>

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <a href="README.zht.md">繁體中文</a> · <strong>日本語</strong> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.it.md">Italiano</a> · <a href="README.br.md">Português (Brasil)</a> · <a href="README.da.md">Dansk</a> · <a href="README.no.md">Norsk</a> · <a href="README.pl.md">Polski</a> · <a href="README.bs.md">Bosanski</a> · <a href="README.gr.md">Ελληνικά</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ar.md">العربية</a> · <a href="README.bn.md">বাংলা</a> · <a href="README.th.md">ไทย</a> · <a href="README.vi.md">Tiếng Việt</a>

</details>

Valimart Harness では、禅道（ZenTao）のタスク、プロジェクトの会話、共有スキル、社内モデルを一か所で扱えます。社内にゲートウェイがあれば、実行環境を同梱したデスクトップ版かターミナル版を選ぶだけです。

## ダウンロード

| 対応環境 | デスクトップアプリ · Rust / Rune | ターミナル版 · TUI | 社内ゲートウェイ · Node.js 24 |
| --- | --- | --- | --- |
| コンポーネント | `Valimart-Harness-*` | `Valimart-TUI-*` | `Valimart-Gateway-*` |
| Windows x64 | EXE / ZIP | ZIP | ZIP · Python 3.13 |
| macOS 13+ · Apple Silicon | ZIP | TAR.GZ | — |
| Linux x64 | AppImage / TAR.ZST | TAR.GZ | TAR.GZ · Python 3.9+ |

同じリリースの `SHA256SUMS.txt` と照合してください。Windows 版は未署名です。macOS 版はアドホック署名済みで、Apple の公証は受けていません。Linux では AppImage に実行権限を付けるか、展開後に `./bin/valimart-harness` を実行します。

### デスクトップアプリ

検出されたゲートウェイを確認するか、管理者から受け取ったアドレスを入力します。社員アカウントでログインし、プロジェクトとモデルを選択します。ブラウザーの初回利用時にエンジンをダウンロードする場合があります。ローカルアプリの操作は Windows 限定で、許可が必要です。画面や入力内容がモデルに送信されることがあります。

「設定 → モデル」でプロバイダーを追加し、一覧を取得して同じ API キーで利用するモデルにチェックを入れます。ターミナルでは `/valimart` を開き、`9`、`a` の順に押します。ベース URL、プロトコル、モデル ID、必要に応じて API キーを入力し、`/models` で切り替えます。直接接続には社員ログインは不要です。ログイン後は既存のメモリ権限が適用されます。会話、ツールの結果、取得したメモリが送信されるため、信頼できる接続先のみを使ってください。

[Windows · Computer Use](specs/valimart-harness/25-computer-use.md) · [~/.config/valimart-harness/](specs/valimart-harness/20-gateway-manual-origin.md) · `.valimart-harness/`

### ターミナル版 · 社内ワークスペース

TUI を展開し、`valimart` または `valimart.exe` があるディレクトリを `PATH` に追加します。プロジェクト内で起動して `/valimart` を入力します。概要画面では `g` で接続先を設定し、`l` でログイン、`r` で更新します。タスク、通知、使用量を確認できます。

~~~sh
valimart --version
valimart
~~~

### 保存したメモの検索

保存時と同じアカウントと範囲で、キーワードか `run` 番号全体を検索します。内蔵サービスはトピック一覧の下に最新の有効なメモを 8 件まで表示します。`topics: 0` はトピック数だけを示します。タイムアウト時は検索だけをやり直してください。

## 社内ゲートウェイ

Node.js 24 を用意します。Windows 版には Python が同梱されています。Linux では Python 3.9 以上が必要です。信頼できる端末で `start-local.cmd` または `./start-local.sh` を実行します。最初に設定を完了した人が管理者になります。本番環境ではデータをバックアップし、HTTPS を設定してから `start-gateway.cmd` または `./start-gateway.sh` を実行します。

[http://127.0.0.1:8790/admin/](http://127.0.0.1:8790/admin/) · [GET /healthz](company/gateway/README.md) · `GET /readyz/memory` · `GET /readyz/models`

~~~sh
node company/gateway/server.mjs --version
~~~

## 開発とリリース

[Bun 1.4.4](https://bun.sh/) · [Node.js 24](https://nodejs.org/) · [Rust 1.99.1](packages/desktop/rust-toolchain.toml)

~~~sh
bun install --frozen-lockfile
bun run check
~~~

| コンポーネント | コマンド |
| --- | --- |
| [CLI / TUI](packages/cli) | `bun run dev` |
| [デスクトップアプリ](packages/desktop) | `bun run dev:desktop` |
| [社内ゲートウェイ](company/gateway) | `node company/gateway/server.mjs local` |

`main` の製品コードの変更で自動ビルドが始まります。デスクトップ版、TUI、ゲートウェイは同じ `vX.Y.Z` タグを使います。再実行時も番号は同じです。稼働中のゲートウェイはデータを引き継いで別途更新します。

[GitHub Releases](https://github.com/ethanfly/valimart-harness/releases) · [GitHub Pages](https://ethanfly.github.io/valimart-harness/) · [CI](.github/workflows/valimart-production.yml)

## ライセンス

Valimart が [OpenCode](https://github.com/anomalyco/opencode) をベースに独自に開発・保守しています。 [MIT](LICENSE) · [KRouter](company/upstream/krouter/LICENSE) · [Rust / Rune](packages/desktop/THIRD_PARTY_NOTICES.md)
