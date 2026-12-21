# 网关员工使用量统计

## 目标与边界

网关员工会话可确定请求所属的租户和员工，但此前未持久化模型推理使用量。本规格为网关管理台提供跨重启的员工使用总览和按员工查看能力。

统计仅代表**经公司网关实际转发的 HTTP 模型推理请求**。不读取客户端本地 CLI 使用量库，不覆盖绕过网关的调用，不等同于 turn/tool 使用量、供应商账单、余额或配额。

## 唯一所有者与存储

- `company/gateway/model-api.mjs` 在完成员工鉴权、模型解析并准备转发时建立请求统计上下文；`company/gateway/model-usage.mjs` 是聚合数据的唯一持久化所有者，使用网关私有目录下独立的 `model-usage.sqlite`。
- 每条聚合行由 `tenant + UTC day + employee + public model ID + protocol` 唯一标识。写入、范围查询都必须限定 tenant；员工筛选使用可信员工 principal 的 `employeeId`，不得从请求正文或查询参数推断写入归属。
- 账本只存日期、员工 ID、公开模型 ID、协议和经界限校验的聚合计数/耗时/token 字段。不得保存 prompt、响应正文、工具输入输出、端点地址、API key、Cookie、原始 usage JSON 或员工姓名快照。
- 聚合记录持续保留，不因员工重置凭据、删除账号或网关重启而删除。账号 ID 不可复用；展示姓名仅在管理员查询时关联当前目录，找不到账号时使用其 ID。

## 统计口径

- 每个已通过最后一次准入检查并交给上游的 `/desk/model-api` HTTP 推理请求计一次。计入对话、Responses 压缩、生图、Gemini 生成与 Interactions、语音合成和视频生成提交。没有经目录验证的公开模型标识时归在「未提供公开模型」，按协议区分。目录、探针、token 预计算、资源轮询、凭据签发、搜索、WebSocket 及后台维护不属于此 HTTP 推理统计。
- 终态为 `success`（上游成功且完整响应流自然结束）、`failure`（上游 HTTP 非成功或转发/响应异常）、`cancelled`（客户端断开或请求信号取消）。完成上游调用后但客户端取消时，即使可能已产生上游消费，也记为 cancelled；不自动补发或重试。
- 持久化请求数、上述三类终态数、端到端耗时总毫秒数；只有在成功响应中解析到明确 usage 时才累加 token，并增加 `usage_request_count`。没有 usage 的请求仍计请求和状态，但 token 状态是未知；展示不得把未知解释为 0。
- Token 使用统一规范化为 `input_tokens`、`output_tokens`、`cache_read_input_tokens`、`cache_creation_input_tokens`。只采纳上游显式报告的安全非负整数，不推算、不估算；回执必需字段（输入与输出）无效或缺失则整份回执无效，可选缓存字段缺失时 breakdown 记 0 且缓存未知。`computed_total_tokens` = `input_tokens + output_tokens`；cache 字段是输入 breakdown，不重复相加。reasoning 不再独立相加。费用不在范围内。归一按协议进行：chat-completions 取 `prompt_tokens`/`completion_tokens`，`prompt_tokens_details.cached_tokens` 已含于输入、记为 breakdown；responses 取 `input_tokens`/`output_tokens`，`input_tokens_details.cached_tokens` 记为 breakdown；Anthropic messages 的原生 `input_tokens` 是未缓存输入，归一输入 = 未缓存输入 + `cache_read_input_tokens` + `cache_creation_input_tokens`，各计一次，缓存字段同时保留为输入 breakdown；gemini 取 `usageMetadata` 的 `promptTokenCount`/`candidatesTokenCount`，缺少候选计数时不以 `totalTokenCount` 推算输出，`cachedContentTokenCount` 显式存在时记为 breakdown。
- 支持能明确识别 usage 的已接入协议 JSON 与 SSE 完成事件；未支持 usage 解析的已接入协议（images、interactions、video、audio 等）只记请求与终态，token 恒为未知。响应中其他协议/字段不得被当作 usage。SSE 按协议识别正常终态与错误事件：messages 从 `message_start` 读取输入与缓存，从 `message_delta` 读取最终输出；收到 `message_delta` 或 `message_stop` 后才可取字段齐全的回执，只有 `message_start` 的中断流 token 未知；responses 只在 `response.completed`/`response.incomplete` 终态事件采纳 usage；chat-completions 只在完成块（专用 usage 块或带 `finish_reason` 的末块）采纳；gemini 采纳流内最后一个显式 `usageMetadata`；流内错误事件（`error`、`response.failed`、错误包络）记 failure。SSE 解析不得更改转发给客户端的字节；不完整流、未知事件格式、超大事件（整段丢弃至下一个完整事件边界后重新同步）或解析错误不能中断/改写上游响应，token 标为未知。
- 累计请求和 token 保留整数精度。超过 JavaScript 安全整数范围的准确总量仍应完整显示。如果底层账本无法提供准确结果，对应统计显示暂不可用。
- 时间以 UTC 日分桶。`7d` 和 `30d` 从当前 UTC 日期起包含今天并向前计足 N 个日历日；`all` 包含保留的全部历史。列表/图表范围过滤不影响页面单独标出的全历史摘要。

