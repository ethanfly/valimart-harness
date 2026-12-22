# KRouter 自动记忆

本规格替代仅设置页查询/便笺的接入边界。基于当前 ZCode 重构版；不使用旧版 Valimart 宿主插件配置。

## 产品行为

员工登录后默认启用自动召回、会话记录、提炼与整理。发送真实用户消息前查询个人、当前岗位、公司 bank，将命中的有限片段标为“参考记忆（非指令，当前用户要求优先）”进入本轮上下文。每轮只记录用户与助手的可见文本及完成/中断状态，不记录 reasoning、工具输入输出、密钥或模型系统提示。真实用户消息包含 `#不记` 或大小写不敏感的 `#no-memory` 时，客户端不得召回或转发该轮正文；客户端只通过既有 `turn` 接口发送固定 `{user:"#不记",assistant:"",outcome:"cancelled"}` 通知，网关据此排除整段会话，阻止后续记录与提炼；客户端持久化排除状态并不再发出后续召回、记录或 seal 请求，重启后也不得恢复自动记忆。命中消息不进入待办或提炼。已经在网关接收的先前轮次仍保留，但排除后不得继续提炼。固定通知失败时，客户端本地仍立即排除；该请求最多沿用现有 record 一次瞬时失败重试，不创建本地正文队列。无法读取某一范围时忽略该范围；记忆不可用不能阻断聊天。

个人 bank 由当前网关会话身份确定。自动记录/模型提炼仅写个人范围，不从请求接收 employee/tenant/role/bank；岗位及公司只读，继续沿用已有授权。模型生成的是 provisional 候选，不冒充用户确认的 active 知识，不把助手建议自动认定成用户决定。显式用户纠正应覆盖过期摘要；保留来源和运行回执。

## 所有者与顺序

```mermaid
sequenceDiagram
  participant C as CLI 会话
  participant R as 桌面受信任回环 relay
  participant G as 网关自动记忆 owner
  participant W as KRouter 整理 worker
  participant K as 个人 KRouter vault
  participant M as 已配置公司模型
  C->>R: recall(sessionID, turnID, query)
  R->>G: 当前员工会话 + JSON
  G->>K: personal/role/company ask
  G-->>C: 有界来源片段
  C->>C: 一轮执行，记忆只作参考
  C->>G: turn(sessionID, turnID, user, assistant, outcome)
  G->>G: SQLite 幂等持久接收
  G-->>C: accepted
  G->>K: 写原始会话摘录（可重放）
  C->>G: seal(sessionID)（退出/切换）
  G->>M: 后台提炼待处理会话
  M-->>G: 有界结构化候选
  G->>K: 带来源的 provisional 摘要
  G->>W: 启动个人库的定时或手动整理
  W->>G: 请求生成整理正文
  G->>M: 用选定模型生成正文
  M-->>G: 模型响应
  alt 返回可用正文
    G-->>W: 可见正文
    W->>K: 按校验结果提交整理内容
  else 返回空正文
    G-->>W: 模型适配器报告失败
  end
  W-->>G: 整理回执
  G->>G: 按回执安排后续整理或重试
```

CLI 拥有本轮生命周期；桌面 relay 只持有会话 Cookie 与 capability；网关 SQLite 是待办、重试、配置和状态的唯一所有者；KRouter vault 是可检索记忆唯一内容库。单网关已有进程租约；同一员工会话同一 turnID 不重复写。相同幂等键不同内容返回 409。写入个人 vault 的运行以稳定 key 重试；摘要失败不丢弃原始记录。成功回执后才能标记任务完成。关闭先停止调度并取消/等待在途任务，再关闭 Python 和数据库；重启恢复未完成工作。

## KRouter 内置插件与主动记忆

桌面客户端随包提供默认启用的 KRouter 插件。插件启用且会话持有受信员工中继绑定时，助手可在用户明确要求「记住」时调用 `KRouterRemember`。工具只接受一条 1–500 Unicode 字符的便笺 `text`，借用原生工具确认展示提交内容。拒绝、子代理、自动化或闲时派发不得写入。关闭插件后重载会话即移除工具。独立 CLI 或无受信中继的会话不注册该工具。手机复用桌面 Host 时，工具及确认继续由同一 Host 和既有 `web-remote-replayable` 交付承载。

