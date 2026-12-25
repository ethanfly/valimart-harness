<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/"><img src="docs/intro/flower.svg" width="188" alt="Valimart"></a>
</p>
<h1 align="center">Valimart Harness 5.0</h1>
<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/">產品介紹</a> · <a href="https://github.com/ethanfly/valimart-harness/releases">下載與安裝</a> · <a href="company/gateway/README.md">企業閘道</a> · <a href="https://github.com/ethanfly/valimart-harness/actions/workflows/valimart-production.yml">GitHub Actions</a>
</p>

<p align="center"><a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <strong>繁體中文</strong></p>

<details>
<summary>🌐 繁體中文 · Languages</summary>

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <strong>繁體中文</strong> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.it.md">Italiano</a> · <a href="README.br.md">Português (Brasil)</a> · <a href="README.da.md">Dansk</a> · <a href="README.no.md">Norsk</a> · <a href="README.pl.md">Polski</a> · <a href="README.bs.md">Bosanski</a> · <a href="README.gr.md">Ελληνικά</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ar.md">العربية</a> · <a href="README.bn.md">বাংলা</a> · <a href="README.th.md">ไทย</a> · <a href="README.vi.md">Tiếng Việt</a>

</details>

Valimart Harness 將禪道任務、專案對話、共用技能和公司模型整合到同一個工作區。公司已部署閘道時，員工只需下載桌面或終端機用戶端，兩者都內含執行環境。

## 下載與安裝

| 平台 | 桌面應用程式 · Rust / Rune | 終端機用戶端 · TUI | 企業閘道 · Node.js 24 |
| --- | --- | --- | --- |
| 元件 | `Valimart-Harness-*` | `Valimart-TUI-*` | `Valimart-Gateway-*` |
| Windows x64 | EXE / ZIP | ZIP | ZIP · Python 3.13 |
| macOS 13+ · Apple Silicon | ZIP | TAR.GZ | — |
| Linux x64 | AppImage / TAR.ZST | TAR.GZ | TAR.GZ · Python 3.9+ |

請比對相同版本的 `SHA256SUMS.txt`。Windows 安裝程式未簽章，macOS 採用本機簽章，未經 Apple 公證。Linux 可授予 AppImage 執行權限，或解壓縮後執行 `./bin/valimart-harness`。

### 桌面應用程式

確認自動找到的閘道，或輸入管理員提供的網址。使用員工帳號登入，選擇專案和獲授權的模型。首次使用瀏覽器時可能需要下載引擎。操作本機應用程式僅支援 Windows，須先授權。螢幕截圖和輸入內容可能會傳送給模型。

在「設定 → 模型」新增供應商，取得清單後勾選要共用同一把 API 金鑰的模型並儲存。也可在終端機輸入 `/valimart`，依序按 `9`、`a`。填寫 API 基底網址、協定、模型 ID 和選填的金鑰，再用 `/models` 切換。直連不要求員工登入。登入後沿用原有記憶權限，服務會收到對話、工具結果和檢索到的記憶，請只使用可信任的端點。

[Windows · Computer Use](specs/valimart-harness/25-computer-use.md) · [~/.config/valimart-harness/](specs/valimart-harness/20-gateway-manual-origin.md) · `.valimart-harness/`

### 終端機用戶端 · 公司工作區

解壓縮 TUI，將 `valimart` 或 `valimart.exe` 所在目錄加入 `PATH`。在專案目錄啟動後輸入 `/valimart`。在總覽按 `g` 設定閘道、`l` 登入、`r` 重新整理，即可查看模型、任務、通知與用量。

~~~sh
valimart --version
valimart
~~~

### 查詢工作記憶

使用同一個帳號與範圍，輸入關鍵字或完整的 `run` 編號。內建服務會在主題索引下方列出最近 8 筆有效便箋。`topics: 0` 僅表示沒有主題。查詢逾時請重試讀取，以免重複寫入。

## 企業閘道

請安裝 Node.js 24。Windows 已內含 Python，Linux 需 Python 3.9 以上。在受信任的主機執行 `start-local.cmd` 或 `./start-local.sh`。第一位完成設定的人會成為管理員。正式部署前請備份資料目錄、設定 HTTPS，再依照部署指南執行 `start-gateway.cmd` 或 `./start-gateway.sh`。

[http://127.0.0.1:8790/admin/](http://127.0.0.1:8790/admin/) · [GET /healthz](company/gateway/README.md) · `GET /readyz/memory` · `GET /readyz/models`

~~~sh
node company/gateway/server.mjs --version
~~~

## 開發與發佈

[Bun 1.4.4](https://bun.sh/) · [Node.js 24](https://nodejs.org/) · [Rust 1.99.1](packages/desktop/rust-toolchain.toml)

~~~sh
bun install --frozen-lockfile
bun run check
~~~

| 元件 | 啟動指令 |
| --- | --- |
| [CLI / TUI](packages/cli) | `bun run dev` |
| [桌面應用程式](packages/desktop) | `bun run dev:desktop` |
| [企業閘道](company/gateway) | `node company/gateway/server.mjs local` |

推送產品程式碼到 `main` 會自動建置。桌面端、TUI 與閘道共用 `vX.Y.Z` 標籤，重新執行同一次建置會沿用版本號。已部署的閘道需另外升級並保留原資料目錄。

[GitHub Releases](https://github.com/ethanfly/valimart-harness/releases) · [GitHub Pages](https://ethanfly.github.io/valimart-harness/) · [CI](.github/workflows/valimart-production.yml)

## 授權

Valimart 以 [OpenCode](https://github.com/anomalyco/opencode) 為基礎獨立開發及維護本專案。 [MIT](LICENSE) · [KRouter](company/upstream/krouter/LICENSE) · [Rust / Rune](packages/desktop/THIRD_PARTY_NOTICES.md)
