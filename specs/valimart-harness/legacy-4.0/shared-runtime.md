# 公司共享 skill 与 MCP 的 Agent 运行时

## 行为与边界

网关 `/desk/share-config` 已有 URL MCP（sse/http/streamableHttp）与 `{name,content}` skill。员工登录后，会话 Agent 必须发现、读取共享 skill，并通过现有 MCP 运行时发现和调用共享工具。公司配置仅为内存覆盖层，保留本地 user/project/plugin 配置及启用开关，不写入本地配置、插件安装目录或 skill 文件。共享名称带登录作用域；同名本地条目继续可用。共享读取仅精确匹配快照中的 name/qualifiedName/path，不占用 company- 前缀；其他请求委托本地 SkillPort。旧共享引用仅在本地目录确实精确匹配 name/qualifiedName/path 时允许本地读取。普通非公司 CLI 不发起共享配置网络请求。

## 所有者与接口

- 网关拥有共享配置和员工身份；主进程 Employee Session 拥有 Cookie。
- 复用 company model relay 的可信回环能力承载共享配置和 URL MCP 代理，不增加 IPC/preload/UI 接口。
- 主进程共享 relay 拥有登录 epoch、当前员工与 MCP 目的地址。员工身份变更、网关解绑或退出使旧 epoch 失效，并取消在途请求；同一员工会话续期保留 epoch。每次 MCP 请求重新验证 `/desk/me` 和共享配置。回环凭据不转发远端，MCP 请求不携带员工 Cookie；不接受任意目的地址、URL 凭据、跨源 SSE endpoint 或重定向。
- CLI 进程拥有共享配置源，以既有父进程 relay binding 建立。首次加载、每次用户执行边界及共享 skill 正文读取时刷新；空闲时有界轮询用于撤回。并发刷新合并，失败清空共享快照，关闭后旧异步结果不得复活。
- 既有 SkillPort 合并本地目录与远端内存 skill，复用 SkillPort 元数据和正文协议，兼容普通 Markdown 与 SKILL.md 正文。
- 既有动态 MCP configuration source 合并本地配置与 relay URL，订阅共享源更新；现有连接池负责发现、调用和移除连接。HTTP/streamableHttp 使用 http transport；SSE endpoint 仅映射服务端实际发出的同源地址。

```mermaid
sequenceDiagram
  participant G as 网关
  participant M as 员工 Session / relay
  participant S as CLI 共享源
  participant A as SkillPort / MCP 配置源
  S->>M: 回环 capability + 共享配置请求
  M->>G: 当前 Cookie 的 me + share-config
  G-->>M: 身份与配置
  M-->>S: 登录作用域 + skill 正文 + MCP 回环 URL
  S-->>A: 内存快照（本地配置保留）
  A->>M: MCP initialize / tools/list / tools/call
  M->>G: 每次验证当前员工与配置
  Note over M: 退出 / 员工身份变更 / 网关切换：撤销旧作用域并取消请求
  S-->>A: 无登录或刷新失败：移除共享条目
```

桌面与手机复用原有 host/session/CLI owner，不另建 Agent 或远控 host。历史对话中已经加载的文本遵循既有历史保留策略；撤回指停止新的共享 skill 读取、目录投影、MCP 调用和在途结果交付，不抹除历史。

## 验收

1. 真实 relay 配置进入 Agent SkillPort；模型可按限定名称读取 skill 正文。
2. URL MCP 经现有 adapter 完成 initialize、tools/list、tools/call；sse/http/streamableHttp 均覆盖，保留 MCP session/version 头。
3. 本地 skill/MCP 与同名公司条目并存，本地磁盘配置字节不变。
4. 员工或网关切换后名称/引用隔离；退出后旧 skill 引用与 MCP URL 不可使用，共享源清空且保留本地条目。
5. 员工身份在配置读取或 MCP streaming 期间改变，旧结果不能重新发布；拒绝未知/移除 server、stdio、URL 凭据、重定向、跨源 SSE endpoint、超限输入。
6. CLI 关闭轮询、订阅和在途请求；非公司 CLI 不启用共享源。

## 集成点

`model-relay.ts` 复用已鉴权请求和 bind/stop 生命周期，无需 `index.ts` wiring。协议入口创建进程级共享源并传入 `createZCodeApp`；App 的 skill/MCP 动态源及用户执行边界使用同一共享源。
