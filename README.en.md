<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/"><img src="docs/intro/flower.svg" width="188" alt="Valimart"></a>
</p>
<h1 align="center">Valimart Harness 5.0</h1>
<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/">Overview</a> · <a href="https://github.com/ethanfly/valimart-harness/releases">Downloads</a> · <a href="company/gateway/README.md">Company gateway</a> · <a href="https://github.com/ethanfly/valimart-harness/actions/workflows/valimart-production.yml">GitHub Actions</a>
</p>

<p align="center"><a href="README.md">简体中文</a> · <strong>English</strong></p>

<details>
<summary>🌐 English · Languages</summary>

<a href="README.md">简体中文</a> · <strong>English</strong> · <a href="README.zht.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.it.md">Italiano</a> · <a href="README.br.md">Português (Brasil)</a> · <a href="README.da.md">Dansk</a> · <a href="README.no.md">Norsk</a> · <a href="README.pl.md">Polski</a> · <a href="README.bs.md">Bosanski</a> · <a href="README.gr.md">Ελληνικά</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ar.md">العربية</a> · <a href="README.bn.md">বাংলা</a> · <a href="README.th.md">ไทย</a> · <a href="README.vi.md">Tiếng Việt</a>

</details>

Valimart Harness brings ZenTao tasks, project conversations, shared skills and company models into one workspace. If your team already runs a gateway, download the desktop app or terminal client. Both include their runtime.

## Downloads

| Platform | Desktop app · Rust / Rune | Terminal client · TUI | Company gateway · Node.js 24 |
| --- | --- | --- | --- |
| Component | `Valimart-Harness-*` | `Valimart-TUI-*` | `Valimart-Gateway-*` |
| Windows x64 | EXE / ZIP | ZIP | ZIP · Python 3.13 |
| macOS 13+ · Apple Silicon | ZIP | TAR.GZ | — |
| Linux x64 | AppImage / TAR.ZST | TAR.GZ | TAR.GZ · Python 3.9+ |

Check the file against `SHA256SUMS.txt` in the same release. Windows installers are unsigned. The macOS app has an ad hoc signature and is not notarized. Give the AppImage execute permission or extract the Linux archive and run `./bin/valimart-harness`. Keep `share` alongside `bin`.

### Desktop app

Confirm the detected gateway or enter the address supplied by your administrator. Sign in with your employee account and choose a project and an assigned model. The browser engine may download on first use. Controlling local apps requires permission on Windows. Screenshots and input may reach the model.

Open **Settings → Models → Add provider**. Enter the provider name, API format, base URL and optional API key. Choose **Fetch models**, check the models to use and save. They all share this provider’s key. You can also add model IDs manually. To change the selection, open **⋯ → Select models** next to the provider. Alternatively, type `/valimart` in the terminal and press `9`, then `a`. Enter the base URL, protocol, model IDs and an optional API key. Choose the saved model in the picker or with `/models`. You can connect without signing in. Once signed in, your existing memory permissions still apply. Use only trusted endpoints as they receive the conversation, tool results and recalled memories. The key is stored in the local client database. Re-enter or clear it when changing the address.

[Windows · Computer Use](specs/valimart-harness/25-computer-use.md) · [~/.config/valimart-harness/](specs/valimart-harness/20-gateway-manual-origin.md) · `.valimart-harness/`

### Terminal client · Team workspace

The Windows desktop installer adds the bundled TUI to your user `PATH`. Reopen your terminal and run `valimart` in a project directory. For a standalone installation, extract the TUI package and add its directory to `PATH`. Type `/valimart` to open the workspace. In the overview, press `g` to set the gateway, `l` to sign in and `r` to refresh. You can review models, tasks, notifications and usage.

Personal models offer the provider default, off, low, medium, high, xhigh and max reasoning effort. Support varies by model and protocol.

~~~sh
valimart --version
valimart
~~~

### Finding saved notes

Use the same account and scope. Search with a keyword or the complete `run` ID. The embedded service lists up to eight recent notes below the topic index. `topics: 0` counts topics only. If a lookup times out, retry the lookup without submitting the note again.

## Company gateway

Install Node.js 24. The Windows package includes Python. Linux needs Python 3.9 or later. Start `start-local.cmd` or `./start-local.sh` on a trusted host. The first person to complete setup becomes the administrator. For production, back up the data directory, configure HTTPS and follow the gateway guide before running `start-gateway.cmd` or `./start-gateway.sh`.

[http://127.0.0.1:8790/admin/](http://127.0.0.1:8790/admin/) · [GET /healthz](company/gateway/README.md) · `GET /readyz/memory` · `GET /readyz/models`

~~~sh
node company/gateway/server.mjs --version
~~~

## Development and releases

[Bun 1.4.4](https://bun.sh/) · [Node.js 24](https://nodejs.org/) · [Rust 1.99.1](packages/desktop/rust-toolchain.toml)

~~~sh
bun install --frozen-lockfile
bun run check
~~~

| Component | Command |
| --- | --- |
| [CLI / TUI](packages/cli) | `bun run dev` |
| [Desktop app](packages/desktop) | `bun run dev:desktop` |
| [Company gateway](company/gateway) | `node company/gateway/server.mjs local` |

Production changes on `main` trigger a versioned build. The desktop app, TUI and gateway share a `vX.Y.Z` tag. A retry keeps its version. Deploy gateway upgrades separately and retain the data directory.

[GitHub Releases](https://github.com/ethanfly/valimart-harness/releases) · [GitHub Pages](https://ethanfly.github.io/valimart-harness/) · [CI](.github/workflows/valimart-production.yml)

## License

Valimart maintains this independent project based on [OpenCode](https://github.com/anomalyco/opencode). [MIT](LICENSE) · [KRouter](company/upstream/krouter/LICENSE) · [Rust / Rune](packages/desktop/THIRD_PARTY_NOTICES.md)
