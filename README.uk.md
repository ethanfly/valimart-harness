<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/"><img src="docs/intro/flower.svg" width="188" alt="Valimart"></a>
</p>
<h1 align="center">Valimart Harness 5.0</h1>
<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/">Огляд</a> · <a href="https://github.com/ethanfly/valimart-harness/releases">Завантаження</a> · <a href="company/gateway/README.md">Корпоративний шлюз</a> · <a href="https://github.com/ethanfly/valimart-harness/actions/workflows/valimart-production.yml">GitHub Actions</a>
</p>

<p align="center"><a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <strong>Українська</strong></p>

<details>
<summary>🌐 Українська · Languages</summary>

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <a href="README.zht.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.it.md">Italiano</a> · <a href="README.br.md">Português (Brasil)</a> · <a href="README.da.md">Dansk</a> · <a href="README.no.md">Norsk</a> · <a href="README.pl.md">Polski</a> · <a href="README.bs.md">Bosanski</a> · <a href="README.gr.md">Ελληνικά</a> · <a href="README.ru.md">Русский</a> · <strong>Українська</strong> · <a href="README.tr.md">Türkçe</a> · <a href="README.ar.md">العربية</a> · <a href="README.bn.md">বাংলা</a> · <a href="README.th.md">ไทย</a> · <a href="README.vi.md">Tiếng Việt</a>

</details>

Valimart Harness об’єднує завдання ZenTao, обговорення проєкту, спільні навички й моделі компанії. Якщо шлюз уже працює, достатньо завантажити один із клієнтів. Обидва містять середовище виконання.

## Завантаження

| Платформа | Настільний застосунок · Rust / Rune | Термінальний клієнт · TUI | Корпоративний шлюз · Node.js 24 |
| --- | --- | --- | --- |
| Компонент | `Valimart-Harness-*` | `Valimart-TUI-*` | `Valimart-Gateway-*` |
| Windows x64 | EXE / ZIP | ZIP | ZIP · Python 3.13 |
| macOS 13+ · Apple Silicon | ZIP | TAR.GZ | — |
| Linux x64 | AppImage / TAR.ZST | TAR.GZ | TAR.GZ · Python 3.9+ |

Звірте контрольну суму з `SHA256SUMS.txt` того самого випуску. Інсталятор Windows без підпису. Застосунок macOS має локальний підпис без нотаризації Apple. У Linux надайте AppImage дозвіл на виконання або розпакуйте архів і запустіть `./bin/valimart-harness`.

### Настільний застосунок

Підтвердьте знайдений шлюз або введіть адресу, яку надав адміністратор. Увійдіть із робочим обліковим записом і виберіть проєкт та модель. Керування локальними застосунками доступне у Windows з вашого дозволу. Знімки екрана й введений текст можуть передаватися моделі.

У розділі «Налаштування → Моделі» додайте постачальника, завантажте список і позначте моделі, які використовуватимуть один ключ API. Або введіть `/valimart` у терміналі й натисніть `9`, а потім `a`. Укажіть базову адресу, протокол, ідентифікатори моделей і за потреби ключ API. Виберіть модель командою `/models`. Пряме підключення працює без входу в обліковий запис. Після входу зберігаються ваші права доступу до пам’яті. Користуйтеся лише довіреними сервісами, бо вони отримують розмову, результати інструментів і дані з пам’яті.

[Windows · Computer Use](specs/valimart-harness/25-computer-use.md) · [~/.config/valimart-harness/](specs/valimart-harness/20-gateway-manual-origin.md) · `.valimart-harness/`

### Термінальний клієнт · Робочий простір команди

Розпакуйте архів TUI і додайте теку з `valimart` чи `valimart.exe` до `PATH`. Запустіть клієнт у теці проєкту й введіть `/valimart`. В огляді натисніть `g` для налаштування адреси, `l` для входу й `r` для оновлення даних.

~~~sh
valimart --version
valimart
~~~

### Пошук нотаток

Виберіть той самий обліковий запис і область. Шукайте за ключовим словом або повним ідентифікатором `run`. Вбудована служба показує під переліком тем до восьми останніх нотаток. `topics: 0` вказує лише кількість тем. Якщо час очікування минув, повторіть тільки пошук.

## Корпоративний шлюз

Установіть Node.js 24. Пакет Windows містить Python. Для Linux потрібен Python 3.9 або новіший. На довіреному комп’ютері запустіть `start-local.cmd` чи `./start-local.sh`. Хто першим завершить налаштування, стане адміністратором. Створіть резервну копію та налаштуйте HTTPS перед запуском `start-gateway.cmd` чи `./start-gateway.sh`.

[http://127.0.0.1:8790/admin/](http://127.0.0.1:8790/admin/) · [GET /healthz](company/gateway/README.md) · `GET /readyz/memory` · `GET /readyz/models`

~~~sh
node company/gateway/server.mjs --version
~~~

## Розробка й випуск версій

[Bun 1.4.4](https://bun.sh/) · [Node.js 24](https://nodejs.org/) · [Rust 1.99.1](packages/desktop/rust-toolchain.toml)

~~~sh
bun install --frozen-lockfile
bun run check
~~~

| Компонент | Команда |
| --- | --- |
| [CLI / TUI](packages/cli) | `bun run dev` |
| [Настільний застосунок](packages/desktop) | `bun run dev:desktop` |
| [Корпоративний шлюз](company/gateway) | `node company/gateway/server.mjs local` |

Зміни виробничого коду в `main` запускають автоматичне збирання. Клієнти та шлюз мають спільний тег `vX.Y.Z`. Повторний запуск зберігає номер версії. Оновлюйте шлюз окремо зі збереженням каталогу даних.

[GitHub Releases](https://github.com/ethanfly/valimart-harness/releases) · [GitHub Pages](https://ethanfly.github.io/valimart-harness/) · [CI](.github/workflows/valimart-production.yml)

## Ліцензія

Valimart самостійно підтримує цей проєкт на основі [OpenCode](https://github.com/anomalyco/opencode). [MIT](LICENSE) · [KRouter](company/upstream/krouter/LICENSE) · [Rust / Rune](packages/desktop/THIRD_PARTY_NOTICES.md)
