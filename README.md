<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/"><img src="docs/intro/flower.svg" width="188" alt="Valimart 五瓣花"></a>
</p>
<h1 align="center">Valimart Harness 5.0</h1>
<p align="center">团队 AI 开发工作台 · Rust 原生桌面客户端与自部署企业网关</p>
<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/">产品介绍</a>　·　<a href="https://github.com/ethanfly/valimart-harness/releases">下载发行包</a>　·　<a href="company/gateway/README.md">部署网关</a>　·　<a href="https://github.com/ethanfly/valimart-harness/actions/workflows/valimart-production.yml">构建状态</a>
</p>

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
| `Valimart-TUI-<版本>-<平台>` | 对应平台的 CLI/TUI，版本与桌面端和网关一致 |
| `SHA256SUMS.txt` | 同一版本所有发行包的 SHA-256 校验值 |

安装程序尚未签名。下载后用 PowerShell 的 `Get-FileHash -Algorithm SHA256 -LiteralPath <文件路径>` 与发行页校验清单核对。

### 员工首次使用

1. 打开客户端，等待自动发现网关。连接失败时，填入管理员提供的网关地址并核对域名。也可以稍后从「设置 → 公司工作台」修改地址。
2. 用员工账号登录，选择项目和网关分配的模型。模型端点与密钥由网关管理员维护。
3. 在公司工作台查看禅道任务、公司与个人记忆、通知、共享技能和用量。浏览器自动化使用桌面内置的浏览器工具，首次使用可能需要下载引擎。
4. 需要操作本机应用时，从「设置 → 扩展与设备 → 电脑操作 → 管理权限」开启。该开关保存在本机，可随时关闭。只在可信会话中使用，窗口标题、截图和输入内容可能发送给模型并进入会话记录。

[电脑操作](specs/valimart-harness/25-computer-use.md) 支持列窗、选窗、客户区截图、点击、受限双击、双向滚动、标准编辑框输入和导航键。仅限当前正在运行的本地 Windows 会话，远端无法调用。切换会话或停止会撤销旧窗口绑定。操作失败时应重新观察窗口，避免重复点击。

### 管理员部署网关

1. 安装 Node.js 24。Windows 解压网关 ZIP，Linux 解压 tar.gz 并确认 `python3 --version` 不低于 3.9。先在可信主机运行 `start-local.cmd` 或 `./start-local.sh`，访问 [本机管理台](http://127.0.0.1:8790/admin/) 完成首次建号。空数据目录中第一个完成设置的人将成为管理员。
2. 在管理台配置模型端点、员工账号、记忆权限和禅道接入。公司部署使用独立的数据目录、服务身份和可信 HTTPS 反向代理。先阅读 [网关部署说明](company/gateway/README.md)，再通过 `start-gateway.cmd` 或 `./start-gateway.sh` 启动。
3. 用 `GET /healthz` 检查连通性。查看发行版本可运行 `node company/gateway/server.mjs --version`。升级前备份数据目录，保留旧发行包。

## 从源码开发

仓库使用 Bun 1.4.4、Node.js 24 和 Rust 1.99.1。Windows 构建需要 MSVC C++ 工具和 Windows SDK，Linux 需要 GTK/WebKit 相关系统库，macOS 需要 Xcode Command Line Tools。以下命令从仓库根目录开始，网关与客户端在不同终端运行。

~~~sh
bun install --frozen-lockfile
node company/gateway/server.mjs local
~~~

~~~sh
bun run dev:desktop
~~~

| 入口 | 说明 |
| --- | --- |
| [桌面端](packages/desktop) | Rust / Rune 原生界面，Windows、Linux 和 macOS 桌面端不依赖 WebView |
| [CLI/TUI](packages/cli) | 与桌面端共享协议、网关模型目录和版本号的终端客户端 |
| [桌面插件](packages/desktop/plugins/valimart) | 网关登录、公司工作台和扩展入口 |
| [服务端插件](packages/core/src/plugin/valimart) | 公司身份、模型目录、任务、记忆和可选 FastSH 集成 |
| [企业网关](company/gateway) | 员工会话、管理台、协议代理和用量统计 |
| [迁移清单](specs/valimart-harness/00-migration.md) | 能力范围、平台限制和验收入口 |

用户配置目录为 `~/.config/valimart-harness/`，项目配置使用 `.valimart-harness/`。部署时可用 `VALIMART_DEFAULT_GATEWAY_ORIGIN` 指定可修改的默认网关，或用 `VALIMART_GATEWAY_ORIGIN` 固定地址。私有地址、员工凭据和数据目录放在仓库外。详见 [地址选择规则](specs/valimart-harness/20-gateway-manual-origin.md)。

## 构建与发布

- `bun run check` 运行仓库 Lint 和类型检查。进入 `packages/desktop` 后，运行 `pwsh scripts/guardrails.ps1` 检查桌面架构与资源。
- 主分支的生产代码或构建配置变化会触发 [生产构建](.github/workflows/valimart-production.yml)。客户端、CLI 和网关共享版本号。版本以根清单为基线，补丁号加上生产工作流运行序号。重试同一次运行沿用原版本，失败可能产生跳号。
- 版本号只写入构建副本与发行产物。成功后，GitHub Release 的标签指向对应提交。发布不会自动替换现有网关服务或员工安装。详见 [发布规格](specs/valimart-harness/26-production.md)。
- [介绍页源码](docs/intro) 通过独立的 [Pages 工作流](.github/workflows/pages.yml) 发布。仅修改文档与介绍页不会触发生产打包。

## 开源与许可

本项目基于 [OpenCode](https://github.com/anomalyco/opencode) 独立开发，由 Valimart 维护，与上游团队无隶属关系。遵循 [MIT 许可](LICENSE)，另见 [KRouter 许可](company/upstream/krouter/LICENSE) 与 [桌面第三方声明](packages/desktop/THIRD_PARTY_NOTICES.md)。