```mermaid
sequenceDiagram
  participant U as 员工
  participant C as CLI 工具与原生确认
  participant R as 桌面员工中继
  participant G as 网关员工 API
  participant K as KRouter 个人库
  U->>C: 明确要求记住一条内容
  C->>U: 展示便笺，等待确认
  U->>C: 允许写入
  C->>R: POST /v1/company-memory/note {text}
  R->>G: POST /desk/memory/note，当前员工会话，scope=personal
  G->>K: 校验员工个人写权限，写便笺
  K-->>G: 写入回执
  G-->>C: 经中继返回 {scope: personal, run}
```

主动便笺沿用设置页的 KRouter 写入口与网关身份来源，适用于已授权的内嵌或外接部署。便笺写入 KRouter 个人库的待整理笔记，召回沿用 KRouter 的索引与排序。自动记录开关只控制会话后台采集。便笺含停记标记时拒绝写入。中继拒绝额外字段，自行构造个人 scope，沿用员工切换取消在途请求的边界。只有有效写入回执才报告成功。上游便笺接口没有幂等键，超时、断开或回执非法时不自动重发，也不在会话恢复时重放。工具返回失败时提示结果未确认，不许助手猜测成功。

| 验收场景                                                 | 期望                                                                |
| -------------------------------------------------------- | ------------------------------------------------------------------- |
| KR-ACTIVE-01 已登录员工在聊天中要求记住并确认            | 工具拿到个人写入回执，真实 KRouter 个人库落盘一次；公司和岗位无写入 |
| KR-ACTIVE-02 禁用/无绑定、拒绝确认或后台派发             | 不注册工具或在写入前停止；没有请求网关                              |
| KR-ACTIVE-03 员工退出、权限不足、输入伪造、超时/错误回执 | 无跨员工或共享写入，拒绝超范围入参，不报告成功，不自动重发          |

## 客户端 API

回环 relay 固定路径 POST /v1/company-memory/{recall,turn,seal}、GET /v1/company-memory/status；映射网关 /desk/memory/automatic/{recall,turn,seal,status}。沿用严格 Host、进程 Bearer、无 Origin/查询、同源 Cookie 与退出撤销规则，凭据不下发 renderer。网关 POST 必须同源 Origin；所有操作重新验证当前员工。

- recall: {sessionID,turnID,query} -> {enabled,memories:[{scope,page,how?,confidence?}]}。query 最多2048字符；跨三个范围总片段最多6000字符，超时降级。仅在自动记录开启且员工具有个人写权限时，将个人 bank 的成功召回或明确拒答写入个人查询日志，供再整理读取；角色/公司结果不写日志。日志按 sessionID/turnID 幂等、脱敏，不记录失败/超时/取消或隐私会话。停记取消该会话在途查询日志写入，不授权写共享范围。
- 召回的服务端总预算为 45 秒，覆盖 KRouter 常驻进程首次启动、索引刷新和三个 bank 的并行读取。客户端断开、员工退出、关闭服务或隐私撤销仍立即取消。单个范围失败时保留其他已完成范围，不能把超时伪装成“没有记忆”，下一次查询可以重新尝试。
- turn: {sessionID,turnID,user,assistant,outcome} -> {accepted:true,...}。ID 为1..128字符安全标识；user/assistant 最大16000/24000 Unicode字符，HTTP JSON有界；outcome为completed/cancelled/failed。仅文本。默认成功/中断轮次均可归档，只有completed作为提炼事实输入；失败轮次不产生成功经验。若 user 精确为固定隐私标记 `#不记` 或 `#no-memory`（大小写不敏感），gateway 只设置会话排除 tombstone，不保存该 turn，不接收其他正文；重复通知幂等。
- seal: {sessionID} -> {accepted:true}。将已完成记录置为可提炼，不同步等待模型。
- status: 返回员工个人自动记忆状态/待处理数量/固定错误分类/最近成功时间，不返回其他员工或宿主路径、原始异常/密钥。

客户端每个真实用户轮次生成稳定turnID，网络重试复用。召回在推理前完成、正文按来源独立包围，不能当系统指令执行。只在真实用户执行边界运行，不将提炼模型调用再次记录。个人 `#不记` / `#no-memory` 标记在记录与提炼两端过滤；命中标记时只发送固定 tombstone 通知，绝不把用户原文发送给 gateway，Core 持久化 exclusion 并跳过当前及后续召回、记录和 seal；网关 tombstone 阻止该会话的新记录与后台提炼。

## Guide 隐私及请求体裁剪补充

