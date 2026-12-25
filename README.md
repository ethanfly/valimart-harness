<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/"><img src="docs/intro/flower.svg" width="188" alt="Valimart 五瓣花"></a>
</p>
<h1 align="center">Valimart Harness 5.0</h1>
<p align="center">团队 AI 开发工作台 · Rust 原生桌面客户端与自部署企业网关</p>
<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/">产品介绍</a>　·　<a href="https://github.com/ethanfly/valimart-harness/releases">下载发行包</a>　·　<a href="company/gateway/README.md">部署网关</a>　·　<a href="https://github.com/ethanfly/valimart-harness/actions/workflows/valimart-production.yml">构建状态</a>
</p>

<p align="center"><strong>简体中文</strong> · <a href="README.en.md">English</a></p>

<details>
<summary>🌐 切换语言 · Languages</summary>

<strong>简体中文</strong> · <a href="README.en.md">English</a> · <a href="README.zht.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.it.md">Italiano</a> · <a href="README.br.md">Português (Brasil)</a> · <a href="README.da.md">Dansk</a> · <a href="README.no.md">Norsk</a> · <a href="README.pl.md">Polski</a> · <a href="README.bs.md">Bosanski</a> · <a href="README.gr.md">Ελληνικά</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ar.md">العربية</a> · <a href="README.bn.md">বাংলা</a> · <a href="README.th.md">ไทย</a> · <a href="README.vi.md">Tiếng Việt</a>

</details>

Valimart Harness 把项目会话、公司模型、团队记忆和禅道任务放进同一个工作台。在任务详情点「立即开始」，选择本地项目，任务信息会进入会话。你可以继续补充验收条件，让 AI 修改代码、打开浏览器验证页面，或在授权后操作 Windows 应用。

## 获取桌面端、TUI 与网关

