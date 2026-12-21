# 客户端记忆面板

客户端打开个人、岗位或公司记忆范围时，直接读取该范围在 KRouter 中的真实主题概览；输入查询后继续使用已有召回。网关不生成摘要、不拼接假记忆，不读取其他范围作为替代。

## 网关契约

- `GET /desk/memory?scope=personal`：使用员工 session cookie 鉴权，200 JSON 为 `{ "scope": "personal", "overview": "<KRouter 真实主题索引>" }`。
- `scope` 支持 `personal`、`role`、`company`；缺省为 `personal`，显式非法值返回 400。未提供 `query`、空字符串或纯空白均读取 overview。
- 非空 `query` 保留现有 recall 响应 `{scope, refused, page, how, confidence}`；最长 2048 字符。`POST /desk/memory/note` 保留既有写入与权限契约。
- 无有效员工 session 返回 401；KRouter 不可用、topics 工具未启用或响应非法时返回 503 与固定中文错误，不泄漏上游异常。合法空 bank 返回真实的 `topics: 0 in 0 groups`，而非服务故障。
- overview 为 KRouter `krouter_topics` 的文本输出，包含已索引主题名称、相对页面及上游分组/数量提示。大量主题时保留 KRouter 自身的分组与截断规则；这是主题索引，不承诺逐页全文或尚未进入主题索引的原始笔记。
- 内嵌 KRouter 子进程固定设置 `KROUTER_TOPICS=1`。外部 KRouter 部署须同样启用此变量，未启用时 fail closed，不用 recall 猜测概览。

## 身份与响应边界

员工、租户、岗位、bank 及 token 只从网关 session、目录和服务端配置推导；请求中的 employeeId、roleId、tenantId、bank、路径或凭据均不能改变读取目标。overview 沿用 recall 的 bank URL、员工 token、MCP 初始化、响应大小限制与 15 秒 deadline。返回值只含 `scope` 和 `overview`；不含 bank、服务端绝对路径、token、undo 命令或调试回执。概览中的绝对路径与凭据信息须隐藏；上游错误始终固定化。

```mermaid
sequenceDiagram
  participant UI as 客户端
  participant G as 网关
  participant D as 员工目录
  participant K as KRouter
  UI->>G: GET /desk/memory?scope=personal（空 query）
  G->>D: session(cookie)
  D-->>G: 当前员工/岗位/租户
  G->>K: 当前员工 token + 派生 bank，初始化 MCP
  G->>K: tools/list，krouter_topics({})
  alt 客户端在回执前断开
    UI--xG: 关闭请求
    G--xK: 取消本次请求的上游 HTTP 操作
  else 请求正常
    K-->>G: 真实主题索引
    G-->>UI: 200 {scope, overview}（过滤路径/凭据）
  end
```

网关不缓存 overview，也不创建额外记忆状态。renderer 拥有当前选择范围，处理 scope 切换时过期请求的显示顺序；每次请求由服务端 session 独立决定权限。

网关按单次 HTTP 响应的生命周期持有取消信号。记忆概览、非空召回与便笺写入均保留 15 秒上限，客户端提前断开时立即取消本次上游请求并丢弃晚到结果，其他请求和共享引擎继续工作。取消无法撤销已经提交的便笺，回执未确认时不自动重试或重放。

## 验收

使用本机 HTTP 测试服务挂起 KRouter 响应，依次中止概览、召回及便笺请求。确认上游连接随客户端断开，未发生重复发送，网关仍可响应健康检查。

使用真实内嵌 Python / KRouter 运行时，经真实 HTTP 员工登录验证：三个 scope 的真实索引、空 bank、同岗位共享、个人/跨租户隔离、伪造身份参数无效、未登录及退出后的 401、非法 scope、空白 query、非空 recall 兼容、写入权限、错误脱敏，以及内嵌重启后索引仍可读取。额外协议测试覆盖外部 topics 未启用、错误/非法响应与路径/凭据过滤，不用假 overview 代替真实 Python 验收。