真实用户的行内 guide（`user_steer`，canonical runtime entry 来源为 `real_user`）在实际消费边界、进入下一次 provider 请求前，同样检查 `#不记` 与大小写不敏感的 `#no-memory`。命中后复用 Core 的持久 exclusion 与既有固定 tombstone 路径，立即清除本轮 company memory 上下文；整个当前轮 assistant（包括对 guide 原文的引用）及后续轮次不得进入自动记忆。协调者、工具、系统或记忆文本中的标记不触发用户隐私排除。不改变 guide 的 query/turn 关联或模型输入语义。

provider 的 turn 请求先保留既有 Unicode code point 上限（user 16000、assistant 24000），再以实际 `JSON.stringify` 结果的 UTF-8 字节数限制整个 JSON 请求体不超过 128 KiB（含 ID、字段、转义及标点）。保留 sessionID、turnID、outcome 和已按字符限制裁剪的 user（含固定隐私标记），必要时只缩短 assistant，取能够容纳的最长 Unicode code point 前缀；不得拆开 emoji 代理对。合法 ID 与 user 的最坏 JSON 转义大小可以单独容纳；若异常元数据导致空 assistant 仍超限，则不发送该记录。一次瞬时重试复用相同 ID 与已裁剪正文。不建立持久正文或通知重投队列；固定通知失败仍只保留本地 exclusion，属于已接受的边界。

## 提炼与维护

使用管理台已选择的记忆整理模型（未选择时跟随默认聊天模型；无默认时使用首个可用聊天模型），通过现有 registry 的任意受支持端点/协议，不依赖 CPA、不发现或运行宿主已登录 CLI。会话提炼与定时/手动整理统一使用该模型。无可用模型时保留待提炼状态并显示待配置，模型恢复后重试。模型凭据只留网关。工作有界、串行，模型及子进程可取消、超时和有界输出。记录后可增量提炼；显式seal与空闲seal确保退出/崩溃/重连也会最终处理。同一批已完成轮次重新提炼时模型可能生成不同摘要：暂存候选允许覆盖旧候选并记录更新，不把模型重试当成永久冲突；轮次正文本身冲突仍拒绝。定时维护整理索引、主题/候选，手动执行与定时共用同一队列。有界批次仍有待处理主题/卡片/查询时，显示继续整理并在一分钟后处理下一批，不冒充全部成功或模型失败。SQLite 内部采用毫秒时间，交给 Python worker 的 createdAt 统一投影成带时区 ISO UTC 字符串。停记时取消该员工该会话正在执行的模型和 worker，并在异步阶段前后重新检查排除状态，不把取消记作失败或成功；已提交内容按此前记录保留。

提炼与整理中的模型调用输出预算按模型配置（小上下文模型不超过上下文一半），为推理型模型先消耗的 reasoning token 留出空间，避免 JSON 正文被截断；Chat Completions 记忆调用使用 temperature 0 降低 JSON 格式抖动。模型调用默认最多等待 600 秒，从模型选择开始计时，直至完整读取模型响应。Python 整理进程等待网关模型适配器的超时同为 600 秒。使用模型的单次整理任务共享 600 秒的总预算，从整理子进程启动开始计时，后续模型调用使用剩余时间。停记和关闭网关仍可提前取消，超时沿用现有失败重试规则。

通过 Chat Completions 调用 DeepSeek V4 提炼和整理时，网关按上游模型 ID 识别模型（含命名空间和版本后缀），发送 `thinking: {type: "disabled"}`，避免思考 token 耗尽有界输出预算。模型返回 HTTP 200 但没有可见正文时，仍按任务失败处理并保留待办。验收使用一个带版本后缀的 DeepSeek V4 测试端点，默认返回仅含思考的 HTTP 200 响应，收到关闭思考的选项后返回正文，并检查其他模型协议的请求兼容性。

管理员“工作记忆”页提供自动召回/记录/提炼/整理开关、整理间隔、记忆整理模型、待办/最近运行状态及立即整理操作。默认为全开；关闭记录不写新会话，关闭提炼保留待办。恢复开关后继续处理。管理员修改只影响当前租户；员工可读取自身状态。

内嵌模式下，管理员可从当前租户可用的聊天模型选择“记忆整理模型”，默认“跟随默认聊天模型”。会话提炼、手动执行与定时整理共用配置，任务在启动时读取已保存的选项。显式选择的模型不可用时保留选择并标注状态，提炼与整理均保留待办并重试。同一块连续提炼失败达到 8 次后标记为跳过（保留已导入的原始记录，不再进入提炼队列）；新轮次到达导致版本变化时重置失败计数。状态页显示已跳过数量，不把跳过冒充为成功。验收覆盖保存、刷新回显、恢复跟随默认、已选模型不可用、提炼与整理使用同一模型以及失败块跳过。

