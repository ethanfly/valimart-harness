<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/"><img src="docs/intro/flower.svg" width="188" alt="Valimart"></a>
</p>
<h1 align="center">Valimart Harness 5.0</h1>
<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/">Επισκόπηση</a> · <a href="https://github.com/ethanfly/valimart-harness/releases">Λήψεις</a> · <a href="company/gateway/README.md">Εταιρική πύλη</a> · <a href="https://github.com/ethanfly/valimart-harness/actions/workflows/valimart-production.yml">GitHub Actions</a>
</p>

<p align="center"><a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <strong>Ελληνικά</strong></p>

<details>
<summary>🌐 Ελληνικά · Languages</summary>

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <a href="README.zht.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.it.md">Italiano</a> · <a href="README.br.md">Português (Brasil)</a> · <a href="README.da.md">Dansk</a> · <a href="README.no.md">Norsk</a> · <a href="README.pl.md">Polski</a> · <a href="README.bs.md">Bosanski</a> · <strong>Ελληνικά</strong> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ar.md">العربية</a> · <a href="README.bn.md">বাংলা</a> · <a href="README.th.md">ไทย</a> · <a href="README.vi.md">Tiếng Việt</a>

</details>

Το Valimart Harness συγκεντρώνει εργασίες ZenTao, συζητήσεις έργων, κοινές δεξιότητες και εταιρικά μοντέλα. Αν η εταιρεία σας διαθέτει ήδη πύλη, αρκεί μία από τις εφαρμογές. Και οι δύο περιλαμβάνουν το περιβάλλον εκτέλεσης.

## Λήψεις

| Πλατφόρμα | Εφαρμογή υπολογιστή · Rust / Rune | Εφαρμογή τερματικού · TUI | Εταιρική πύλη · Node.js 24 |
| --- | --- | --- | --- |
| Στοιχείο | `Valimart-Harness-*` | `Valimart-TUI-*` | `Valimart-Gateway-*` |
| Windows x64 | EXE / ZIP | ZIP | ZIP · Python 3.13 |
| macOS 13+ · Apple Silicon | ZIP | TAR.GZ | — |
| Linux x64 | AppImage / TAR.ZST | TAR.GZ | TAR.GZ · Python 3.9+ |

Ελέγξτε το αρχείο με το `SHA256SUMS.txt` της ίδιας έκδοσης. Το πρόγραμμα εγκατάστασης των Windows δεν έχει υπογραφή. Η εφαρμογή macOS έχει τοπική υπογραφή χωρίς επικύρωση από την Apple. Στο Linux δώστε δικαίωμα εκτέλεσης στο AppImage ή αποσυμπιέστε το αρχείο και εκτελέστε `./bin/valimart-harness`.

### Εφαρμογή υπολογιστή

Επιβεβαιώστε την πύλη που εντοπίστηκε ή εισαγάγετε τη διεύθυνση που σας έδωσε ο διαχειριστής. Συνδεθείτε με τον εταιρικό λογαριασμό και επιλέξτε έργο και μοντέλο. Ο έλεγχος τοπικών εφαρμογών στα Windows απαιτεί άδεια. Στιγμιότυπα και κείμενο μπορεί να σταλούν στο μοντέλο.

Στις Ρυθμίσεις → Μοντέλα, προσθέστε έναν πάροχο, ανακτήστε τη λίστα και επιλέξτε τα μοντέλα που θα χρησιμοποιούν το ίδιο κλειδί API. Εναλλακτικά, πληκτρολογήστε `/valimart` στο τερματικό και πατήστε `9` και μετά `a`. Δώστε τη βασική διεύθυνση URL, το πρωτόκολλο, τα αναγνωριστικά μοντέλων και προαιρετικά το κλειδί API. Επιλέξτε μοντέλο με `/models`. Για απευθείας σύνδεση δεν χρειάζεται λογαριασμός. Μετά τη σύνδεση ισχύουν τα υπάρχοντα δικαιώματα μνήμης. Χρησιμοποιείτε μόνο αξιόπιστες υπηρεσίες, γιατί λαμβάνουν τη συνομιλία, τα αποτελέσματα εργαλείων και τα δεδομένα που ανακτήθηκαν από τη μνήμη.

