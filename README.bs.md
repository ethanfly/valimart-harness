<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/"><img src="docs/intro/flower.svg" width="188" alt="Valimart"></a>
</p>
<h1 align="center">Valimart Harness 5.0</h1>
<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/">Pregled</a> · <a href="https://github.com/ethanfly/valimart-harness/releases">Preuzimanja</a> · <a href="company/gateway/README.md">Mrežni prolaz firme</a> · <a href="https://github.com/ethanfly/valimart-harness/actions/workflows/valimart-production.yml">GitHub Actions</a>
</p>

<p align="center"><a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <strong>Bosanski</strong></p>

<details>
<summary>🌐 Bosanski · Languages</summary>

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <a href="README.zht.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.it.md">Italiano</a> · <a href="README.br.md">Português (Brasil)</a> · <a href="README.da.md">Dansk</a> · <a href="README.no.md">Norsk</a> · <a href="README.pl.md">Polski</a> · <strong>Bosanski</strong> · <a href="README.gr.md">Ελληνικά</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ar.md">العربية</a> · <a href="README.bn.md">বাংলা</a> · <a href="README.th.md">ไทย</a> · <a href="README.vi.md">Tiếng Việt</a>

</details>

Valimart Harness objedinjuje zadatke iz sistema ZenTao, razgovore o projektu, zajedničke vještine i modele firme. Ako već imate mrežni prolaz, preuzmite samo jedan klijent. Oba uključuju okruženje za pokretanje.

## Preuzimanja

| Platforma | Desktop aplikacija · Rust / Rune | Terminalski klijent · TUI | Mrežni prolaz firme · Node.js 24 |
| --- | --- | --- | --- |
| Komponenta | `Valimart-Harness-*` | `Valimart-TUI-*` | `Valimart-Gateway-*` |
| Windows x64 | EXE / ZIP | ZIP | ZIP · Python 3.13 |
| macOS 13+ · Apple Silicon | ZIP | TAR.GZ | — |
| Linux x64 | AppImage / TAR.ZST | TAR.GZ | TAR.GZ · Python 3.9+ |

Provjerite datoteku pomoću `SHA256SUMS.txt` iz istog izdanja. Instalacijski program za Windows nema potpis. Aplikacija za macOS ima ad hoc potpis bez Appleove ovjere. Na Linuxu omogućite izvršavanje AppImage datoteke ili raspakujte arhivu i pokrenite `./bin/valimart-harness`.

### Desktop aplikacija

Potvrdite pronađeni mrežni prolaz ili unesite adresu koju vam je dao administrator. Prijavite se službenim računom i odaberite projekat i model. Upravljanje lokalnim aplikacijama na Windowsu zahtijeva dozvolu. Snimci ekrana i uneseni tekst mogu se poslati modelu.

U postavkama otvorite Modele, dodajte pružaoca usluge, učitajte listu i označite modele koji će koristiti isti API ključ. U terminalu unesite `/valimart`, pa pritisnite `9` i zatim `a`. Unesite osnovni URL, protokol, identifikatore modela i po potrebi API ključ. Model odaberite naredbom `/models`. Direktna veza radi bez prijave. Nakon prijave važe postojeća prava pristupa memoriji. Koristite samo pouzdane usluge jer primaju razgovor, rezultate alata i podatke iz memorije.

[Windows · Computer Use](specs/valimart-harness/25-computer-use.md) · [~/.config/valimart-harness/](specs/valimart-harness/20-gateway-manual-origin.md) · `.valimart-harness/`

### Terminalski klijent · Radni prostor tima

Raspakujte TUI i dodajte direktorij s datotekom `valimart` ili `valimart.exe` u `PATH`. Pokrenite klijent u direktoriju projekta i upišite `/valimart`. U pregledu pritisnite `g` za adresu, `l` za prijavu i `r` za osvježavanje.

~~~sh
valimart --version
valimart
~~~

### Pretraga bilješki

Koristite isti račun i opseg. Pretražite po ključnoj riječi ili cijeloj oznaci `run`. Ugrađena usluga ispod indeksa prikazuje do osam posljednjih bilješki. `topics: 0` označava samo broj tema. Ako vrijeme istekne, ponovite samo pretragu.

## Mrežni prolaz firme

Instalirajte Node.js 24. Paket za Windows sadrži Python. Linux zahtijeva Python 3.9 ili noviji. Pokrenite `start-local.cmd` ili `./start-local.sh` na pouzdanom računaru. Prva osoba koja završi podešavanje postaje administrator. Napravite sigurnosnu kopiju podataka i podesite HTTPS prije pokretanja `start-gateway.cmd` ili `./start-gateway.sh`.

[http://127.0.0.1:8790/admin/](http://127.0.0.1:8790/admin/) · [GET /healthz](company/gateway/README.md) · `GET /readyz/memory` · `GET /readyz/models`

~~~sh
node company/gateway/server.mjs --version
~~~

## Razvoj i izdanja

[Bun 1.4.4](https://bun.sh/) · [Node.js 24](https://nodejs.org/) · [Rust 1.99.1](packages/desktop/rust-toolchain.toml)

~~~sh
bun install --frozen-lockfile
bun run check
~~~

| Komponenta | Naredba |
| --- | --- |
| [CLI / TUI](packages/cli) | `bun run dev` |
| [Desktop aplikacija](packages/desktop) | `bun run dev:desktop` |
| [Mrežni prolaz firme](company/gateway) | `node company/gateway/server.mjs local` |

Promjene produkcijskog koda na grani `main` automatski pokreću izradu klijenata i prolaza s istom oznakom `vX.Y.Z`. Ponovni pokušaj zadržava broj verzije. Prolaz ažurirajte zasebno i sačuvajte direktorij s podacima.

[GitHub Releases](https://github.com/ethanfly/valimart-harness/releases) · [GitHub Pages](https://ethanfly.github.io/valimart-harness/) · [CI](.github/workflows/valimart-production.yml)

## Licenca

Valimart samostalno održava ovaj projekat zasnovan na softveru [OpenCode](https://github.com/anomalyco/opencode). [MIT](LICENSE) · [KRouter](company/upstream/krouter/LICENSE) · [Rust / Rune](packages/desktop/THIRD_PARTY_NOTICES.md)
