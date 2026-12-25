# Valimart Harness 5.0

<p align="center"><strong>简体中文</strong> · <a href="README.en.md">English</a></p>

<details>
<summary>🌐 切换语言 · Languages</summary>

<strong>简体中文</strong> · <a href="README.en.md">English</a> · <a href="README.zht.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.it.md">Italiano</a> · <a href="README.br.md">Português (Brasil)</a> · <a href="README.da.md">Dansk</a> · <a href="README.no.md">Norsk</a> · <a href="README.pl.md">Polski</a> · <a href="README.bs.md">Bosanski</a> · <a href="README.gr.md">Ελληνικά</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ar.md">العربية</a> · <a href="README.bn.md">বাংলা</a> · <a href="README.th.md">ไทย</a> · <a href="README.vi.md">Tiếng Việt</a>

</details>

[完整简体中文说明](README.md) · [产品介绍](https://ethanfly.github.io/valimart-harness/) · [下载发行包](https://github.com/ethanfly/valimart-harness/releases) · [网关部署指南](company/gateway/README.md)

- 桌面客户端与 TUI 支持 Windows x64、Linux x64 和 macOS 13+ Apple Silicon。安装前请核对同版本的 `SHA256SUMS.txt`。Windows 安装程序未签名，macOS 应用使用本地签名，未经 Apple 公证。
- Windows 桌面安装版自带 TUI 并自动配置用户 `PATH`。重新打开终端，在项目目录执行 `valimart`，用 `valimart --version` 查看版本。独立安装时请将终端程序所在目录加入 `PATH`。输入 `/valimart` 打开公司工作台，按 `g` 配置网关地址、`l` 登录、`r` 刷新状态。
- 个人模型可选择默认、关闭、低、中、高、超高和最高思考强度，实际支持范围取决于模型和协议。
- 在「设置 → 模型 → 添加供应商」填写连接信息，点击「拉取模型」，勾选后保存。同一供应商下的模型共用一个 API 密钥。终端中输入 `/valimart` 后按 `9`、`a` 添加，再用 `/models` 选择。员工登录后保留记忆功能，请只将会话、工具结果和召回的记忆发送给可信服务。
- [电脑操作](specs/valimart-harness/25-computer-use.md) 仅限已授权的 Windows 本地桌面会话。配置目录为 `~/.config/valimart-harness/`。
- Windows 和 Linux 网关都需要 Node.js 24。Windows 包含 Python，Linux 需要 Python 3.9+。本机启动用 `start-local.cmd` 或 `./start-local.sh`。第一次配置请在可信设备上完成。部署前先备份数据并配置 HTTPS，再运行 `start-gateway.cmd` 或 `./start-gateway.sh`。
- [内嵌记忆服务](specs/valimart-harness/27-memory-notes.md) 在索引下列出最近 8 条便笺。`topics: 0` 仅表示没有主题。请在同一账号和范围中按关键词或完整 `run` 编号查询。
- [生产构建](.github/workflows/valimart-production.yml) 在 `main` 产品代码变更后自动运行，客户端、TUI 和网关共用 `vX.Y.Z` 版本标签。已部署的服务需要单独升级。