在 [GitHub Releases](https://github.com/ethanfly/valimart-harness/releases) 选择同一版本的客户端、TUI 和网关。公司已经部署网关时，员工只需下载对应平台的客户端。

| 文件 | 用途 |
| --- | --- |
| `Valimart-Harness-<版本>-win-x64.exe` | 桌面安装程序，包含本地 CLI 和内置插件 |
| `Valimart-Harness-<版本>-win-x64.zip` | 免安装目录，完整解压后运行 `opencode-desktop.exe` |
| `Valimart-Harness-<版本>-linux-x64.tar.zst` / `.AppImage` | Linux x64 原生桌面客户端 |
| `Valimart-Harness-<版本>-macos-arm64.zip` | macOS Apple Silicon 原生桌面客户端 |
| `Valimart-Gateway-<版本>-win-x64.zip` | Windows 网关，含嵌入式 Python 和 KRouter，需要 Node.js 24 |
| `Valimart-Gateway-<版本>-linux-x64.tar.gz` | Linux x64 网关，使用系统 Python 3.9+ 和 KRouter，需要 Node.js 24 |
| `Valimart-TUI-<版本>-win-x64.zip` | Windows x64 终端客户端，内含 `valimart.exe` |
| `Valimart-TUI-<版本>-linux-x64.tar.gz` / `Valimart-TUI-<版本>-macos-arm64.tar.gz` | Linux x64 或 macOS Apple Silicon 终端客户端，内含 `valimart` |
| `SHA256SUMS.txt` | 同一版本所有发行包的 SHA-256 校验值 |

桌面和终端客户端自带运行时。Windows 安装程序未签名，macOS 使用本地签名，未经 Apple 公证。安装前请核对同一版本的 `SHA256SUMS.txt`。Windows 用 `Get-FileHash -Algorithm SHA256 -LiteralPath <文件路径>`，Linux 用 `sha256sum <文件路径>`，macOS 用 `shasum -a 256 <文件路径>`。

- Linux 桌面端可给 AppImage 添加执行权限（`chmod +x <文件名>.AppImage`）后直接启动。使用 tar.zst 包时，解压到独立目录，保留 `bin` 和 `share` 的相对位置，运行 `./bin/valimart-harness`。
- macOS 13 或更新版本的 Apple Silicon 设备解压后将 `Valimart Harness.app` 放入“应用程序”。请遵守设备的应用签名策略。

### 安装位置与更新

4.0 升级后会自动迁移本机项目的历史会话。手动恢复时，进入「设置 → 公司工作台 → 概览 → 导入 4.0 会话」，选择来源并预览。可以使用默认目录，也可选择备份里的 `.zcode` 或其上级目录。正文分开放置时，另选包含 `db/db.sqlite` 的 `cli` 目录。确认后在原项目及归档中查看。旧文件保持不变，重复导入会跳过已经处理的会话。

Windows 首次安装优先使用 `D:\Valimart Harness`，其次尝试其他可写的非系统固定盘。点“更改位置…”选择父目录，确认向导中显示的完整路径后再安装。静默部署使用 `--silent --dir "E:\应用\Valimart Harness"`，目标须为独立目录。已安装 5.x 的自动更新保留原位置，换目录安装不会删除先前的程序文件。

从 5.0.7 起，连接启用了更新分发的 HTTPS 公司网关后，桌面版可在“设置 → 通用 → 更新”检查新版，选择重启安装或开启“退出时安装”。5.0.1 至 5.0.5 需先手动安装一次。macOS 仍受 Gatekeeper 与公证要求限制，必要时请手动安装。4.x 的 Windows 更新通道由管理员单独发布，升级保留旧程序和数据，需在新版重新登录。参见[更新管理与回退说明](specs/valimart-harness/30-managed-updates.md)。

### 在终端使用 valimart

1. **Windows 桌面安装版**随附 TUI。安装或升级会把安装目录下的 `bin` 加入当前用户 `PATH`，终端版跟随桌面更新。独立安装时，解压对应平台的 TUI 包，把 `valimart.exe` 或 `valimart` 所在目录加入 `PATH`。Linux 和 macOS 也可用 `mkdir -p ~/.local/bin` 和 `install -m 755 ./valimart ~/.local/bin/valimart` 安装。
2. 重新打开终端，运行 `valimart --version` 检查版本。在项目目录执行 `valimart` 即可启动。也可以执行 `valimart <项目路径>`。
3. 输入 `/valimart` 打开公司工作台。在概览按 `l` 登录，按 `r` 刷新。网关连接失败时可按 `g` 填写其他地址。可以查看公司模型、记忆、任务、通知、共享内容与用量。Windows 原生电脑操作需要桌面客户端。
4. 独立安装的终端版可输入 `/update` 检查并确认安装，退出后重新运行 `valimart`。Windows 已安装多个版本时，可用 `where.exe valimart` 查看实际命令顺序。安装程序会保留已有命令的优先级。

### 员工首次使用

1. 正式客户端内置公司网关地址和对应的 CA 公共证书，首次启动自动连接并显示员工登录。仅在连接失败时显示手动地址输入框。
2. 用员工账号登录，选择项目和网关分配的模型。管理员维护公司端点与密钥，个人服务可在本机另行配置。
3. 在公司工作台查看禅道任务、公司与个人记忆、通知、共享技能和用量。浏览器自动化使用桌面内置的浏览器工具，首次使用可能需要下载引擎。
4. 需要操作本机应用时，从「设置 → 扩展与设备 → 电脑操作 → 管理权限」开启。该开关保存在本机，可随时关闭。只在可信会话中使用，窗口标题、截图和输入内容可能发送给模型并进入会话记录。

[电脑操作](specs/valimart-harness/25-computer-use.md) 支持列窗、选窗、客户区截图、点击、受限双击、双向滚动、标准编辑框输入和导航键。仅限当前正在运行的本地 Windows 会话，远端无法调用。切换会话或停止会撤销旧窗口绑定。操作失败时应重新观察窗口，避免重复点击。

自 5.0.8 起，首次启动会在后台导入本机 4.x 桌面索引中的可用项目会话。用原项目路径打开会话，归档会话仍在归档列表。旧程序、原数据库与附件保留。远程会话、已删除任务、在途操作及登录凭据不迁移。详见[会话迁移与工作记忆](specs/valimart-harness/31-legacy-sessions-and-recall.md)。

### 使用个人模型端点

- 桌面端打开「设置 → 模型 → 添加供应商」，填写名称、协议、API 基础地址和可选密钥。点击「拉取模型」，搜索并勾选要使用的模型，最后保存。同一供应商下的模型共用一个密钥。服务没有列表接口时，可手动添加模型 ID，多个 ID 用逗号分隔。
- 在供应商右侧的「⋯」中选择模型、编辑连接或删除供应商。原来的端点会直接显示在此处。每行右侧的开关只控制会话中的可见性。
- 终端输入 `/valimart` 后按 `9`，再按 `a` 添加，按 `e` 编辑或删除。桌面与终端共用已保存的配置。
- 支持 OpenAI Chat Completions、Responses 和 Anthropic Messages。只填主机地址时默认使用 `/v1`，也可粘贴完整请求地址。本地服务允许留空密钥。
- 保存后在会话底部切换模型，终端使用 `/models`。个人端点可在未登录时使用，公司网关仍是默认来源。个人直连用量不计入网关账本。
- 个人模型可在会话中选择思考强度。默认跟随供应商，也可选择关闭、低、中、高、超高或最高。已保存的模型无需重新添加。可用范围取决于模型和协议，供应商不支持所选档位时可切回默认。
- 个人密钥保存在本机客户端数据库中，编辑时不会回显。换址时请重新输入或清除原密钥。优先使用 HTTPS 并保护本地数据目录。
- 登录公司网关后，两类模型共用员工账号已有的记忆权限。模型服务会收到会话内容、工具结果和已召回的记忆，请只添加可信服务。

### 验证记忆写入

开启自动记录、提炼和召回后，先在一个会话说出具体偏好，例如“花园项目的标题用珊瑚色”。等个人记忆中出现自动提炼候选后，新建会话问“花园项目的标题是什么颜色？”。可请助手通过 `valimart_memory_status` 核对本人开关和处理状态。自动提炼候选与便笺不计入主题数。输入 `#不记` 可排除当前会话。

在同一员工账号、同一范围写入便笺并保留返回的 `run` 编号。内嵌记忆服务把最近 8 条有效便笺列在主题索引下方，可按中文关键词或完整编号查询。`topics: 0` 仅表示还没有主题。旧版网关需要先升级，更新客户端不会替换服务端。检索超时请稍后重试查询，避免重复写入。

### 管理员部署网关

1. 安装 Node.js 24。Windows 解压网关 ZIP，Linux 解压 tar.gz 并确认 `python3 --version` 不低于 3.9。先在可信主机运行 `start-local.cmd` 或 `./start-local.sh`，访问 [本机管理台](http://127.0.0.1:8790/admin/) 完成首次建号。空数据目录中第一个完成设置的人将成为管理员。
2. 在管理台配置模型端点、员工账号、记忆权限和禅道接入。公司部署使用独立的数据目录、服务身份和可信 HTTPS 反向代理。先阅读 [网关部署说明](company/gateway/README.md)，再通过 `start-gateway.cmd` 或 `./start-gateway.sh` 启动。
3. 用 `GET /healthz` 检查连通性。查看发行版本可运行 `node company/gateway/server.mjs --version`。升级前备份数据目录，保留旧发行包。

## 从源码开发

仓库使用 Bun 1.4.4、Node.js 24 和 Rust 1.99.1。Windows 构建需要 MSVC C++ 工具和 Windows SDK，Linux 需要 Clang、CMake、Fontconfig、Wayland、X11 和 D-Bus 等开发库，macOS 需要 Xcode Command Line Tools。以下命令从仓库根目录开始，网关与客户端在不同终端运行。

~~~sh
bun install --frozen-lockfile
node company/gateway/server.mjs local
~~~

~~~sh
bun run dev:desktop
~~~

源码启动终端客户端用 `bun run dev`。单独查看命令或版本用 `bun run dev --help` 和 `bun run dev --version`。

| 入口 | 说明 |
| --- | --- |
| [桌面端](packages/desktop) | Rust / Rune 原生界面，Windows、Linux 和 macOS 桌面端不依赖 WebView |
| [CLI/TUI](packages/cli) | 与桌面端共享协议、网关模型目录和版本号的终端客户端 |
| [桌面插件](packages/desktop/plugins/valimart) | 网关登录、公司工作台和扩展入口 |
| [服务端插件](packages/core/src/plugin/valimart) | 公司身份、模型目录、任务、记忆和可选 FastSH 集成 |
| [企业网关](company/gateway) | 员工会话、管理台、协议代理和用量统计 |
| [迁移清单](specs/valimart-harness/00-migration.md) | 能力范围、平台限制和验收入口 |

用户配置目录为 `~/.config/valimart-harness/`，项目配置使用 `.valimart-harness/`。正式构建通过 GitHub Actions 的 `VALIMART_DEFAULT_GATEWAY_ORIGIN` 和 `VALIMART_GATEWAY_CA_PEM` 同时注入 HTTPS 源与 CA 公共证书。信任范围仅限该源，不安装系统证书。管理员可用 `VALIMART_GATEWAY_ORIGIN` 固定地址。私有地址、员工凭据和数据目录放在仓库外。详见 [地址选择规则](specs/valimart-harness/20-gateway-manual-origin.md)。

## 构建与发布

- `bun run check` 运行仓库 Lint 和类型检查。进入 `packages/desktop` 后，运行 `pwsh scripts/guardrails.ps1` 检查桌面架构与资源。
- 主分支的生产代码或构建配置变化会触发 [生产构建](.github/workflows/valimart-production.yml)。客户端、CLI 和网关共享版本号。版本以根清单为基线，补丁号加上生产工作流运行序号。重试同一次运行沿用原版本，失败可能产生跳号。
- 版本号只写入构建副本与发行产物。成功后，GitHub Release 的标签指向对应提交。发布不会自动替换现有网关服务或员工安装。详见 [发布规格](specs/valimart-harness/26-production.md)。
- [介绍页源码](docs/intro) 通过独立的 [Pages 工作流](.github/workflows/pages.yml) 发布。仅修改文档与介绍页不会触发生产打包。

## OpenCode 正式版同步

[自动同步工作流](https://github.com/ethanfly/valimart-harness/actions/workflows/valimart-upstream.yml) 每两小时检查一次 OpenCode 正式版，跳过开发分支、预览版和独立组件。当前已集成的标签和源码提交见[基线记录](.github/opencode-sync/upstream.json)。Valimart 独立维护产品版本号。

新版本通过三方合并和验证后自动进入 main，并触发生产构建。遇到代码冲突或校验失败，工作流保留原有主线并在 Actions 显示原因。维护者可以手动运行该工作流，或在已登录 GitHub CLI 的仓库根目录执行 `node .github/opencode-sync/sync.mjs check` 只读检查。详见[同步规则](specs/valimart-harness/32-opencode-sync.md)。

## 开源与许可

本项目基于 [OpenCode](https://github.com/anomalyco/opencode) 独立开发，由 Valimart 维护，与上游团队无隶属关系。遵循 [MIT 许可](LICENSE)，另见 [KRouter 许可](company/upstream/krouter/LICENSE) 与 [桌面第三方声明](packages/desktop/THIRD_PARTY_NOTICES.md)。