[Windows · Computer Use](specs/valimart-harness/25-computer-use.md) · [~/.config/valimart-harness/](specs/valimart-harness/20-gateway-manual-origin.md) · `.valimart-harness/`

### Εφαρμογή τερματικού · Χώρος εργασίας ομάδας

Αποσυμπιέστε το TUI και προσθέστε τον φάκελο του `valimart` ή του `valimart.exe` στο `PATH`. Ανοίξτε την εφαρμογή στον φάκελο του έργου και πληκτρολογήστε `/valimart`. Στην επισκόπηση πατήστε `g` για τη διεύθυνση, `l` για σύνδεση και `r` για ανανέωση.

~~~sh
valimart --version
valimart
~~~

### Εύρεση σημειώσεων

Στον ίδιο λογαριασμό και στην ίδια ενότητα αναζητήστε μια λέξη ή ολόκληρο το αναγνωριστικό `run`. Η ενσωματωμένη υπηρεσία εμφανίζει έως οκτώ πρόσφατες σημειώσεις κάτω από τα θέματα. Η ένδειξη `topics: 0` μετρά μόνο θέματα. Αν λήξει ο χρόνος, επαναλάβετε μόνο την αναζήτηση.

## Εταιρική πύλη

Εγκαταστήστε το Node.js 24. Το πακέτο Windows περιέχει Python. Το Linux απαιτεί Python 3.9 ή νεότερη. Εκτελέστε `start-local.cmd` ή `./start-local.sh` σε έμπιστο υπολογιστή. Όποιος ολοκληρώσει πρώτος τη ρύθμιση γίνεται διαχειριστής. Κρατήστε αντίγραφο ασφαλείας και ρυθμίστε το HTTPS πριν εκτελέσετε `start-gateway.cmd` ή `./start-gateway.sh`.

[http://127.0.0.1:8790/admin/](http://127.0.0.1:8790/admin/) · [GET /healthz](company/gateway/README.md) · `GET /readyz/memory` · `GET /readyz/models`

~~~sh
node company/gateway/server.mjs --version
~~~

## Ανάπτυξη και εκδόσεις

[Bun 1.4.4](https://bun.sh/) · [Node.js 24](https://nodejs.org/) · [Rust 1.99.1](packages/desktop/rust-toolchain.toml)

~~~sh
bun install --frozen-lockfile
bun run check
~~~

| Στοιχείο | Εντολή |
| --- | --- |
| [CLI / TUI](packages/cli) | `bun run dev` |
| [Εφαρμογή υπολογιστή](packages/desktop) | `bun run dev:desktop` |
| [Εταιρική πύλη](company/gateway) | `node company/gateway/server.mjs local` |

Οι αλλαγές στον κώδικα παραγωγής του `main` δημιουργούν αυτόματα πακέτα με κοινή ετικέτα `vX.Y.Z`. Η επανάληψη διατηρεί την έκδοση. Ενημερώστε την πύλη χωριστά διατηρώντας τον φάκελο δεδομένων.

[GitHub Releases](https://github.com/ethanfly/valimart-harness/releases) · [GitHub Pages](https://ethanfly.github.io/valimart-harness/) · [CI](.github/workflows/valimart-production.yml)

## Άδεια χρήσης

Η Valimart συντηρεί ανεξάρτητα το έργο που βασίζεται στο [OpenCode](https://github.com/anomalyco/opencode). [MIT](LICENSE) · [KRouter](company/upstream/krouter/LICENSE) · [Rust / Rune](packages/desktop/THIRD_PARTY_NOTICES.md)
