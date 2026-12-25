<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/"><img src="docs/intro/flower.svg" width="188" alt="Valimart"></a>
</p>
<h1 align="center">Valimart Harness 5.0</h1>
<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/">Обзор</a> · <a href="https://github.com/ethanfly/valimart-harness/releases">Скачать</a> · <a href="company/gateway/README.md">Корпоративный шлюз</a> · <a href="https://github.com/ethanfly/valimart-harness/actions/workflows/valimart-production.yml">GitHub Actions</a>
</p>

<p align="center"><a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <strong>Русский</strong></p>

<details>
<summary>🌐 Русский · Languages</summary>

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <a href="README.zht.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.it.md">Italiano</a> · <a href="README.br.md">Português (Brasil)</a> · <a href="README.da.md">Dansk</a> · <a href="README.no.md">Norsk</a> · <a href="README.pl.md">Polski</a> · <a href="README.bs.md">Bosanski</a> · <a href="README.gr.md">Ελληνικά</a> · <strong>Русский</strong> · <a href="README.uk.md">Українська</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ar.md">العربية</a> · <a href="README.bn.md">বাংলা</a> · <a href="README.th.md">ไทย</a> · <a href="README.vi.md">Tiếng Việt</a>

</details>

Valimart Harness объединяет задачи ZenTao, обсуждения проекта, общие навыки и модели компании. Если шлюз уже установлен, достаточно скачать один из клиентов. Оба включают среду выполнения.

## Скачать

| Платформа | Настольное приложение · Rust / Rune | Терминальный клиент · TUI | Корпоративный шлюз · Node.js 24 |
| --- | --- | --- | --- |
| Компонент | `Valimart-Harness-*` | `Valimart-TUI-*` | `Valimart-Gateway-*` |
| Windows x64 | EXE / ZIP | ZIP | ZIP · Python 3.13 |
| macOS 13+ · Apple Silicon | ZIP | TAR.GZ | — |
| Linux x64 | AppImage / TAR.ZST | TAR.GZ | TAR.GZ · Python 3.9+ |

Сверьте контрольную сумму с `SHA256SUMS.txt` из того же выпуска. Установщик Windows не подписан. У приложения macOS локальная подпись без нотариального заверения Apple. В Linux разрешите запуск AppImage или распакуйте архив и выполните `./bin/valimart-harness`.

### Настольное приложение

Подтвердите найденный шлюз или введите адрес, который дал администратор. Войдите с рабочей учётной записью и выберите проект и модель. Управление локальными приложениями доступно в Windows с вашего разрешения. Снимки экрана и введённый текст могут передаваться модели.

В разделе «Настройки → Модели» добавьте поставщика, загрузите список и отметьте модели, которые будут использовать один ключ API. Или введите `/valimart` в терминале и нажмите `9`, затем `a`. Укажите базовый URL, протокол, идентификаторы моделей и при необходимости ключ API. Выберите модель командой `/models`. Прямое подключение работает без входа в аккаунт. После входа сохраняются ваши права на доступ к памяти. Используйте только доверенные сервисы, поскольку они получают переписку, результаты работы инструментов и данные из памяти.

[Windows · Computer Use](specs/valimart-harness/25-computer-use.md) · [~/.config/valimart-harness/](specs/valimart-harness/20-gateway-manual-origin.md) · `.valimart-harness/`

### Терминальный клиент · Рабочая область команды

Распакуйте архив TUI и добавьте каталог с `valimart` или `valimart.exe` в `PATH`. Запустите клиент в каталоге проекта и введите `/valimart`. На странице обзора клавиша `g` задаёт адрес, `l` открывает форму входа, а `r` обновляет данные.

~~~sh
valimart --version
valimart
~~~

### Поиск заметок

В той же учётной записи и области найдите заметку по ключевому слову или полному идентификатору `run`. Встроенная служба показывает под списком тем до восьми последних заметок. `topics: 0` указывает только число тем. При превышении времени ожидания повторите только поиск.

## Корпоративный шлюз

Установите Node.js 24. В пакет для Windows входит Python. Для Linux нужен Python 3.9 или новее. На доверенном компьютере запустите `start-local.cmd` или `./start-local.sh`. Первый пользователь, завершивший настройку, становится администратором. Создайте резервную копию данных и настройте HTTPS перед запуском `start-gateway.cmd` или `./start-gateway.sh`.

[http://127.0.0.1:8790/admin/](http://127.0.0.1:8790/admin/) · [GET /healthz](company/gateway/README.md) · `GET /readyz/memory` · `GET /readyz/models`

~~~sh
node company/gateway/server.mjs --version
~~~

## Разработка и выпуск версий

[Bun 1.4.4](https://bun.sh/) · [Node.js 24](https://nodejs.org/) · [Rust 1.99.1](packages/desktop/rust-toolchain.toml)

~~~sh
bun install --frozen-lockfile
bun run check
~~~

| Компонент | Команда |
| --- | --- |
| [CLI / TUI](packages/cli) | `bun run dev` |
| [Настольное приложение](packages/desktop) | `bun run dev:desktop` |
| [Корпоративный шлюз](company/gateway) | `node company/gateway/server.mjs local` |

Изменения рабочего кода в `main` запускают автоматическую сборку. Клиенты и шлюз получают общий тег `vX.Y.Z`. Повторный запуск сохраняет версию. Обновляйте шлюз отдельно, сохраняя каталог данных.

[GitHub Releases](https://github.com/ethanfly/valimart-harness/releases) · [GitHub Pages](https://ethanfly.github.io/valimart-harness/) · [CI](.github/workflows/valimart-production.yml)

## Лицензия

Valimart независимо развивает этот проект на основе [OpenCode](https://github.com/anomalyco/opencode). [MIT](LICENSE) · [KRouter](company/upstream/krouter/LICENSE) · [Rust / Rune](packages/desktop/THIRD_PARTY_NOTICES.md)