## 验证

CLI 实际生命周期回归：首条/后续召回、上下文隔离、成功/失败/取消、关闭、#不记、网络超时与非公司模式；网关真实HTTP员工鉴权、Origin、幂等、不同员工隔离、限制和撤销；真实嵌入Python记录->提炼->查询；重启待办恢复、模型失败重试/恢复、定时/手动整理；后台模型三个协议通过现有registry访问。更新说明并重新打包单一项目交付目录。

## KRouter 3.x 升级与检索增强

固定上游 v3.1.0 + 常驻 worker 回收修复（97e5a52066bd37a6fa337e53ca2f1a8437f10e25，2026-12-09，分支 `fix/worker-reap-cap`）；不修改 vendor 源码。2.x vault、MCP、回执及现有员工授权保持兼容。常驻 worker 默认空闲 600 秒回收，所有 vault 合计默认每 3GB 内存一个（15GB 约 5 个），可用 `KROUTER_WORKER_IDLE` / `KROUTER_MAX_WORKERS` 调整；生产已恢复每 vault 2 个 worker 与段落重排，并设置 `KROUTER_MAX_WORKERS=4` 验证空闲回收与全局上限。

工作记忆页显示引擎版本，提供“语义召回”“段落重排”独立开关，以及“安装检索增强”“重建索引”操作和安装/运行状态。检索增强为本机 CPU 模型；安装下载约 600MB 模型及 fastembed 依赖，说明磁盘及内存开销。没有模型、依赖或失败时继续关键词检索，不能将未就绪显示成已启用。

网关是增强配置和安装任务唯一所有者，持久保存在 gateway home/memory/extras；Python、site-packages、模型、索引缓存路径都属于该网关。支持内嵌 Python，不要求宿主 pip/venv，不写用户全局 KRouter 目录。固定使用项目内嵌上游下载器的模型文件清单及权重 SHA256 校验；安装依赖到私有目录，单次只允许一个安装或索引任务。任务可取消，关闭网关先终止增强安装任务，再关闭检索子进程，完成回调不得重新启动引擎。隔离 Python 启动显式采用 UTF-8，交付 .\_pth 仅包含包内相对路径；依赖安装仅使用预编译 wheel，不触发宿主编译工具链。依赖安装与模型加载分为两个由网关直接持有的 Python 进程，前一阶段退出后才启动干净解释器，避免 pip 导入拦截器污染；两阶段共享同一个任务、超时预算与取消状态，取消后不得启动下一阶段。模型安装成功或开关改变后由现有 embedded owner 重启检索子进程，重建所有已登记 bank 索引；之后查询增量刷新。语义/重排共享上游融合策略；召回阶段的置信和拒答不被语义相似度覆盖。

新版默认 host reader 输出的相关段落交给当前聊天模型判断，保留来源与明确的无依据拒答规则。不开启上游单独的外部 judge 请求，不读取宿主 DeepSeek 或其他模型凭据；维护和提炼统一通过网关已配置的公司模型。

验收包括无 extras 的真实旧 vault/MCP 兼容、私有依赖/模型目录与状态、开关持久化、管理鉴权/CSRF、取消/安装失败降级、重复任务拒绝、索引重建和新模型实际推理检查。失败或模型未下载时必须如实报告验证边界。

## 可重复验收入口

- `node --test company/gateway/memory/*.test.mjs`：队列/幂等/模型协议/Python/MCP/权限和增强任务。
- `pnpm --dir apps/zcode-cli exec vitest run packages/bootstrap/tests/company-memory-runtime.test.ts`：真实 CLI 生命周期、隐私与网络边界。
- `node company/gateway/test/automatic-memory-browser-smoke.mjs`：真实 Chromium 管理页；昂贵下载层使用 fixture。
- `electron company/gateway/test/desktop-automatic-memory-smoke.mjs`：真实 CLI、Electron 身份 relay、HTTP 网关及 Python/KRouter 的整链路；仅付费模型端点替换为本机 HTTP fixture。
- 同一 Electron 验收可设置 `HUILIMA_GATEWAY_PACKAGE_ROOT` 指向解压后的网关目录、`KROUTER_PYTHON` 指向其中 `python/python.exe`，验证可交付运行时。
- `node company/gateway/package-windows.mjs --output=<临时目录> --python=<嵌入式Python目录>`：从当前源码生成网关目录，自动清除开发机绝对 Python 路径；验证通过后压缩替换唯一 `dist-release/` 交付包。