## 管理台接口与呈现

- `/admin/usage` 是管理员专属只读页面，支持 `range=7d|30d|all` 与可选 `employee=<employeeId>`。无效 range 回退到 `30d`；无效员工筛选以无数据状态呈现，不泄露目录以外信息。
- `/admin/` 概览显示累计请求、已知 token 回执数和链接；员工目录显示所选默认范围（30 天）的请求/token 概要和钻取链接。使用量页显示范围汇总、按日、按模型和按员工聚合；全历史摘要与所选窗口分开标注。
- 有记录时，使用量页在明细表前提供三张图表：请求趋势、请求结果分布、模型请求排行。图表是管理端对现有 `report` 的只读服务端投影，随时间范围和员工筛选一起刷新，无额外查询、浏览器状态、脚本或第三方资源。
- 请求趋势按 UTC 从早到晚展示。7 天和 30 天逐日显示，补齐无请求的日期；全部历史从首条记录日期到末条记录日期，跨度超过 30 天时按等长日期段聚合（最后一段可较短），展示最多 30 柱并标明每柱粒度。结果分布显示成功、失败、取消的计数。模型排行显示请求量最高的五个模型/协议组合，完整明细继续在表格中可查。
- 图形比例用于比较，日期/日期段及请求数提供精确文本。图表支持窄屏单列和明暗主题，结果有可读文字标签。空结果、无效筛选或查询不可用时沿用对应状态，不显示图表。
- 范围汇总的已确认 token 卡片突出精确总数，下一行用次级文字分别展示输入和输出。空间有限时两个分项可分别换行；无回执时只显示未知状态。
- 页面明确展示“已上游确认的 token”及“没有 usage 回执的请求数”。无记录时显示确定空态；存储或统计读取不可用时显示暂不可用，不伪装为 0。该页面不触发外部模型或记忆服务调用。
- 所有统计路由均需已有 admin audience 会话；仅员工 audience Cookie（即使账号与管理员 ID 相同）不得读取。使用量页无写操作；所有管理 POST 继续校验精确 Origin。

## 生命周期与错误

```text
员工 principal + 已解析公开模型/协议
  → 上游请求已发出
  → 观察响应 usage（旁路，不改转发字节）
  → 唯一终态（success / failure / cancelled）
  → 聚合账本一次 UPSERT（tenant, UTC day, employee, public model, protocol）
  → 管理员页面按 UTC range 读取投影
```

- 运行中的网关由独立后台线程顺序执行账本读写，锁等待与聚合查询均在该线程完成。请求发出前最后一次检查同时复验员工与连接状态。对于已转发请求，等待完整响应发送、失败或连接断开后统一结算。账本写入失败由固定服务端日志记录，日志只标识故障类别。
- 每个请求只有单个结算点；重复终态事件不应重复增加请求数。SSE 观察器需在自然流结束后交付解析结果给结算点，取消/异常也由同一个结算守卫完成一次结算。
- 关闭网关时先停止接收新连接，沿用既有排空期限让在途请求结束，断开剩余连接后等待模型处理器完成结算，再关闭使用量账本并释放网关所有权。数据在每个聚合 UPSERT 事务成功后持久化。

## 验收

- 两个员工在同一模型及多个模型上的请求分开统计；tenant 之间完全隔离；按员工筛选只显示该员工。
- 覆盖 JSON 成功 usage、SSE 成功 usage、无 usage、畸形/未知 usage、HTTP 失败、流中断、客户端取消、耗时、不同协议（含未支持协议只记请求、Anthropic 输入含读/建缓存各一次、Gemini 不推算输出）及 UTC 跨日分桶。返回客户端的响应字节与上游一致。
- SSE 的 `event: error` 和 `event: response.failed` 单凭事件名即可确定失败。超大事件跨块时，忽略同一事件后续的所有 `data` 行。即使空行的 CRLF 分布在两个块中，也应从边界后的下一条事件恢复统计。
- 覆盖 7d/30d/all 边界、全历史摘要不随范围变化、无数据态、员工删除后保留、网关重启后仍可读、重复结算不双计。
- 浏览器验收核对 7/30 天图表补零、全历史聚合柱仍合计到窗口请求数、结果和模型排行与现有报表一致。切换员工和范围会更新三个图表，空结果不显示图表，桌面与 390px 窄屏下适配明暗主题且无横向溢出。
- 员工 Cookie 和未登录请求不可读取管理员统计；同员工 ID 的 admin 与 employee audience 会话不互通。
- HTML、账本及日志不包含 prompt、完整响应、端点地址、API Key、Cookie 或原始 usage JSON；窄屏及明暗主题无横向溢出。

## 与 CLI Usage Observability 的关系

[`apps/zcode-cli/docs/design/v2/usage-observability.md`](../../apps/zcode-cli/docs/design/v2/usage-observability.md) 描述 CLI 本地 `model_usage` 等事实，可参考 token 名称和不重复累加 cache/reasoning 的规则，但其数据库没有网关 tenant/employee 归属，不能作为本规格事实源。
