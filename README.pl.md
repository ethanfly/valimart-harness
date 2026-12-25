<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/"><img src="docs/intro/flower.svg" width="188" alt="Valimart"></a>
</p>
<h1 align="center">Valimart Harness 5.0</h1>
<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/">Przegląd</a> · <a href="https://github.com/ethanfly/valimart-harness/releases">Pobieranie</a> · <a href="company/gateway/README.md">Brama firmowa</a> · <a href="https://github.com/ethanfly/valimart-harness/actions/workflows/valimart-production.yml">GitHub Actions</a>
</p>

<p align="center"><a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <strong>Polski</strong></p>

<details>
<summary>🌐 Polski · Languages</summary>

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <a href="README.zht.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.it.md">Italiano</a> · <a href="README.br.md">Português (Brasil)</a> · <a href="README.da.md">Dansk</a> · <a href="README.no.md">Norsk</a> · <strong>Polski</strong> · <a href="README.bs.md">Bosanski</a> · <a href="README.gr.md">Ελληνικά</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ar.md">العربية</a> · <a href="README.bn.md">বাংলা</a> · <a href="README.th.md">ไทย</a> · <a href="README.vi.md">Tiếng Việt</a>

</details>

Valimart Harness łączy zadania ZenTao, rozmowy w projekcie, współdzielone umiejętności i modele firmowe. Jeśli firma ma już bramę, wystarczy pobrać jednego z klientów. Oba zawierają środowisko uruchomieniowe.

## Pobieranie

| Platforma | Aplikacja komputerowa · Rust / Rune | Klient terminalowy · TUI | Brama firmowa · Node.js 24 |
| --- | --- | --- | --- |
| Komponent | `Valimart-Harness-*` | `Valimart-TUI-*` | `Valimart-Gateway-*` |
| Windows x64 | EXE / ZIP | ZIP | ZIP · Python 3.13 |
| macOS 13+ · Apple Silicon | ZIP | TAR.GZ | — |
| Linux x64 | AppImage / TAR.ZST | TAR.GZ | TAR.GZ · Python 3.9+ |

Porównaj sumę kontrolną z plikiem `SHA256SUMS.txt` z tego samego wydania. Instalator Windows jest niepodpisany. Aplikacja macOS ma podpis ad hoc bez notaryzacji Apple. W systemie Linux nadaj plikowi AppImage prawo wykonania lub rozpakuj archiwum i uruchom `./bin/valimart-harness`.

### Aplikacja komputerowa

Potwierdź wykrytą bramę lub wpisz adres podany przez administratora. Zaloguj się na konto służbowe, wybierz projekt i dostępny model. Sterowanie lokalnymi aplikacjami wymaga zgody w systemie Windows. Zrzuty ekranu i wpisywane dane mogą trafić do modelu.

W menu Ustawienia → Modele dodaj dostawcę, pobierz listę i zaznacz modele, które będą używać tego samego klucza API. Możesz też wpisać `/valimart` w terminalu i naciśnij kolejno `9` oraz `a`. Podaj bazowy URL, protokół, identyfikatory modeli i opcjonalny klucz API. Wybierz model poleceniem `/models`. Połączenie bezpośrednie działa bez logowania. Po zalogowaniu zachowujesz uprawnienia do pamięci. Korzystaj tylko z zaufanych usług, bo otrzymują rozmowę, wyniki narzędzi i dane odczytane z pamięci.

[Windows · Computer Use](specs/valimart-harness/25-computer-use.md) · [~/.config/valimart-harness/](specs/valimart-harness/20-gateway-manual-origin.md) · `.valimart-harness/`

### Klient terminalowy · Obszar zespołu

Rozpakuj archiwum TUI i dodaj katalog z plikiem `valimart` lub `valimart.exe` do `PATH`. Uruchom klienta w katalogu projektu i wpisz `/valimart`. W widoku ogólnym klawisz `g` ustawia adres, `l` otwiera logowanie, a `r` odświeża dane.

~~~sh
valimart --version
valimart
~~~

### Wyszukiwanie notatek

Na tym samym koncie i w tym samym zakresie wyszukaj słowo kluczowe lub pełny identyfikator `run`. Wbudowana usługa wyświetla pod indeksem do ośmiu ostatnich notatek. `topics: 0` dotyczy wyłącznie liczby tematów. Po przekroczeniu czasu ponów tylko wyszukiwanie.

## Brama firmowa

Zainstaluj Node.js 24. Pakiet Windows zawiera Pythona. Linux wymaga wersji 3.9 lub nowszej. Na zaufanym komputerze uruchom `start-local.cmd` albo `./start-local.sh`. Pierwsza osoba, która ukończy konfigurację, zostanie administratorem. Przed uruchomieniem `start-gateway.cmd` lub `./start-gateway.sh` wykonaj kopię zapasową i skonfiguruj HTTPS.

[http://127.0.0.1:8790/admin/](http://127.0.0.1:8790/admin/) · [GET /healthz](company/gateway/README.md) · `GET /readyz/memory` · `GET /readyz/models`

~~~sh
node company/gateway/server.mjs --version
~~~

## Rozwój i wydania

[Bun 1.4.4](https://bun.sh/) · [Node.js 24](https://nodejs.org/) · [Rust 1.99.1](packages/desktop/rust-toolchain.toml)

~~~sh
bun install --frozen-lockfile
bun run check
~~~

| Komponent | Polecenie |
| --- | --- |
| [CLI / TUI](packages/cli) | `bun run dev` |
| [Aplikacja komputerowa](packages/desktop) | `bun run dev:desktop` |
| [Brama firmowa](company/gateway) | `node company/gateway/server.mjs local` |

Zmiany kodu produkcyjnego w gałęzi `main` uruchamiają kompilację. Oba programy klienckie i brama mają wspólny tag `vX.Y.Z`. Ponowienie zachowuje numer wersji. Bramę aktualizuj osobno, zachowując katalog danych.

[GitHub Releases](https://github.com/ethanfly/valimart-harness/releases) · [GitHub Pages](https://ethanfly.github.io/valimart-harness/) · [CI](.github/workflows/valimart-production.yml)

## Licencja

Valimart niezależnie rozwija ten projekt na bazie [OpenCode](https://github.com/anomalyco/opencode). [MIT](LICENSE) · [KRouter](company/upstream/krouter/LICENSE) · [Rust / Rune](packages/desktop/THIRD_PARTY_NOTICES.md)
