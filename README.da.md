<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/"><img src="docs/intro/flower.svg" width="188" alt="Valimart"></a>
</p>
<h1 align="center">Valimart Harness 5.0</h1>
<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/">Overblik</a> · <a href="https://github.com/ethanfly/valimart-harness/releases">Hent filer</a> · <a href="company/gateway/README.md">Virksomhedens gateway</a> · <a href="https://github.com/ethanfly/valimart-harness/actions/workflows/valimart-production.yml">GitHub Actions</a>
</p>

<p align="center"><a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <strong>Dansk</strong></p>

<details>
<summary>🌐 Dansk · Languages</summary>

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <a href="README.zht.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.it.md">Italiano</a> · <a href="README.br.md">Português (Brasil)</a> · <strong>Dansk</strong> · <a href="README.no.md">Norsk</a> · <a href="README.pl.md">Polski</a> · <a href="README.bs.md">Bosanski</a> · <a href="README.gr.md">Ελληνικά</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ar.md">العربية</a> · <a href="README.bn.md">বাংলা</a> · <a href="README.th.md">ไทย</a> · <a href="README.vi.md">Tiếng Việt</a>

</details>

Valimart Harness samler ZenTao-opgaver, projektsamtaler, delte færdigheder og teamets modeller. Hvis virksomheden allerede har en gateway, kan du nøjes med én klient. Begge har det nødvendige kørselsmiljø indbygget.

## Hent filer

| Platform | Skrivebordsapp · Rust / Rune | Terminalklient · TUI | Virksomhedens gateway · Node.js 24 |
| --- | --- | --- | --- |
| Komponent | `Valimart-Harness-*` | `Valimart-TUI-*` | `Valimart-Gateway-*` |
| Windows x64 | EXE / ZIP | ZIP | ZIP · Python 3.13 |
| macOS 13+ · Apple Silicon | ZIP | TAR.GZ | — |
| Linux x64 | AppImage / TAR.ZST | TAR.GZ | TAR.GZ · Python 3.9+ |

Kontrollér filen med `SHA256SUMS.txt` fra samme udgivelse. Windows-installationsprogrammet er usigneret. macOS-appen har en ad hoc-signatur uden Apples godkendelse. På Linux kan du gøre AppImage-filen eksekverbar eller pakke arkivet ud og køre `./bin/valimart-harness`.

### Skrivebordsapp

Bekræft den fundne gateway, eller indtast adressen fra administratoren. Log ind med din arbejdskonto, og vælg projekt og model. Styring af lokale apps kræver tilladelse i Windows. Skærmbilleder og indtastet tekst kan blive sendt til modellen.

Gå til Indstillinger → Modeller, tilføj en udbyder, hent listen, og vælg de modeller, der skal bruge den samme API-nøgle. Du kan også skrive `/valimart` i terminalen, og tryk på `9` og derefter `a`. Angiv basis-URL, protokol, model-id’er og eventuelt en API-nøgle. Vælg modellen med `/models`. Direkte forbindelse kræver ikke login. Når du er logget ind, gælder dine hidtidige rettigheder til hukommelsen. Brug kun tjenester, du har tillid til, da de modtager samtalen, værktøjsresultater og hentede minder.

[Windows · Computer Use](specs/valimart-harness/25-computer-use.md) · [~/.config/valimart-harness/](specs/valimart-harness/20-gateway-manual-origin.md) · `.valimart-harness/`

### Terminalklient · Teamets arbejdsområde

Pak TUI-arkivet ud, og føj mappen med `valimart` eller `valimart.exe` til `PATH`. Start klienten i projektmappen, og skriv `/valimart`. Tryk på `g` for at angive adressen, `l` for at logge ind og `r` for at opdatere oversigten.

~~~sh
valimart --version
valimart
~~~

### Find gemte noter

Brug samme konto og område. Søg efter et nøgleord eller hele `run`-id’et. Den indbyggede tjeneste viser op til otte nye noter under emneoversigten. `topics: 0` tæller kun emner. Gentag kun søgningen, hvis tiden løber ud.

## Virksomhedens gateway

Installér Node.js 24. Windows-pakken indeholder Python. Linux kræver Python 3.9 eller nyere. Kør `start-local.cmd` eller `./start-local.sh` på en betroet maskine. Den første, der fuldfører opsætningen, bliver administrator. Sikkerhedskopiér data, og konfigurér HTTPS, før du kører `start-gateway.cmd` eller `./start-gateway.sh`.

[http://127.0.0.1:8790/admin/](http://127.0.0.1:8790/admin/) · [GET /healthz](company/gateway/README.md) · `GET /readyz/memory` · `GET /readyz/models`

~~~sh
node company/gateway/server.mjs --version
~~~

## Udvikling og udgivelser

[Bun 1.4.4](https://bun.sh/) · [Node.js 24](https://nodejs.org/) · [Rust 1.99.1](packages/desktop/rust-toolchain.toml)

~~~sh
bun install --frozen-lockfile
bun run check
~~~

| Komponent | Kommando |
| --- | --- |
| [CLI / TUI](packages/cli) | `bun run dev` |
| [Skrivebordsapp](packages/desktop) | `bun run dev:desktop` |
| [Virksomhedens gateway](company/gateway) | `node company/gateway/server.mjs local` |

Ændringer i produktionskoden på `main` bygger klienterne og gatewayen med samme mærke `vX.Y.Z`. En gentagelse beholder versionsnummeret. Opdatér gatewayen separat, og behold datamappen.

[GitHub Releases](https://github.com/ethanfly/valimart-harness/releases) · [GitHub Pages](https://ethanfly.github.io/valimart-harness/) · [CI](.github/workflows/valimart-production.yml)

## Licens

Valimart vedligeholder dette uafhængige projekt baseret på [OpenCode](https://github.com/anomalyco/opencode). [MIT](LICENSE) · [KRouter](company/upstream/krouter/LICENSE) · [Rust / Rune](packages/desktop/THIRD_PARTY_NOTICES.md)
