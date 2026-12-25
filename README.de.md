<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/"><img src="docs/intro/flower.svg" width="188" alt="Valimart"></a>
</p>
<h1 align="center">Valimart Harness 5.0</h1>
<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/">Überblick</a> · <a href="https://github.com/ethanfly/valimart-harness/releases">Downloads</a> · <a href="company/gateway/README.md">Unternehmensgateway</a> · <a href="https://github.com/ethanfly/valimart-harness/actions/workflows/valimart-production.yml">GitHub Actions</a>
</p>

<p align="center"><a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <strong>Deutsch</strong></p>

<details>
<summary>🌐 Deutsch · Languages</summary>

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <a href="README.zht.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <strong>Deutsch</strong> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.it.md">Italiano</a> · <a href="README.br.md">Português (Brasil)</a> · <a href="README.da.md">Dansk</a> · <a href="README.no.md">Norsk</a> · <a href="README.pl.md">Polski</a> · <a href="README.bs.md">Bosanski</a> · <a href="README.gr.md">Ελληνικά</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ar.md">العربية</a> · <a href="README.bn.md">বাংলা</a> · <a href="README.th.md">ไทย</a> · <a href="README.vi.md">Tiếng Việt</a>

</details>

Valimart Harness verbindet ZenTao-Aufgaben, Projektchats, gemeinsame Skills und die Modelle Ihres Teams. Betreibt Ihr Unternehmen bereits ein Gateway, genügt einer der beiden Clients. Die Laufzeit ist enthalten.

## Downloads

| Plattform | Desktop-App · Rust / Rune | Terminal-Client · TUI | Unternehmensgateway · Node.js 24 |
| --- | --- | --- | --- |
| Komponente | `Valimart-Harness-*` | `Valimart-TUI-*` | `Valimart-Gateway-*` |
| Windows x64 | EXE / ZIP | ZIP | ZIP · Python 3.13 |
| macOS 13+ · Apple Silicon | ZIP | TAR.GZ | — |
| Linux x64 | AppImage / TAR.ZST | TAR.GZ | TAR.GZ · Python 3.9+ |

Prüfen Sie den Download anhand von `SHA256SUMS.txt` derselben Version. Das Windows-Installationsprogramm ist unsigniert. Die macOS-App hat eine Ad-hoc-Signatur ohne Apple-Notarisierung. Unter Linux machen Sie das AppImage ausführbar oder starten nach dem Entpacken `./bin/valimart-harness`.

### Desktop-App

Bestätigen Sie das erkannte Gateway oder geben Sie die Adresse Ihrer IT ein. Melden Sie sich mit Ihrem Firmenkonto an und wählen Sie Projekt und Modell. Die Steuerung lokaler Apps erfordert unter Windows Ihre Freigabe. Bildschirmaufnahmen und Eingaben können an das Modell gesendet werden.

Öffnen Sie Einstellungen → Modelle, fügen Sie einen Anbieter hinzu und rufen Sie die Liste ab. Wählen Sie die Modelle aus, die denselben API-Schlüssel verwenden sollen. Im Terminal geben Sie `/valimart` ein und drücken nacheinander `9` und `a`. Tragen Sie Basis-URL, Protokoll, Modell-IDs und bei Bedarf den API-Schlüssel ein. Wählen Sie das Modell mit `/models`. Die Direktverbindung funktioniert ohne Anmeldung. Nach der Anmeldung gelten die bisherigen Speicherrechte. Verwenden Sie nur vertrauenswürdige Dienste, da diese den Gesprächsverlauf, Werkzeugergebnisse und abgerufene Erinnerungen erhalten.

[Windows · Computer Use](specs/valimart-harness/25-computer-use.md) · [~/.config/valimart-harness/](specs/valimart-harness/20-gateway-manual-origin.md) · `.valimart-harness/`

### Terminal-Client · Teamarbeitsbereich

Entpacken Sie das TUI-Archiv und fügen Sie den Ordner mit `valimart` oder `valimart.exe` zum `PATH` hinzu. Starten Sie das Programm im Projektordner. Mit `/valimart` öffnen Sie den Arbeitsbereich. In der Übersicht legt `g` die Adresse fest, `l` öffnet die Anmeldung und `r` aktualisiert die Ansicht.

~~~sh
valimart --version
valimart
~~~

### Gespeicherte Notizen finden

Suchen Sie mit demselben Konto und im selben Bereich nach einem Stichwort oder der vollständigen `run`-ID. Der integrierte Dienst zeigt bis zu acht aktuelle Notizen unter dem Themenindex. `topics: 0` zählt nur Themen. Wiederholen Sie bei einer Zeitüberschreitung nur die Suche.

## Unternehmensgateway

Installieren Sie Node.js 24. Windows enthält Python, Linux benötigt Python ab 3.9. Starten Sie `start-local.cmd` oder `./start-local.sh` auf einem vertrauenswürdigen Rechner. Wer die Ersteinrichtung abschließt, erhält Adminrechte. Sichern Sie die Daten und richten Sie HTTPS ein, bevor Sie `start-gateway.cmd` oder `./start-gateway.sh` ausführen.

[http://127.0.0.1:8790/admin/](http://127.0.0.1:8790/admin/) · [GET /healthz](company/gateway/README.md) · `GET /readyz/memory` · `GET /readyz/models`

~~~sh
node company/gateway/server.mjs --version
~~~

## Entwicklung und Releases

[Bun 1.4.4](https://bun.sh/) · [Node.js 24](https://nodejs.org/) · [Rust 1.99.1](packages/desktop/rust-toolchain.toml)

~~~sh
bun install --frozen-lockfile
bun run check
~~~

| Komponente | Befehl |
| --- | --- |
| [CLI / TUI](packages/cli) | `bun run dev` |
| [Desktop-App](packages/desktop) | `bun run dev:desktop` |
| [Unternehmensgateway](company/gateway) | `node company/gateway/server.mjs local` |

Änderungen am Produktcode auf `main` starten den Build. Beide Clients und das Gateway teilen sich das Tag `vX.Y.Z`. Ein erneuter Lauf behält die Versionsnummer. Aktualisieren Sie das Gateway separat und behalten Sie das Datenverzeichnis bei.

[GitHub Releases](https://github.com/ethanfly/valimart-harness/releases) · [GitHub Pages](https://ethanfly.github.io/valimart-harness/) · [CI](.github/workflows/valimart-production.yml)

## Lizenz

Valimart entwickelt und pflegt dieses eigenständige Projekt auf Basis von [OpenCode](https://github.com/anomalyco/opencode). [MIT](LICENSE) · [KRouter](company/upstream/krouter/LICENSE) · [Rust / Rune](packages/desktop/THIRD_PARTY_NOTICES.md)
