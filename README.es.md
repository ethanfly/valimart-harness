<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/"><img src="docs/intro/flower.svg" width="188" alt="Valimart"></a>
</p>
<h1 align="center">Valimart Harness 5.0</h1>
<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/">Presentación</a> · <a href="https://github.com/ethanfly/valimart-harness/releases">Descargas</a> · <a href="company/gateway/README.md">Puerta de enlace</a> · <a href="https://github.com/ethanfly/valimart-harness/actions/workflows/valimart-production.yml">GitHub Actions</a>
</p>

<p align="center"><a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <strong>Español</strong></p>

<details>
<summary>🌐 Español · Languages</summary>

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <a href="README.zht.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <strong>Español</strong> · <a href="README.fr.md">Français</a> · <a href="README.it.md">Italiano</a> · <a href="README.br.md">Português (Brasil)</a> · <a href="README.da.md">Dansk</a> · <a href="README.no.md">Norsk</a> · <a href="README.pl.md">Polski</a> · <a href="README.bs.md">Bosanski</a> · <a href="README.gr.md">Ελληνικά</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ar.md">العربية</a> · <a href="README.bn.md">বাংলা</a> · <a href="README.th.md">ไทย</a> · <a href="README.vi.md">Tiếng Việt</a>

</details>

Valimart Harness reúne las tareas de ZenTao, las conversaciones del proyecto, las habilidades compartidas y los modelos de la empresa. Si tu equipo ya tiene una puerta de enlace, basta con descargar uno de los clientes. Ambos incluyen su entorno de ejecución.

## Descargas

| Plataforma | Aplicación de escritorio · Rust / Rune | Cliente de terminal · TUI | Puerta de enlace · Node.js 24 |
| --- | --- | --- | --- |
| Componente | `Valimart-Harness-*` | `Valimart-TUI-*` | `Valimart-Gateway-*` |
| Windows x64 | EXE / ZIP | ZIP | ZIP · Python 3.13 |
| macOS 13+ · Apple Silicon | ZIP | TAR.GZ | — |
| Linux x64 | AppImage / TAR.ZST | TAR.GZ | TAR.GZ · Python 3.9+ |

Comprueba el archivo con `SHA256SUMS.txt` de la misma versión. El instalador de Windows no está firmado. La aplicación de macOS tiene una firma ad hoc sin notarización de Apple. En Linux, da permiso de ejecución al AppImage o extrae el paquete y ejecuta `./bin/valimart-harness`.

### Aplicación de escritorio

Confirma la dirección detectada o escribe la que te facilite el administrador. Inicia sesión con tu cuenta de trabajo y selecciona el proyecto y el modelo. El control de aplicaciones locales requiere permiso en Windows. Las capturas y los datos introducidos pueden enviarse al modelo.

En Ajustes → Modelos, añade un proveedor, carga la lista y marca los modelos que compartirán la misma clave de API. También puedes escribir `/valimart` en la terminal y pulsa `9` y luego `a`. Indica la URL base, el protocolo, los identificadores de modelo y, si hace falta, la clave de API. Selecciona el modelo con `/models`. La conexión directa funciona sin iniciar sesión. Al acceder con tu cuenta se mantienen los permisos de memoria. Usa solo servicios de confianza porque reciben la conversación, los resultados de las herramientas y los recuerdos recuperados.

[Windows · Computer Use](specs/valimart-harness/25-computer-use.md) · [~/.config/valimart-harness/](specs/valimart-harness/20-gateway-manual-origin.md) · `.valimart-harness/`

### Cliente de terminal · Espacio de equipo

Descomprime el paquete TUI y añade la carpeta de `valimart` o `valimart.exe` al `PATH`. Inicia el cliente desde el proyecto y escribe `/valimart`. En el resumen, pulsa `g` para configurar la dirección, `l` para iniciar sesión y `r` para actualizar la vista.

~~~sh
valimart --version
valimart
~~~

### Buscar notas guardadas

Busca por palabra clave o por el identificador `run` completo con la misma cuenta y en el mismo ámbito. El servicio integrado muestra hasta ocho notas recientes debajo del índice. `topics: 0` solo cuenta los temas. Si se agota el tiempo de espera, repite únicamente la búsqueda.

## Puerta de enlace

Instala Node.js 24. Windows incluye Python y Linux requiere Python 3.9 o posterior. Ejecuta `start-local.cmd` o `./start-local.sh` en un equipo de confianza. La primera persona que complete la configuración tendrá permisos de administración. Haz una copia de seguridad y configura HTTPS antes de usar `start-gateway.cmd` o `./start-gateway.sh`.

[http://127.0.0.1:8790/admin/](http://127.0.0.1:8790/admin/) · [GET /healthz](company/gateway/README.md) · `GET /readyz/memory` · `GET /readyz/models`

~~~sh
node company/gateway/server.mjs --version
~~~

## Desarrollo y versiones

[Bun 1.4.4](https://bun.sh/) · [Node.js 24](https://nodejs.org/) · [Rust 1.99.1](packages/desktop/rust-toolchain.toml)

~~~sh
bun install --frozen-lockfile
bun run check
~~~

| Componente | Comando |
| --- | --- |
| [CLI / TUI](packages/cli) | `bun run dev` |
| [Aplicación de escritorio](packages/desktop) | `bun run dev:desktop` |
| [Puerta de enlace](company/gateway) | `node company/gateway/server.mjs local` |

Los cambios de producción en `main` generan paquetes con la misma etiqueta `vX.Y.Z` para los dos clientes y la puerta de enlace. Los reintentos conservan la versión. Actualiza la puerta de enlace por separado y conserva el directorio de datos.

[GitHub Releases](https://github.com/ethanfly/valimart-harness/releases) · [GitHub Pages](https://ethanfly.github.io/valimart-harness/) · [CI](.github/workflows/valimart-production.yml)

## Licencia

Valimart mantiene este proyecto independiente basado en [OpenCode](https://github.com/anomalyco/opencode). [MIT](LICENSE) · [KRouter](company/upstream/krouter/LICENSE) · [Rust / Rune](packages/desktop/THIRD_PARTY_NOTICES.md)
