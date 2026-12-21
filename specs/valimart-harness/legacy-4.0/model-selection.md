# 模型发现选择、紧凑表格与统一容量默认值

生效：2026-11-30；替代管理页拉取即写入与分离模型列表/参数的交互。

## 产品与状态

- 点击「拉取模型」打开应用内模态框，异步展示上游全部可发现模型（可搜索）。未加入的模型默认不勾选；已加入的模型标明并禁用，不重复加入。支持勾选、选中当前搜索结果、清空本次选择；只有点击确认才加入勾选项，取消、Escape、发现失败均不修改数据库。关闭重开/切换端点取消旧请求，旧响应不能污染新弹框。
- 已加入模型与逐模型参数合并为一张紧凑表格：模型 ID、上下文、最大输出、思考配置、操作。可手动添加 ID，按行保存参数与移除。移除不遗留可见幽灵行；不会删除其他模型。
- 新登记的正式管理端点初始模型列表为 []（明确未选），不因空数组发布整个上游。旧 null 仍代表历史自动发现，先明确显示其模式，不默默改变部署。
- 「统一默认容量」为当前企业所有端点/模型共用，SQLite defaultModelStore 是唯一所有者。分别设置 contextWindow/maxOutputTokens：空白或 0 表示不覆盖，使用该模型元数据；正整数为统一覆盖。逐模型覆盖优先于统一默认，统一默认优先于上游元数据，元数据仍缺失时保留客户端 32768/4096 后备。明确的上下文与输出都设置时，输出不可大于上下文；最终已知上下文时输出不超过窗口。
- 逐模型上下文/输出也允许 0 表示移除该字段覆盖；思考协议、等级声明和 default 不发参数保持。逐行保存也必须校验表单 revision，在同一数据库写事务内复核版本并写入，过期返回 409；不覆盖另一页面的新配置。
- 自定义请求头可能包含任意名称的凭据，一律不在 HTML 回显值。已有请求头以已保存项数提示；留空或省略保留，非空输入整体替换，clearHeaders=on 显式清空（优先于输入）。首次配置换址时沿用源端点的请求头，失败整步回滚。

## 管理接口（同源、管理员、配置已完成）

- POST `/admin/settings/endpoints/discover`，urlencoded `endpoint`：只读发现。返回 JSON `{endpoint,revision,models:[{id}]}`；models 是原始 ID（无 Key/headers）。请求前获取端点数据库 revision，发现完成后验证会话与同一 revision；旧配置返回 409。错误只返回固定可呈现消息，不回显远端密钥。
- POST `/admin/settings/endpoints`：现有 mode=model；`action=add-selected-models` 提交 endpoint、revision、重复 `selectedModel`，只把这些 ID 合并到列表。无 selection 为无操作；通过 revision 原子条件更新防止覆盖后来修改。服务端验证 ID 长度/字符/数量。
- `action=remove-model` 提交 endpoint、rawId、revision，原子写入保留项；当前 null 模式必须先固定为明确列表，不用 null 代替空。
- `action=save-model-defaults` 提交 contextWindow/maxOutputTokens，空白/0 清除统一覆盖；其他编辑不改变默认值。
- UI 只在同源外部脚本执行，CSP 沿用 script-src self，connect-src 调整为 self 以允许管理员发现接口；员工策略不变。发现接口仍需 Origin 校验，凭据不进 HTML/JSON。

```text
模态框 → 管理鉴权 → registry快照 → 上游目录（无写入） → 会话/revision复核 → 列表
用户确认 → 管理鉴权 → 验证选项 → 条件UPDATE列表 WHERE revision → 刷新目录
取消/错误 → 不写入；旧请求 → AbortController + 弹框代次校验 → 丢弃
统一默认表单 → defaultModelStore → catalog有效容量 → 已有客户端模型目录/请求限制
```

## 验证

先补 gateway/CLI 回归：发现无写、勾选子集与保留已有、取消等价无提交、空数组不全量、旧 revision/删除重建拒绝、错误/匿名/Origin边界；统一默认跨模型、逐模型优先、0/空移除、重启保留、默认值不影响模型ID选择。真实 Chromium 验证打开/搜索/选择/取消/确认、键盘焦点与错误恢复、单表格和明暗窄屏；root typecheck/lint/schema/architecture。不操作真实端点或真实模型凭据。
