<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/"><img src="docs/intro/flower.svg" width="188" alt="Valimart"></a>
</p>
<h1 align="center">Valimart Harness 5.0</h1>
<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/">Oversikt</a> · <a href="https://github.com/ethanfly/valimart-harness/releases">Nedlastinger</a> · <a href="company/gateway/README.md">Bedriftens gateway</a> · <a href="https://github.com/ethanfly/valimart-harness/actions/workflows/valimart-production.yml">GitHub Actions</a>
</p>

<p align="center"><a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <strong>Norsk</strong></p>

<details>
<summary>🌐 Norsk · Languages</summary>

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <a href="README.zht.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.it.md">Italiano</a> · <a href="README.br.md">Português (Brasil)</a> · <a href="README.da.md">Dansk</a> · <strong>Norsk</strong> · <a href="README.pl.md">Polski</a> · <a href="README.bs.md">Bosanski</a> · <a href="README.gr.md">Ελληνικά</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ar.md">العربية</a> · <a href="README.bn.md">বাংলা</a> · <a href="README.th.md">ไทย</a> · <a href="README.vi.md">Tiếng Việt</a>

</details>

Valimart Harness samler ZenTao-oppgaver, prosjektsamtaler, delte ferdigheter og bedriftens modeller. Har dere allerede en gateway, trenger du bare én klient. Begge har innebygd kjøremiljø.

## Nedlastinger

| Plattform | Skrivebordsapp · Rust / Rune | Terminalklient · TUI | Bedriftens gateway · Node.js 24 |
| --- | --- | --- | --- |
| Komponent | `Valimart-Harness-*` | `Valimart-TUI-*` | `Valimart-Gateway-*` |
| Windows x64 | EXE / ZIP | ZIP | ZIP · Python 3.13 |
| macOS 13+ · Apple Silicon | ZIP | TAR.GZ | — |
| Linux x64 | AppImage / TAR.ZST | TAR.GZ | TAR.GZ · Python 3.9+ |

Kontroller filen mot `SHA256SUMS.txt` fra samme utgivelse. Windows-installasjonsprogrammet er usignert. macOS-appen har en ad hoc-signatur uten godkjenning fra Apple. På Linux kan du gjøre AppImage-filen kjørbar eller pakke ut arkivet og kjøre `./bin/valimart-harness`.

### Skrivebordsapp

Bekreft gatewayen som ble funnet, eller oppgi adressen fra administratoren. Logg inn med jobbkontoen og velg prosjekt og modell. Styring av lokale apper krever tillatelse i Windows. Skjermbilder og tekst du skriver inn, kan bli sendt til modellen.

Gå til Innstillinger → Modeller, legg til en leverandør, hent listen og velg modellene som skal bruke samme API-nøkkel. Du kan også skrive `/valimart` i terminalen og trykk `9` og deretter `a`. Oppgi basisadresse, protokoll, modell-ID-er og eventuelt en API-nøkkel. Velg modell med `/models`. Direkte tilkobling krever ingen innlogging. Etter innlogging gjelder de samme tilgangene til minnet. Bruk bare tjenester du stoler på, siden de mottar samtalen, verktøyresultatene og informasjonen som hentes fra minnet.

[Windows · Computer Use](specs/valimart-harness/25-computer-use.md) · [~/.config/valimart-harness/](specs/valimart-harness/20-gateway-manual-origin.md) · `.valimart-harness/`

### Terminalklient · Teamets arbeidsområde

Pakk ut TUI-arkivet og legg mappen med `valimart` eller `valimart.exe` i `PATH`. Start klienten i prosjektmappen og skriv `/valimart`. I oversikten bruker du `g` til å angi adressen, `l` til å logge inn og `r` til å oppdatere visningen.

~~~sh
valimart --version
valimart
~~~

### Finn lagrede notater

Bruk samme konto og område. Søk etter et nøkkelord eller hele `run`-ID-en. Den innebygde tjenesten viser opptil åtte nylige notater under emneoversikten. `topics: 0` teller bare emner. Hvis tiden går ut, gjentar du bare søket.

## Bedriftens gateway

Installer Node.js 24. Windows-pakken inkluderer Python. Linux krever Python 3.9 eller nyere. Kjør `start-local.cmd` eller `./start-local.sh` på en maskin du stoler på. Den som fullfører oppsettet først, blir administrator. Sikkerhetskopier data og sett opp HTTPS før du kjører `start-gateway.cmd` eller `./start-gateway.sh`.

[http://127.0.0.1:8790/admin/](http://127.0.0.1:8790/admin/) · [GET /healthz](company/gateway/README.md) · `GET /readyz/memory` · `GET /readyz/models`

~~~sh
node company/gateway/server.mjs --version
~~~

## Utvikling og utgivelser

[Bun 1.4.4](https://bun.sh/) · [Node.js 24](https://nodejs.org/) · [Rust 1.99.1](packages/desktop/rust-toolchain.toml)

~~~sh
bun install --frozen-lockfile
bun run check
~~~

| Komponent | Kommando |
| --- | --- |
| [CLI / TUI](packages/cli) | `bun run dev` |
| [Skrivebordsapp](packages/desktop) | `bun run dev:desktop` |
| [Bedriftens gateway](company/gateway) | `node company/gateway/server.mjs local` |

Endringer i produksjonskoden på `main` bygger klientene og gatewayen med samme tagg `vX.Y.Z`. Ved ny kjøring beholdes versjonsnummeret. Oppdater gatewayen separat og behold datamappen.

[GitHub Releases](https://github.com/ethanfly/valimart-harness/releases) · [GitHub Pages](https://ethanfly.github.io/valimart-harness/) · [CI](.github/workflows/valimart-production.yml)

## Lisens

Valimart vedlikeholder dette uavhengige prosjektet basert på [OpenCode](https://github.com/anomalyco/opencode). [MIT](LICENSE) · [KRouter](company/upstream/krouter/LICENSE) · [Rust / Rune](packages/desktop/THIRD_PARTY_NOTICES.md)
