<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/"><img src="docs/intro/flower.svg" width="188" alt="Valimart"></a>
</p>
<h1 align="center">Valimart Harness 5.0</h1>
<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/">Présentation</a> · <a href="https://github.com/ethanfly/valimart-harness/releases">Téléchargements</a> · <a href="company/gateway/README.md">Passerelle d’entreprise</a> · <a href="https://github.com/ethanfly/valimart-harness/actions/workflows/valimart-production.yml">GitHub Actions</a>
</p>

<p align="center"><a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <strong>Français</strong></p>

<details>
<summary>🌐 Français · Languages</summary>

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <a href="README.zht.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <strong>Français</strong> · <a href="README.it.md">Italiano</a> · <a href="README.br.md">Português (Brasil)</a> · <a href="README.da.md">Dansk</a> · <a href="README.no.md">Norsk</a> · <a href="README.pl.md">Polski</a> · <a href="README.bs.md">Bosanski</a> · <a href="README.gr.md">Ελληνικά</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ar.md">العربية</a> · <a href="README.bn.md">বাংলা</a> · <a href="README.th.md">ไทย</a> · <a href="README.vi.md">Tiếng Việt</a>

</details>

Valimart Harness réunit les tâches ZenTao, les conversations du projet, les compétences partagées et les modèles de votre équipe. Si votre entreprise héberge déjà une passerelle, choisissez simplement un client. Chacun inclut son environnement d’exécution.

## Téléchargements

| Plateforme | Application de bureau · Rust / Rune | Client en terminal · TUI | Passerelle d’entreprise · Node.js 24 |
| --- | --- | --- | --- |
| Composant | `Valimart-Harness-*` | `Valimart-TUI-*` | `Valimart-Gateway-*` |
| Windows x64 | EXE / ZIP | ZIP | ZIP · Python 3.13 |
| macOS 13+ · Apple Silicon | ZIP | TAR.GZ | — |
| Linux x64 | AppImage / TAR.ZST | TAR.GZ | TAR.GZ · Python 3.9+ |

Vérifiez le fichier avec `SHA256SUMS.txt` de la même version. Le programme d’installation Windows n’est pas signé. L’application macOS porte une signature ad hoc sans notarisation Apple. Sous Linux, rendez l’AppImage exécutable ou lancez `./bin/valimart-harness` après extraction.

### Application de bureau

Confirmez la passerelle détectée ou saisissez l’adresse fournie par votre administrateur. Connectez-vous avec votre compte professionnel, puis sélectionnez le projet et le modèle. Le contrôle des applications locales nécessite votre autorisation sous Windows. Les captures et les saisies peuvent être envoyées au modèle.

Dans Paramètres → Modèles, ajoutez un fournisseur, chargez la liste et cochez les modèles qui utiliseront la même clé API. Vous pouvez aussi saisir `/valimart` dans le terminal, puis appuyez sur `9` et `a`. Indiquez l’URL de base, le protocole, les identifiants des modèles et, si nécessaire, la clé API. Sélectionnez le modèle avec `/models`. La connexion directe fonctionne sans compte. Une fois connecté, vous conservez vos droits sur la mémoire. Choisissez un service de confiance, car il reçoit les échanges, les résultats des outils et les éléments rappelés de la mémoire.

[Windows · Computer Use](specs/valimart-harness/25-computer-use.md) · [~/.config/valimart-harness/](specs/valimart-harness/20-gateway-manual-origin.md) · `.valimart-harness/`

### Client en terminal · Espace d’équipe

Décompressez le paquet TUI et ajoutez le dossier contenant `valimart` ou `valimart.exe` au `PATH`. Lancez le client depuis le projet, puis saisissez `/valimart`. Dans la vue d’ensemble, `g` définit l’adresse, `l` ouvre la connexion et `r` actualise les données.

~~~sh
valimart --version
valimart
~~~

### Retrouver une note

Avec le même compte et dans le même périmètre, cherchez un mot-clé ou l’identifiant `run` complet. Le service intégré affiche les huit dernières notes actives sous les rubriques. `topics: 0` indique uniquement le nombre de rubriques. En cas de délai dépassé, relancez uniquement la recherche.

## Passerelle d’entreprise

Installez Node.js 24. Le paquet Windows inclut Python. Linux exige Python 3.9 ou plus récent. Lancez `start-local.cmd` ou `./start-local.sh` sur un hôte de confiance. La première personne à terminer la configuration devient administratrice. Sauvegardez les données et configurez HTTPS avant d’exécuter `start-gateway.cmd` ou `./start-gateway.sh`.

[http://127.0.0.1:8790/admin/](http://127.0.0.1:8790/admin/) · [GET /healthz](company/gateway/README.md) · `GET /readyz/memory` · `GET /readyz/models`

~~~sh
node company/gateway/server.mjs --version
~~~

## Développement et publication

[Bun 1.4.4](https://bun.sh/) · [Node.js 24](https://nodejs.org/) · [Rust 1.99.1](packages/desktop/rust-toolchain.toml)

~~~sh
bun install --frozen-lockfile
bun run check
~~~

| Composant | Commande |
| --- | --- |
| [CLI / TUI](packages/cli) | `bun run dev` |
| [Application de bureau](packages/desktop) | `bun run dev:desktop` |
| [Passerelle d’entreprise](company/gateway) | `node company/gateway/server.mjs local` |

Une modification du code de production sur `main` déclenche la compilation. Les clients et la passerelle partagent la même étiquette `vX.Y.Z`. Une relance conserve le numéro. Mettez à jour la passerelle séparément en conservant ses données.

[GitHub Releases](https://github.com/ethanfly/valimart-harness/releases) · [GitHub Pages](https://ethanfly.github.io/valimart-harness/) · [CI](.github/workflows/valimart-production.yml)

## Licence

Valimart développe et maintient ce projet indépendant basé sur [OpenCode](https://github.com/anomalyco/opencode). [MIT](LICENSE) · [KRouter](company/upstream/krouter/LICENSE) · [Rust / Rune](packages/desktop/THIRD_PARTY_NOTICES.md)
