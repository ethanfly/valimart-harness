<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/"><img src="docs/intro/flower.svg" width="188" alt="Valimart"></a>
</p>
<h1 align="center">Valimart Harness 5.0</h1>
<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/">Panoramica</a> · <a href="https://github.com/ethanfly/valimart-harness/releases">Download</a> · <a href="company/gateway/README.md">Gateway aziendale</a> · <a href="https://github.com/ethanfly/valimart-harness/actions/workflows/valimart-production.yml">GitHub Actions</a>
</p>

<p align="center"><a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <strong>Italiano</strong></p>

<details>
<summary>🌐 Italiano · Languages</summary>

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <a href="README.zht.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <strong>Italiano</strong> · <a href="README.br.md">Português (Brasil)</a> · <a href="README.da.md">Dansk</a> · <a href="README.no.md">Norsk</a> · <a href="README.pl.md">Polski</a> · <a href="README.bs.md">Bosanski</a> · <a href="README.gr.md">Ελληνικά</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ar.md">العربية</a> · <a href="README.bn.md">বাংলা</a> · <a href="README.th.md">ไทย</a> · <a href="README.vi.md">Tiếng Việt</a>

</details>

Valimart Harness riunisce attività ZenTao, conversazioni di progetto, competenze condivise e modelli aziendali. Se il team dispone già di un gateway, basta scaricare un client. Entrambi includono il proprio ambiente di esecuzione.

## Download

| Piattaforma | App desktop · Rust / Rune | Client da terminale · TUI | Gateway aziendale · Node.js 24 |
| --- | --- | --- | --- |
| Componente | `Valimart-Harness-*` | `Valimart-TUI-*` | `Valimart-Gateway-*` |
| Windows x64 | EXE / ZIP | ZIP | ZIP · Python 3.13 |
| macOS 13+ · Apple Silicon | ZIP | TAR.GZ | — |
| Linux x64 | AppImage / TAR.ZST | TAR.GZ | TAR.GZ · Python 3.9+ |

Confronta il file con `SHA256SUMS.txt` della stessa versione. Il programma di installazione per Windows è privo di firma. L’app macOS ha una firma ad hoc senza autenticazione Apple. Su Linux rendi eseguibile l’AppImage o estrai il pacchetto e avvia `./bin/valimart-harness`.

### App desktop

Conferma il gateway rilevato o inserisci l’indirizzo fornito dall’amministratore. Accedi con il tuo account aziendale e scegli progetto e modello. Il controllo delle app locali richiede l’autorizzazione su Windows. Le schermate e i dati digitati possono essere inviati al modello.

In Impostazioni → Modelli, aggiungi un fornitore, carica l’elenco e seleziona i modelli che useranno la stessa chiave API. In alternativa, digita `/valimart` nel terminale e premi `9` e poi `a`. Inserisci URL di base, protocollo, ID dei modelli e, se necessaria, la chiave API. Scegli il modello con `/models`. La connessione diretta funziona senza accesso. Dopo l’accesso restano valide le autorizzazioni per la memoria. Usa solo servizi affidabili perché ricevono la conversazione, i risultati degli strumenti e i ricordi recuperati.

[Windows · Computer Use](specs/valimart-harness/25-computer-use.md) · [~/.config/valimart-harness/](specs/valimart-harness/20-gateway-manual-origin.md) · `.valimart-harness/`

### Client da terminale · Area di lavoro

Estrai il pacchetto TUI e aggiungi la cartella di `valimart` o `valimart.exe` al `PATH`. Avvia il client nella cartella del progetto e digita `/valimart`. Nella panoramica premi `g` per impostare l’indirizzo, `l` per accedere e `r` per aggiornare i dati.

~~~sh
valimart --version
valimart
~~~

### Cercare le note salvate

Usa lo stesso account e lo stesso ambito. Cerca una parola chiave o l’intero identificativo `run`. Il servizio integrato mostra fino a otto note recenti sotto l’indice. `topics: 0` conta solo gli argomenti. In caso di timeout ripeti solo la ricerca.

## Gateway aziendale

Installa Node.js 24. Il pacchetto Windows include Python. Linux richiede Python 3.9 o successivo. Esegui `start-local.cmd` o `./start-local.sh` su un host fidato. Chi completa la prima configurazione diventa amministratore. Esegui il backup dei dati e configura HTTPS prima di avviare `start-gateway.cmd` o `./start-gateway.sh`.

[http://127.0.0.1:8790/admin/](http://127.0.0.1:8790/admin/) · [GET /healthz](company/gateway/README.md) · `GET /readyz/memory` · `GET /readyz/models`

~~~sh
node company/gateway/server.mjs --version
~~~

## Sviluppo e versioni

[Bun 1.4.4](https://bun.sh/) · [Node.js 24](https://nodejs.org/) · [Rust 1.99.1](packages/desktop/rust-toolchain.toml)

~~~sh
bun install --frozen-lockfile
bun run check
~~~

| Componente | Comando |
| --- | --- |
| [CLI / TUI](packages/cli) | `bun run dev` |
| [App desktop](packages/desktop) | `bun run dev:desktop` |
| [Gateway aziendale](company/gateway) | `node company/gateway/server.mjs local` |

Le modifiche al codice di produzione su `main` generano i due client e il gateway con lo stesso tag `vX.Y.Z`. Ripetendo la compilazione si conserva la versione. Aggiorna il gateway separatamente mantenendo la cartella dei dati.

[GitHub Releases](https://github.com/ethanfly/valimart-harness/releases) · [GitHub Pages](https://ethanfly.github.io/valimart-harness/) · [CI](.github/workflows/valimart-production.yml)

## Licenza

Valimart sviluppa e mantiene questo progetto indipendente basato su [OpenCode](https://github.com/anomalyco/opencode). [MIT](LICENSE) · [KRouter](company/upstream/krouter/LICENSE) · [Rust / Rune](packages/desktop/THIRD_PARTY_NOTICES.md)
