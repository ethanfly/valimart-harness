<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/"><img src="docs/intro/flower.svg" width="188" alt="Valimart"></a>
</p>
<h1 align="center">Valimart Harness 5.0</h1>
<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/">Visão geral</a> · <a href="https://github.com/ethanfly/valimart-harness/releases">Downloads</a> · <a href="company/gateway/README.md">Gateway corporativo</a> · <a href="https://github.com/ethanfly/valimart-harness/actions/workflows/valimart-production.yml">GitHub Actions</a>
</p>

<p align="center"><a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <strong>Português (Brasil)</strong></p>

<details>
<summary>🌐 Português (Brasil) · Languages</summary>

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <a href="README.zht.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.it.md">Italiano</a> · <strong>Português (Brasil)</strong> · <a href="README.da.md">Dansk</a> · <a href="README.no.md">Norsk</a> · <a href="README.pl.md">Polski</a> · <a href="README.bs.md">Bosanski</a> · <a href="README.gr.md">Ελληνικά</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ar.md">العربية</a> · <a href="README.bn.md">বাংলা</a> · <a href="README.th.md">ไทย</a> · <a href="README.vi.md">Tiếng Việt</a>

</details>

O Valimart Harness reúne tarefas do ZenTao, conversas do projeto, habilidades compartilhadas e modelos da empresa. Se a equipe já tem um gateway, basta baixar um dos clientes. Os dois incluem o ambiente de execução.

## Downloads

| Plataforma | Aplicativo para desktop · Rust / Rune | Cliente de terminal · TUI | Gateway corporativo · Node.js 24 |
| --- | --- | --- | --- |
| Componente | `Valimart-Harness-*` | `Valimart-TUI-*` | `Valimart-Gateway-*` |
| Windows x64 | EXE / ZIP | ZIP | ZIP · Python 3.13 |
| macOS 13+ · Apple Silicon | ZIP | TAR.GZ | — |
| Linux x64 | AppImage / TAR.ZST | TAR.GZ | TAR.GZ · Python 3.9+ |

Confira o arquivo com o `SHA256SUMS.txt` da mesma versão. O instalador do Windows não é assinado. O aplicativo para macOS tem assinatura ad hoc, sem notarização da Apple. No Linux, dê permissão de execução ao AppImage ou extraia o pacote e execute `./bin/valimart-harness`.

### Aplicativo para desktop

Confirme o gateway detectado ou informe o endereço fornecido pelo administrador. Entre com sua conta corporativa e escolha o projeto e o modelo. O controle de aplicativos locais exige permissão no Windows. Capturas de tela e dados digitados podem ser enviados ao modelo.

Em Configurações → Modelos, adicione um provedor, carregue a lista e selecione os modelos que usarão a mesma chave de API. Ou digite `/valimart` no terminal e pressione `9` e depois `a`. Informe a URL base, o protocolo, os IDs dos modelos e, se necessário, a chave de API. Escolha o modelo com `/models`. A conexão direta funciona sem login. Ao entrar, as permissões de memória continuam valendo. Use apenas serviços confiáveis, pois eles recebem a conversa, os resultados das ferramentas e as memórias recuperadas.

[Windows · Computer Use](specs/valimart-harness/25-computer-use.md) · [~/.config/valimart-harness/](specs/valimart-harness/20-gateway-manual-origin.md) · `.valimart-harness/`

### Cliente de terminal · Espaço da equipe

Extraia o pacote TUI e adicione a pasta de `valimart` ou `valimart.exe` ao `PATH`. Inicie o cliente na pasta do projeto e digite `/valimart`. Na visão geral, pressione `g` para configurar o endereço, `l` para entrar e `r` para atualizar os dados.

~~~sh
valimart --version
valimart
~~~

### Consultar notas salvas

Use a mesma conta e o mesmo escopo. Pesquise por palavra-chave ou pelo identificador `run` completo. O serviço integrado mostra até oito notas recentes abaixo do índice. `topics: 0` só informa a quantidade de tópicos. Se o tempo se esgotar, repita apenas a consulta.

## Gateway corporativo

Instale o Node.js 24. O pacote Windows inclui Python. No Linux, use Python 3.9 ou posterior. Execute `start-local.cmd` ou `./start-local.sh` em um computador confiável. Quem concluir a configuração inicial terá acesso administrativo. Faça backup dos dados e configure HTTPS antes de executar `start-gateway.cmd` ou `./start-gateway.sh`.

[http://127.0.0.1:8790/admin/](http://127.0.0.1:8790/admin/) · [GET /healthz](company/gateway/README.md) · `GET /readyz/memory` · `GET /readyz/models`

~~~sh
node company/gateway/server.mjs --version
~~~

## Desenvolvimento e versões

[Bun 1.4.4](https://bun.sh/) · [Node.js 24](https://nodejs.org/) · [Rust 1.99.1](packages/desktop/rust-toolchain.toml)

~~~sh
bun install --frozen-lockfile
bun run check
~~~

| Componente | Comando |
| --- | --- |
| [CLI / TUI](packages/cli) | `bun run dev` |
| [Aplicativo para desktop](packages/desktop) | `bun run dev:desktop` |
| [Gateway corporativo](company/gateway) | `node company/gateway/server.mjs local` |

Alterações no código de produção da `main` geram os clientes e o gateway com a mesma tag `vX.Y.Z`. Reexecutar a compilação mantém o número. Atualize o gateway separadamente e preserve a pasta de dados.

[GitHub Releases](https://github.com/ethanfly/valimart-harness/releases) · [GitHub Pages](https://ethanfly.github.io/valimart-harness/) · [CI](.github/workflows/valimart-production.yml)

## Licença

A Valimart mantém este projeto independente baseado no [OpenCode](https://github.com/anomalyco/opencode). [MIT](LICENSE) · [KRouter](company/upstream/krouter/LICENSE) · [Rust / Rune](packages/desktop/THIRD_PARTY_NOTICES.md)
