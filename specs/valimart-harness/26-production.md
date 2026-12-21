# 生产构建与主页

## 版本与发布

主线推送涉及客户端、网关、锁文件或构建工具时，GitHub Actions 在 Windows x64、Linux x64 与 macOS arm64 构建生产包。Windows、Linux 与 macOS 客户端共享同一版本号，Linux 网关包使用主机 Python 3（网关运行环境要求 Node.js 24 和 Python 3.9+）。支持在 main 手动重建。仓库根 package.json 中的版本是生产系列基线，补丁号加上生产工作流的运行序号。重跑同一工作流沿用原版本，允许失败造成跳号。正式标签 vX.Y.Z 指向触发提交，已发布版本不能被覆盖。仅生成发行产物，不向主分支回写版本提交。

~~~text
main → 版本检查 → 并行构建 Windows / Linux / macOS 客户端与网关包
     → 核验版本、健康检查、SHA-256 → 组装草稿 → 发布同一 GitHub Release
介绍页变更 → 验证静态资源与相对路径 → GitHub Pages
~~~

- 桌面使用 stable 渠道和生产优化，包含本仓库的 CLI、本地电脑操作、内嵌插件和本地化。Windows 网关 ZIP 包含嵌入式 Python，Linux 网关 tar.gz 使用系统 Python 3.9+，两者都包含 KRouter 与许可，要求 Node 24。网关 --version 不需要配置，/healthz 继续返回 ok。CLI/TUI 继续由同一 Rust/TypeScript 协议客户端构建，随各平台客户端提供 Linux x64、macOS arm64 与 Windows x64 目标。
- 不从开发机收集凭据、本地配置或真实数据。公开包不嵌入私有网关地址。未签名产物明确标注，禁止写入企业网关的签名更新渠道。仅发布作业拥有 contents 写权限。Pages 独立部署公开静态文件，README 与页面均指向本仓库的正式发布。
- 验收涵盖版本递增、重试一致性、非法版本和超界拒绝、独立目录启动网关、客户端与 CLI 版本核对、下载清单完整性、桌面及手机布局、Pages 在线内容核对。
