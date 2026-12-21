# CPA 模型服务

`company/upstream/cliproxyapi` 是原版 v8.1.4 的固定 gitlink。请在管理员网关侧运行其完整二进制，不在员工桌面安装 OAuth 代理。`init.mjs` 只生成私有配置，不改模型翻译、路由或订阅处理。示例：

```powershell
git submodule update --init
# 从仓库根构建；输出可执行文件放在仓库之外。
go -C company/upstream/cliproxyapi build -trimpath -o D:/services/huilima/cpa.exe ./cmd/server
node company/models/init.mjs D:/services/huilima/cpa-private
D:/services/huilima/cpa.exe -config D:/services/huilima/cpa-private/config.yaml -local-model
```

初始配置只绑定 loopback，随机生成独立 `management.key` 和 `service.key`。Windows 的目录权限须由管理员用 ACL 限制到服务身份。员工推理和目录只用 `service.key`（`HUILIMA_CPA_KEY_FILE`）。如需启用网关模型管理，另设置 `HUILIMA_CPA_MANAGEMENT_KEY_FILE` 指向 `management.key`，并通过 `HUILIMA_SETTINGS_ADMIN` 指定员工管理员。管理功能只连接同主机的回环 CPA，密钥不随管理页面下发。保持 `management.allow-remote: false`，不要另行设置 CPA 的 `MANAGEMENT_PASSWORD` 或公开其管理路由。`config.yaml` 初始是合法的 JSON 形式 YAML。`init` **不覆盖**已存在的配置或轮换密钥。

- **授权订阅：** 在独立管理台的「模型管理 → 订阅授权」选择供应商，通过系统浏览器完成授权。设备码流程在浏览器填写显示的码，然后回管理台查询；浏览器回调流程若打开的是另一个主机的本地地址而无法连接，请将地址栏的完整回调粘贴到「提交浏览器回调」，再查询状态。页面支持 CPA 内置 OAuth 及已注册、启用的 OAuth 插件。带专用参数的插件流程仍可用原版 CLI（例如 `cpa.exe -config <同一配置> -codex-login`）与管理 API；以当前二进制 `-h` 和上游 `docs/management-api-v8.md` 为准。线上可用性仍取决于实际供应商授权。
- **导入 Vertex 服务账号。** 管理员从 `/admin/` 进入「模型管理 → 订阅授权」，展开「导入 Vertex 服务账号」，选择 Google Cloud 服务账号 JSON 文件（最多 16 KiB），点击「导入服务账号」。地区可选，例如 `europe-west4` 或 `global`，留空使用 CPA 默认值 `us-central1`。CPA 按项目保存文件，同一项目再次导入会替换凭据。文件被拒绝时，在错误提示下重选即可。如提交后连接中断，请先在 CPA 核对该项目的凭据。
- **已保存的订阅账号：** 管理员可在订阅授权页查看已识别的账号，并暂停、恢复启用或重新授权可独立管理的账号。可绑定的 Codex 账号在「授权管理」提供「绑定 Sign in with ChatGPT」。完成浏览器授权后，提交含发放的客户端 ID 的完整回调地址。列表显示供应商、匿名指纹及开关状态，不回显凭据，也不判断账号在线或额度。插件展开的账号或超出 200 条原始记录的清单请用 CPA 原生管理。遇到冲突或请求失败，应先刷新核对，网关不会自动重放操作。
- **自定义 API：** 管理员登录 `/admin/`，在「模型管理」选择 OpenAI 兼容、Claude、Gemini、Gemini Interactions、Vertex AI 兼容、Codex、xAI 或 Meta。可新增端点、原位编辑地址与模型映射、轮换单个密钥或移除端点。每行一个上游模型，使用 `模型名 | 员工别名` 写法。OpenAI 兼容生图可填写 `模型名 | 员工别名 | image`，或用 `模型名 | | image` 保留上游名称。将选用的员工模型名配置到 `HUILIMA_CPA_IMAGE_MODEL` 后，公司盘工作工具可通过它生图。更换地址会清除原密钥池、该端点的代理配置和自定义请求头。原生协议新增或更换地址时需要目标端点的 API Key。高级模型元数据和多个 API Key可在原版 loopback 管理 API 维护。完整字段以固定版本 `config.example.yaml` 为准。
- **验证：** `HUILIMA_CPA_BIN` 指向上述二进制，`KROUTER_PYTHON` 指向 Python，然后 `node --test company/models/cpa.test.mjs`。测试使用真实 CPA、临时员工网关和本地测试端点，覆盖管理员表单、读写权限与密钥隔离、并发配置保护、地址编辑与凭据隔离、模型目录，以及 Chat Completions、Responses 和 Anthropic Messages 到 OpenAI 的协议转换，以及旧版 Completions、Responses Compact、Messages Count Tokens 和 Gemini 生成、流式响应、计数。另覆盖原生协议配置写入和 Claude 端点到 OpenAI Chat Completions 的实际转换。Codex OAuth 覆盖启动、等待、错误回调和取消，不登录真实订阅。用合成账号验证开关持久化、指定 Codex 账号的重新授权和取消，以及 SIWC 启动和拒绝回调。设备码及桌面启动另由测试供应商覆盖。真实 CPA 还验证了 Responses WebSocket、Realtime 临时凭据签发、Gemini Interactions 续接与视频任务，并验证了自定义生图模型从配置表单到员工端生图、multipart 编辑及公司盘 PNG 返回。固定版 CPA 的各类请求路径和惠利玛员工隔离规则见 [模型服务规格](../../specs/huilima/model-service.md)。

单独验证 Vertex 导入时，设置 `HUILIMA_CPA_BIN` 后运行 `node --test company/gateway/test/model-subscriptions-import.test.mjs company/models/vertex-import.test.mjs`。测试从独立管理台提交临时生成的 RSA 密钥，核对 CPA 的凭据文件和地区，并验证管理员会话、同源校验及上传限制。已安装 Chrome 或 Edge 时，同一命令设置 `HUILIMA_BROWSER_CHANNEL=chrome` 或 `msedge`，即可复验浏览器原生选文件、错误页内重选和成功反馈。
