# Valimart Harness 员工网关

## 本机启动与首次配置

从已安装依赖的仓库根目录运行 `node company/gateway/server.mjs local`（Node 24）。浏览器打开 [本机管理页](http://127.0.0.1:8790/admin/)，首次配置由管理员完成。员工登录地址为 `/desk/`。运行 `node company/gateway/server.mjs --version` 可查看版本。

1. 首次配置**不需要初始码**。空数据目录中，第一个完成有效表单的用户会成为网关管理员；本机模式账号为 `admin`，设置并确认至少 12 个字符的密码即可。首次建号应在受信任的网络中完成，不要将尚未配置的管理入口暴露给不受信任的访问者。
2. 核对服务接入，按需登记模型端点和兼容协议。可以选择稍后配置；向导会保存已提交的步骤。
3. 确认后进入管理概览。在「员工」中创建同事的账号，在各服务的独立菜单中维护配置。管理台与员工客户端分别登录；员工会话不能代替管理员会话。重新运行相同命令会沿用已有账号、会话和设置。

本机数据目录：Windows 为 `%LOCALAPPDATA%\Valimart Harness\gateway`，macOS 为 `~/Library/Application Support/Valimart Harness/gateway`，Linux 为 `$XDG_DATA_HOME/valimart-harness/gateway`（默认 `~/.local/share/valimart-harness/gateway`）。

## 公司部署

网关需要 Node 24（含 `node:sqlite`）。默认由网关管理内嵌 Python + KRouter，**不需要单独部署 KRouter**；内嵌进程在首次访问记忆时按需启动。Windows 网关发行包包含嵌入式 Python，源码运行环境需提供可用 Python，可用 `HUILIMA_KROUTER_PYTHON` 显式指定解释器。

网关进程只监听 `127.0.0.1`。局域网由前置代理发布，并保留配置中的 Host。HTTPS 客户端使用受信任证书并校验 TLS。生产用单独服务身份运行，限制数据目录、备份和日志的操作系统 ACL。数据库、凭据和员工资料放仓库外。

1. 设置 `HUILIMA_GATEWAY_HOME`（服务私有目录）及 `HUILIMA_TENANT_ID`（一个部署一个企业）。设置 `HUILIMA_SETTINGS_ADMIN` 为网关管理员账号，在空目录启动后从 `/admin/` 设置密码并完成首次向导，无需初始码。已有管理员使用自己的账号密码登录。
2. 设置 `HUILIMA_PUBLIC_ORIGIN` 为代理公布的 HTTP 或 HTTPS 源。若还需提供 HTTP，设置 `HUILIMA_HTTP_ORIGIN`，可与 HTTPS 使用同一主机和端口。共用端口时，前置分流器按实际连接协议转给两个回环代理。每个回环代理都须验证 Host、覆盖 `X-Forwarded-Proto` 为自己处理的协议，再转发到网关回环监听器。用 `node company/gateway/lan-protocol-proxy.mjs <对外IPv4> <共享端口> <TLS回环IPv4> <HTTP回环IPv4> <允许明文的IPv4或CIDR> ...` 启动分流器。两个回环代理可使用相同端口号和不同回环地址。未配置对外源时只提供回环入口。可选 `HUILIMA_PORT` 默认 8790。运行 `node company/gateway/server.mjs`。`GET /healthz` 表示网关进程可响应。
3. 通过管理台创建员工。自动化运维也可通过受保护标准输入调用 `node company/gateway/server.mjs provision`，JSON 字段为 `employeeId, roleId, displayName, password, writableScopes`，如 `writableScopes=["personal"]`。口令至少 12 个字符，不通过参数、URL 或日志传递。重复 provision 会撤销此人的所有会话。没有公开注册接口。停用账号在当前版本可由管理员重置为随机不可用密码并清空写权限；独立停用/审计后台尚未实现。
4. 内嵌模式自动同步员工的公司、岗位和个人 bank 及私有令牌，不需要手工建立 KRouter users 文件。桌面受管环境可将 `HUILIMA_GATEWAY_ORIGIN` 固定为对外 origin；无固定地址时桌面先检查本机，再使用已配置的签名发现。员工登录后即可使用公司模型和已获授权的工具。

状态：会话保存在 SQLite，8 小时到期，支持注销和密码重置撤销；凭据只在网关使用。断线写入不会自动重试。当前属于单节点实现，没有声明数据库多活或跨节点限流。

### 可选：外部 KRouter

已有独立记忆服务时，可设置 `HUILIMA_KROUTER_ORIGIN`；显式外部地址优先，不再启动内嵌 KRouter。此模式才需要自行维护上游服务和员工令牌：

- provision 输出的 `company/role/personal` 为确定性的 KRouter bank 名。依照 `company/upstream/krouter/docs/TEAM.md` 配置 `--bank`、`--users` 和 `--allow-write`。
- 每位员工一个 KRouter token；users 记录存 token 的 SHA-256、员工标识和该人的三个 bank。明文只给网关：`$HUILIMA_GATEWAY_HOME/tokens/<personal-bank>.token`。不要配置全员通配令牌。在多租户环境一套目录一家公司。岗位变更时先收回旧 KRouter 授权，再更新目录/重开会话。
- 外部 KRouter 需启用 `KROUTER_TOPICS=1`，供客户端读取主题概览。主题索引不是所有原始便笺全文。

## 管理台菜单

首次向导完成后，服务分别管理，不再聚合在一个「服务设置」页：

| 菜单       | 路径                        | 内容                                                       |
| ---------- | --------------------------- | ---------------------------------------------------------- |
| 模型服务   | `/admin/settings/endpoints` | 任意兼容模型端点、Key、模型列表、默认模型及逐模型参数      |
| 工作记忆   | `/admin/settings/memory`    | 自动召回、记录、提炼、整理，KRouter 4.0.0 语义召回、段落重排与网关判定 |
| 禅道任务   | `/admin/settings/tasks`     | 禅道 REST 或数据库接入、Web 路由与任务渠道开关             |
| 共享技能   | `/admin/settings/skills`    | Skill 列表、Markdown 上传、添加、编辑、重命名及删除        |
| 使用量     | `/admin/usage`              | 模型请求数、成功／失败／取消数及上游确认的 token，可按员工筛选 |
| MCP 服务器 | `/admin/settings/mcp`       | MCP 列表、结构化表单及 Raw JSON 管理                       |

管理员可从概览查看累计请求，在员工目录点击近 30 天的使用量进入个人明细。统计从启用后首个经网关转发的 HTTP 模型推理请求开始。可按最近 7 天、30 天或全部历史查看，按 UTC 日期汇总。缺少 token 回执的请求会单独列出。

概览与员工管理保留。旧 `/admin/settings` 地址会跳转到模型服务。工作记忆页不另存一份部署配置；内嵌/外部模式由启动环境决定，记忆内容在客户端设置中查看。配置写入仍要求管理员登录及精确 Origin 校验。

客户端可在工作记忆设置手动查询和保存便笺，也可在聊天中通过 KRouter 插件确认后主动保存到个人记忆。自动记忆按轮记录可见对话并在后台提炼。调用链与权限边界见[公司记忆接入边界](../../docs/huilima/company-memory-boundary.md)。

## 禅道渠道

### 数据库接入

1. 在「禅道任务 → MySQL / MariaDB 数据库」填写主机、端口、库名、实际表前缀及网关专用数据库账号。默认端口为 `3306`，默认表前缀为 `zt_`。新连接默认关闭 TLS，可直接填数据库 IP 或主机名。需要加密时勾选「使用 TLS 加密数据库连接」，填写与证书匹配的 DNS 主机名，私有 CA 可在同一表单填写。修改 TLS 设置时需重新填写数据库密码。
2. 点击「验证并保存数据库接入」。再打开「编辑员工映射」，在每位员工右侧选择禅道账号，保存后将任务渠道设为「禅道」。可在「连接选项」填写禅道 Web 根地址和 `GET` 或 `PATH_INFO` 路由，用于打开原页。员工在客户端「禅道任务」查看本人任务。
3. 默认只读。基础编辑只更新本人任务的 `name`、`pri`、`lastEditedBy` 和 `lastEditedDate`。数据库模式暂停 REST 指派提醒。重新保存 REST 设置可切回 REST 接入。
4. 需要交接测试时，在任务设置里单独启用「允许完成本人独立任务并指派项目测试人员」。仅对本人直接负责、无团队、无父子任务、无关联缺陷、无自定义子状态的普通任务开放。网关校验禅道账号、任务版本、项目成员和测试岗位，再将状态与负责人一起更新。使用新版执行表的禅道请选 REST。

将示意表名中的 `zt_` 替换成配置的前缀，按实际表结构授予权限。

| 表            | `SELECT` 列                                                                                                                                                                                                                                                |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `zt_task`     | `id`, `parent`, `name`, `status`, `type`, `pri`, `assignedTo`, `deadline`, `estStarted`, `realStarted`, `estimate`, `consumed`, `left`, `desc`, `deleted`, `subStatus`, `lastEditedDate`, `lastEditedBy`，以及存在的 `mode`, `isParent`, `isTpl`, `vision` |
| `zt_user`     | `id`, `account`, `deleted`, `locked`, `realname`                                                                                                                                                                                                           |
| `zt_team`     | 启用编辑时需要 `id`, `root`, `type`                                                                                                                                                                                                                        |
| `zt_taskteam` | 对包含此表的版本，启用编辑时需要 `id`, `task`                                                                                                                                                                                                              |

启用编辑时，`UPDATE` 只需授权任务表的上述四列。连接由网关发起，远程部署只需允许网关主机访问数据库端口。

启用完成权限还需要读取任务的项目、创建人、关联需求及缺陷、完成和指派信息，读取项目成员账号及需求所属产品。任务表须允许更新 `status`、`assignedTo`、`assignedDate`、`realStarted`、`finishedBy`、`finishedDate`、`consumed`、`left`、`lastEditedBy`、`lastEditedDate`。工时表 `taskestimate`、操作表 `action` 和变更表 `history` 需要读取与新增权限。四张写入表使用同一引擎。InnoDB 使用事务。MyISAM 无法跨表回滚，收到记录未确认的提示请管理员核查，勿重复完成。

### 完成任务

桌面、终端及代理都通过网关读取任务并提交 `POST /desk/tasks/:id/finish`。候选人限网关岗位为「测试」且已映射当前项目或执行的人员，排除提交者本人。优先选合格的任务创建人，否则按账号排序和任务编号取余。可从名单改选，提交时重新校验。没有合格人选时不会写入。REST 团队任务保留中间工序的流转规则，最后一道工序才交接测试。

### REST API 接入

- 禅道接入的是第三方已部署服务，网关不内置禅道服务器。管理员可在「禅道任务」页保存 REST v1 根地址与 Web 路由类型，保存后立即生效，留空地址并保存可断开接入。也可通过 `HUILIMA_ZENTAO_BASE` 指定固定 REST v1 根地址，例如 `https://zentao.example.invalid/api.php/v1`。为每个员工在 `HUILIMA_GATEWAY_HOME/zentao/<personal-bank>.json` 提供 `{ "account": "实际禅道账号", "token": "该员工的令牌" }`。定期轮换已过期的令牌。员工在禅道侧需要「我的工作」、任务查看及相应工作流权限。
- 管理员在「禅道任务」页选择任务渠道「禅道」或「关闭」，配置保存在员工网关数据库。任务入口为「我的任务」。独立详情页包含描述、团队工时、最近动态及已开放的单人任务操作。编辑支持名称、标准任务类型、优先级、计划日期和预计工时。取消操作使用同一禅道实例的 v2 入口。员工在「我的任务」可打开禅道原生列表，在详情可打开对应的禅道原页。桌面以独立窗口加载禅道，员工使用自己的禅道 Web 账号登录。退出公司盘会关闭这些窗口并清理禅道登录会话。
- 代理使用 `valimart_zentao_tasks`、`valimart_zentao_task` 和 `valimart_zentao_task_action`。读取最新表单并提供实际工时，提交一次 `finish` 后核对网关返回的完成状态和测试人员。遇到权限、配置或回执问题直接说明，禁止转用浏览器或自动重试。测试员工应在网关绑定当前 REST 实例的本人禅道账号。
- 按禅道 Web 的路由方式配置网关。`PATH_INFO` 为默认值；界面可切换为 `GET`。若用环境变量接入，设置 `HUILIMA_ZENTAO_WEB_REQUEST_TYPE=GET` 后需重启网关，且禅道地址与路由在管理页只读，不能通过界面覆盖环境变量。例如 REST 地址以 `/zentao/api.php/v1` 结尾时，任务 42 的原页是 `/zentao/index.php?m=task&f=view&taskID=42`。员工桌面需要能通过受信任的 HTTPS 地址访问该禅道站点。
- 如需指派提醒，将 `HUILIMA_ZENTAO_DATABASE_FILE` 指向服务私有 JSON 文件。字段为 `source, port, database, user, password`，可另设 `phpBinary` 和 `mode`。默认 `snapshot`，`events` 需要 DBA 预先安装禅道事务触发器。`source` 是管理员自定的数据库代次标识，恢复数据库备份时应换新标识。连接使用 MySQL 本地回环 TCP，远端数据库可通过认证加密隧道接入。快照只读取 `zt_task` 的 `id,assignedTo,deleted`，事件模式只读取两张事件表的授权列。两种模式均需要 PHP CLI 的 `pdo_mysql` 扩展。部署说明见 [数据库读取器](zentao-feed/README.md)。
- 桌面启动后使用有效员工会话接收指派，关闭公司盘窗口后继续接收。员工首次请求通知时建立静默基线。网关在员工离线时继续采样，登记按到期时间处理，每次最多启动两次后台采样。仍归员工且有权限查看的指派在客户端重连后投递，等待确认期间保存在网关。事务事件模式保留在两次采样之间发生的已提交指派。已经转出或不可见的任务只弹通用提醒。快照模式仍以每次采样时的当前指派为准。

## 公司模型

管理员登录「模型服务」页，登记任意兼容模型 API 端点，无需绑定 CPA。支持 Chat Completions、Responses、Messages 和 Images 协议；至少选择一种端点实际支持的协议。

保存端点后点击「拉取模型」，先打开应用内选择框，从该端点 `/v1/models` 展示可发现模型。可搜索、逐项勾选或选中当前搜索结果；未加入项默认不勾选，已加入项标明且不可重复添加。只有确认才将本次勾选项加入列表，取消、关闭或发现失败均不修改已保存列表；配置已变更时拒绝旧结果并提示刷新。也可直接手动添加模型 ID。

模型列表和逐模型参数合并为一张表格，按行展示模型 ID、上下文、最大输出、思考配置及保存/移除操作。新建正式管理端点从明确空列表开始，不自动发布上游全部模型；旧部署的 `null` 自动发现模式会明确提示，确认选择后才切为手动列表，`[]` 始终表示不发布模型。

- **API Key**：在端点表单录入，仅保存在网关，不下发员工，也不在页面 HTML 回显。编辑时留空保留现有 Key；输入新值可替换；勾选「清除已保存的 API Key」才会显式清除。
- **逐模型参数**：在同一模型表格中按行设置 `contextWindow`（上下文窗口）、`maxOutputTokens`（最大输出）、支持的思考等级及默认等级，并保存该行。容量填写正整数；留空或填 `0` 移除该字段覆盖。
- 管理员可在对话模型的参数中编辑「支持识图」并保存该行。员工客户端刷新模型目录后按此设置发送图片附件。旧模型默认关闭，文字生图仍使用管理员配置的生图模型。
- **统一默认容量**：为当前企业所有端点与模型统一设置上下文和最大输出，两字段可分别配置；留空或填 `0` 表示继承模型元数据。每字段的实际优先级是「逐模型 > 统一默认 > 上游元数据 > 客户端后备 32,768 / 4,096」。逐模型留空/0 会先继承统一默认。同一层明确填写两项时，输出不可大于上下文；合并后的有效上下文与输出都已知时，输出上限还会裁剪至上下文窗口。管理员须按实际服务能力填写，不能从模型名称猜测；后备值不代表模型真实容量。统一默认容量与默认模型 ID 独立保存。
- **思考等级**：`default` 表示跟随上游，不发送思考字段。Chat/Responses 可声明 `none/minimal/low/medium/high/xhigh/max`；Messages 可声明 `low/medium/high/xhigh/max`；纯 Images 仅 `default`。多聊天协议端点取共同支持的等级，默认等级必须在已声明的支持列表中。配置代表管理员确认上游支持，不能使不支持的模型获得思考能力。客户端沿用现有模型选项，实际请求分别映射为 `reasoning_effort`、`reasoning.effort`、`output_config.effort`；不自动添加 Messages thinking 模式或预算。
- **默认模型**：在目录中选择并保存，新建会话采用该默认项。客户端供应商页面展示模型、协议及默认标记，员工仍可为单个会话选择模型。现有合法的员工选项不会被管理员默认等级强行覆盖。

自定义请求头可能包含鉴权信息，管理页不回显已有值。留空保留，输入后整体替换，显式勾选「清除已保存的请求头」才清空。逐模型保存同样校验页面版本，旧页面提交返回 409。

端点与密钥文件只在服务端使用。部署级 `HUILIMA_MODEL_KEY_FILES` 是从端点到私有密钥文件路径的 JSON 对象，显式文件绑定优先于表单 Key；清除表单 Key 不会移除环境变量中的绑定。已有部署可通过 `HUILIMA_CPA_ORIGIN` 和 `HUILIMA_CPA_KEY_FILE` 一次性导入原端点。模型选择与表格交互见[模型选择规格](../../specs/huilima/model-selection.md)，详细参数与容量规则见[模型选项规格](../../specs/huilima/model-options.md)及[上下文计算说明](../../docs/huilima/model-context.md)。

员工模型客户端可用当前会话调用 `GET /desk/model-api/v1/models`。同源 JSON POST 可调用 `/desk/model-api/v1/chat/completions`、`/desk/model-api/v1/responses`、`/desk/model-api/v1/messages` 和 `/desk/model-api/v1/images/generations`。部署时关闭反向代理的 SSE 响应缓冲，并允许长连接。详情见 [模型服务规格](../../specs/huilima/model-service.md)。

CPA 是可选外部集成，不是普通模型端点的依赖，也不随网关包捆绑部署。通过 `HUILIMA_CPA_MANAGEMENT_KEY_FILE` 绑定独立的 CPA 管理密钥，并设置网关管理员，即可从管理台的「模型管理」登记 CPA 自定义端点和授权订阅。密钥与供应商回调只交给对应的服务端。完整设置与部署变量见 [CPA 部署](../models/README.md)。

### Responses WebSocket

在「模型服务 → 连接设置」中勾选 **Responses** 和 **支持 WebSocket**，保存端点即可。网关沿用端点的 HTTP/HTTPS Base URL、API Key、自定义请求头和并发名额，自动将 HTTPS 转为 WSS、HTTP 转为 WS。例如 `https://models.example.org/team/v1` 对应 `wss://models.example.org/team/v1/responses`。上游需支持 `GET /v1/models` 和 Responses WebSocket 握手。

普通端点默认关闭 WebSocket，已接入的 CPA 保留原有长连接能力。网关在上游握手时使用 `Authorization: Bearer <调用密钥>`，密钥文件优先于端点的 API Key。员工会话仅用于网关鉴权。取消勾选后，网关停止该端点的 WebSocket 连接，HTTP 和 SSE 继续可用。

- 启用后，标准 `POST /desk/model-api/v1/responses` 也由网关主动通过 WebSocket 调用上游。网关将请求转换为 `response.create`，按客户端的 `stream` 参数返回 SSE 或 JSON。只有在发送前握手失败时回退 HTTP；发送后断线不会重发。异步任务（`background: true`）及 `/responses/compact` 仍用 HTTP。
- 标准 Responses 请求的响应头 `X-Valimart-Upstream-Transport` 标识上游传输：`websocket`、`http-fallback`（握手失败）或 `http`。同一员工会话、客户端会话、模型和端点配置可复用空闲连接，空闲 60 秒释放，并发请求使用独立连接。
- 支持此功能的客户端刷新模型目录后，会为带 `supportsWebSocket: true` 的 Responses 模型启用会话 WebSocket。可用 `X-Valimart-Model` 传入 URL 编码的公开模型 ID，握手时即绑定端点。个人模型配置不受影响。

- 客户端连接 `wss://网关主机/desk/model-api/v1/responses`。原生客户端用 `X-Valimart-Session` 传员工会话，可省略 `Origin`。浏览器使用同源 Cookie；请求中若有 `Origin`，必须匹配网关源。反向代理须支持 HTTP/1.1 Upgrade，保留 `Host`、`Upgrade` 和 `Connection` 握手头。
- 首条消息示例：`{"type":"response.create","model":"公开模型ID","input":"你好"}`。也可在握手时传 `?model=URL编码后的公开模型ID`。连接绑定该模型，切换模型需重新连接。`previous_response_id` 只接受本连接已完成的响应 ID。
- 能确定唯一上游时，网关等上游握手成功后返回 `101`。有多个候选端点且未指定模型时，网关先返回 `101`，在 10 秒内收到有效首帧后连接相应上游。此时端点满载以 `1013` 关闭，上游握手失败以 `1011` 关闭。Realtime 和 Codex 专用路径仍需配置 CPA。

### 模型并发

| 启动变量                                    | 默认值                       | 限制对象            |
| ------------------------------------------- | ---------------------------- | ------------------- |
| `HUILIMA_MODEL_MAX_CONCURRENT`              | `16`                         | 网关模型 API 总并发 |
| `HUILIMA_MODEL_MAX_CONCURRENT_PER_EMPLOYEE` | `4`，全局低于 `4` 时取全局值 | 每位员工            |
| `HUILIMA_MODEL_MAX_CONCURRENT_PER_ENDPOINT` | `8`                          | 每个登记的上游端点  |

三项上限同时生效。同一端点上的模型共用名额。容量充足的部署可将员工和端点上限设为全局值，让任一端点或员工使用空闲名额。配置修改后在网关重启时生效。网关拒绝超额请求时返回 429。上游有自己的配额，返回 429 时网关转发合法的 `Retry-After`。模型目录和健康探针可在推理满载时继续访问。

## 共享 Skill 与 MCP

管理员维护网关共享配置，客户端接收共享项；员工本地 Skill 和 MCP 配置仍独立保留。两类管理页共用同一份网关配置，但更新一类不会清空另一类。旧页面与其他管理员的更新冲突时返回 409，请刷新后重新编辑，不会以旧表单覆盖新配置。

### 共享技能

「共享技能」页按列表展示，支持添加、编辑正文、重命名、删除，以及上传 UTF-8 `.md` 文件。上传将 Markdown 填入编辑区，再由管理员提交保存；不是资源目录或 ZIP 安装。上传文件上限 128 KiB，每项正文最多 32,768 字符，最多 64 项。内容按文本处理，不作为 HTML 执行。

### MCP 服务器

「MCP 服务器」页支持列表添加、编辑、重命名及删除；可用结构化表单填写名称、URL、类型和请求头，也可在「Raw JSON」中直接编辑或导入配置。Raw 保存会替换整个 MCP 列表，不影响共享技能；接受以下形式：

- 直接服务器数组。
- `{ "mcpServers": [...] }`。
- `{ "mcpServers": { "team-docs": { "type": "http", "url": "https://mcp.example.invalid/mcp", "headers": {} } } }`。

共享 URL 服务支持 `http`（Streamable HTTP）和 `sse`；Raw 中的 `streamableHttp` 归一为 `http`，名称映射/Raw 的 URL 服务未填类型时默认 `http`。服务地址限 HTTP/HTTPS URL，不接受 URL 内嵌用户名、密码或片段；请求头仍受现有安全校验约束，禁止 `Authorization`、`Cookie` 等受限头。网关不下发远程 `stdio` 命令，也不接受 `command/args/env/cwd` 等执行配置；需要 `stdio` 的 MCP 在员工本地客户端配置。Skill 与 MCP 名称均须为 1–64 位字母、数字、点、下划线或连字符，首位为字母或数字，同类列表内名称唯一；共享 MCP 最多 32 项。规则与验收见 [共享管理规格](../../specs/huilima/share-management.md)。

## 运维探针

| 路径             | 用途                                                               |
| ---------------- | ------------------------------------------------------------------ |
| `/healthz`       | 网关正在处理请求时返回 200                                         |
| `/readyz/memory` | 已接入且就绪时返回 200，暂不可达返回 503，未启用返回 404           |
| `/readyz/models` | 已启用端点的目录可读取时返回 200，探测失败返回 503，未启用返回 404 |

## 局域网发现、工作工具与重启

- 可以显式向桌面配置 HTTP 或 HTTPS 网关地址。也可以在同一局域网用 Ed25519 组播通告 HTTPS 入口。固定地址优先。密钥和部署变量见 [网关发现](../../specs/huilima/gateway-discovery.md)。
- 「模型服务 → 对话生图与搜索」设置网页端和客户端的默认生图模型及 AnySearch API Key。刷新模型目录后，客户端优先使用管理员选定的生图模型；用户明确指定的模型或本地配置优先。也可用 `HUILIMA_ANYSEARCH_KEY_FILE` 提供服务端密钥。接口详见 [对话生图与搜索](../../specs/huilima/portal-tools.md)。
- 正常退出时网关停止接新连接，最多等待五秒后结束剩余的 HTTP 连接。被中止的推理会取消上游请求。使用同一数据目录重启可继续使用有效员工会话，已入队通知保留。前置 TLS 服务应维持同一 origin。
- 本机热备可针对相同数据目录和固定端口设置 `HUILIMA_GATEWAY_STANDBY=1`。备用进程等候目录锁，在主进程完成退出或崩溃释放锁后接管。当前部署的数据目录只支持一个写节点。主备接管需要保证旧节点已被隔离并关闭数据卷写入，再将同一持久卷挂载至备用节点。备份恢复、主备切换、KRouter 与 CPA 故障演练需要在实际部署环境验收。

## 自动记忆与 KRouter 4.x

内嵌引擎基于 [KRouter v4.0.0](https://github.com/krouter-memory/KRouter/releases/tag/v4.0.0)（`a0b525f`）。空闲进程默认 600 秒回收，所有记忆库合计默认每 3 GB 内存一个进程。员工登录后，桌面会话默认自动召回个人、岗位和公司记忆，将用户及助手可见文本按轮次写入员工个人库。思考过程、系统提示及工具输入输出不参与采集。后台使用「工作记忆」中选择的模型提炼候选记忆并整理主题、索引与答案卡。未选择时跟随默认聊天模型。模型未配置或调用失败时保留整理待办。只读岗位和公司库不接收自动写入。

管理员进入 `/admin/settings/memory` 可分别开关自动召回、记录、提炼和定时整理，调整整理间隔，查看待办与错误状态，并手动执行整理。已授权的外部 KRouter 支持主动便笺与自动召回。自动记录、提炼和整理需要内嵌模式。

同页的「KRouter 4.0.0 检索增强」提供本地 CPU 语义召回和段落重排。点击「安装 / 更新模型」会下载约 600 MB 模型及 Python 依赖，成功后默认启用两项增强。可取消任务、独立关闭增强或重建索引。依赖与缓存保存于网关私有数据目录 `memory/extras/`，首次下载需要网络。模型尚未安装或推理过慢时继续使用关键词结果。内嵌网关默认保持回环判定，不启用离线 `KRouter-Gate-2B`（已通过环境变量显式隔离）。

内嵌模式默认开启「网关判定」。网关在当前授权范围内按直接命中和关联页去重，从最多十条本地候选中筛出最多五段脱敏证据，与问题一起交给「检索判定模型」（未选择时跟随「记忆提炼与整理模型」，再未选时跟随默认聊天模型）打分，KRouter 按分数筛选原始来源或明确拒答。管理员可分别配置「检索判定关闭思考」（默认开启）与「提炼与整理关闭思考」（默认关闭），按协议及模型族发送关闭思考参数。此功能使用网关聊天模型协议，无需 Gemini 密钥。只命中便笺、已核验摘要或固定别名时直接返回，不调用判定模型。机密页和原始会话摘录不参与模型判定。固定模型不可用、超时或返回格式异常时沿用本地结果。管理员可单独关闭判定，其他检索增强保持原设置。

自动召回并行查询三个范围，5.5 秒内汇总已完成的结果。主动检索工具省略 `scope` 时仅查个人库，岗位和公司分别指定 `role` 和 `company`。索引在后台按库合并刷新，变更触发词时优先更新受影响的页面。首次建立大型库期间可能收到 HTTP 503 和「记忆索引正在后台更新」提示，稍后再次查询即可。便笺与已核验摘要无需等索引完成。

实现边界见 `docs/huilima/company-memory-boundary.md`，验收规则见 `specs/huilima/automatic-memory.md`。交付包不携带 CPA；模型调用始终通过已配置的兼容端点。

## 发布跨平台正式包

主仓库的生产工作流会为每个版本发布 Windows x64、Linux x64 与 macOS arm64 桌面和终端客户端，另有 Windows x64 和 Linux x64 网关。它们使用同一 `vX.Y.Z` 标签和校验清单。桌面和终端客户端已含运行时。两个网关包都需要 Node.js 24。Windows 包内含 Python，在发布目录运行 `start-local.cmd`。Linux 需要 Python 3.9+，解压到独立目录后运行 `./start-local.sh`。公司部署使用 `start-gateway.cmd` 或 `./start-gateway.sh` 并传入上文的环境配置。

内嵌记忆服务会在主题索引下单列最近 8 条便笺。主题数为零时也可以按中文关键词或完整 run 编号查询。升级时保留网关数据目录、员工身份和原有权限，旧日记和轮换记录无需重新写入。超时会返回 HTTP 504，请勿重复提交写入。外部 KRouter 的查询能力取决于部署的服务版本。

## 维护旧版 4.0 Electron 客户端更新源

下列操作仅适用于仍维护 4.0 签名渠道的管理员。5.0 原生包和独立的 `valimart` 命令通过 GitHub Releases 分发。

从仓库根目录维护 `package.json` 中的稳定版本号，构建时设置 `ZCODE_ENV=production`、`ZCODE_PREVIEW_IDENTITY=0`、`HUILIMA_BUILD_UPDATE_MANIFEST_URL` 和 `HUILIMA_BUILD_UPDATE_PUBLIC_KEY`。清单 URL 使用当前网关的 HTTPS `/client-releases/windows/x64/latest.json`。公钥为 Ed25519 SPKI DER 的 Base64 字符串。

1. 在持有发布私钥的构建机上执行 `node company/gateway/client-releases.mjs prepare <electron-builder产物目录> <新的暂存目录> <Ed25519私钥文件>`。命令读取 `latest.yml` 并核对安装器的大小和摘要。
2. 将暂存目录上传到网关。以网关服务账号执行 `node company/gateway/client-releases.mjs publish <上传目录> <网关数据目录> <Ed25519公钥文件>`。发布立即生效。网关对外提供清单和版本化的安装器，使用当前 HTTPS 端口。
3. 从客户端网络确认清单返回新版本。已装有网关更新功能的客户端启动时自动检查。早期版本需先手动安装一份支持网关更新的正式安装包。
