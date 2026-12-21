# 公司盘记忆适配器

使用固定 gitlink 的 KRouter HTTP bank 服务和原生 JS SDK，不实现另一个记忆引擎。每个公司、岗位、个人各是独立 bank。Gateway 从**已验证的员工会话**构造 `tenantId`、`roleId`、`employeeId` 和 `writableScopes`，而不是反序列化客户端提交的身份。客户端只选择 `company` / `role` / `personal`。`bankFor` 也是部署时创建 bank 名的入口；`--users` 的个人 token 只能访问分配的 banks，服务端审计保留员工身份。KRouter 凭据只由网关凭据库提供。HTTP 明文只允许 loopback，其他部署用 TLS。

验证：`node --test company/gateway/memory/memory.test.mjs`。Windows 如有需要设置 `KROUTER_PYTHON` 指向实际 Python 解释器。测试启动真实 KRouter，使用一次性 vault 和 token，不连接任何公司服务。网关的登录与凭据库接线需单独验收。

## 自动记忆桥接

`automatic.mjs` 与 SQLite 持有接收、幂等、待办、配置和重试状态。客户端每个真实用户轮次通过 Electron 身份 relay 召回个人、岗位、公司 bank；仅将有界来源片段作为非可信参考交给当前聊天模型。会话记录、提炼、查询学习与维护只写由网关身份解析得到的个人 vault，不接受客户端 bank 路径，不读取宿主模型密钥或已登录 CLI。

`krouter-worker.mjs` 启动有界的包内 Python 任务，使用固定 gitlink 的原生 KRouter 管线：

```js
const worker = createKRouterWorker({ pythonBinary, model: createMemoryTextModel(catalog) });
await worker.record({ vault, sessionID: sourceID, turns, signal });
await worker.distill({ vault, sessionID: sourceID, turns, digest, signal });
await worker.recordRecall({ vault, sessionID, turnID, query, refused, confidence, page, signal });
await worker.maintain({ vault, signal });
```

`sourceID` 由租户、员工、会话与 chunk 序号确定。每个 chunk 最多 40 轮，按 turnID 重试去重；相同 ID 不同正文拒绝。原文通过 `import_sessions.render` 写为 imported；模型提炼只生成 provisional 候选，保留来源哈希和轮次回执，不把助手建议自动认定为用户决定。

提炼 digest 固定为 `{decisions, preferences, corrections, lessons}`，合计最多 20 条，每条最多 300 字符。网关记忆提炼与整理模型（未选择时跟随默认聊天模型）通过现有注册表访问已配置兼容端点；主题整理、答案卡与再整理使用同一受限模型适配器，不能进入 KRouter 的宿主 CLI 自动发现通道。模型不可用时保留原始记录和待办并报告可重试状态。

维护调用上游索引刷新、主题整理、答案卡、潜意识编译及 reconsolidation。初次缺少主题清单时补充个人候选主题；人工维护的主题清单保持原样。查询学习只接收自动记录已开启、个人可写且没有排除的会话，使用个人 vault 内 `.automatic-memory/state/queries.jsonl`，不会把岗位/公司召回日志写入个人库。

`#不记` / `#no-memory` 在客户端只发送固定停记通知，不转发该轮正文。网关排除后续采集和提炼，取消该会话在途任务；此前正常接收的记录保留。停记不是历史删除命令。

## KRouter v3 检索增强

`krouter-extras.mjs` 是安装任务和开关唯一 owner。依赖、模型与缓存保存到当前 gateway home 的 `memory/extras/`。默认没有本地增强模型时使用关键词检索；管理页可安装、取消、开关语义/重排或重建索引。首次安装需要下载约 600 MB 模型以及 wheel 依赖。

Python 启动采用隔离模式和 UTF-8。依赖安装只接收预编译 wheel，完成后退出；网关随后用干净解释器下载/校验模型并建立索引，避免 pip 导入拦截器污染。两阶段共用取消状态与总超时；关闭网关不会留下下一阶段任务。MCP 子进程沿用包内解释器与私有依赖路径，保留 Windows asyncio 所需的 Popen 类契约。

## 验证与打包

```powershell
$env:KROUTER_PYTHON = '<网关目录>/python/python.exe'
node --test company/gateway/memory/*.test.mjs
node company/gateway/test/automatic-memory-browser-smoke.mjs
.\node_modules\.bin\electron.cmd company/gateway/test/desktop-automatic-memory-smoke.mjs
node company/gateway/package-windows.mjs --output=<临时目录> --python=<嵌入式Python目录>
```

完整权限、状态及时序契约见 `specs/huilima/automatic-memory.md`。界面与交付验收结果见 `docs/huilima/DELIVERY-2026-12-01.md`。
