# 公司盘集成设置

生效：2026-11-30。设计遵循根 DESIGN.md「惠利玛工作区 · Less is more」和现有设置导航。

## 入口与所有者

- 桌面侧栏账户菜单的公司盘入口打开当前主窗口设置 `company` 分区；设置内再次点击仍留在该分区，不调用 OpenCompanyWorkspace，不新增窗口或 iframe。
- 设置基础导航提供公司盘，Web / 手机远控不显示本机公司连接设置。
- 公司设置直接展示当前员工名称、账号、岗位以及网关地址和连接状态。只保存页面投影，员工会话、凭据和网关配置由 main 平台适配器持有。
- 记忆、技能、MCP 为已有设置分区的入口，使用同一设置导航意图，不另建资源副本或远程页面。
- 桌面记忆设置直接展示公司 KRouter 面板，不保留旧工作区记忆开关。初次打开默认个人范围并立即显示 overview；切换个人/岗位/公司会重新读取概览。显式召回展示内容；个人写入成功后刷新概览；岗位与公司没有个人便笺编辑框。

## 连接操作契约

现有 `getCompanyEmployee()` 返回员工投影；以下平台方法由主进程接入，renderer 不直接请求网关，也不存储 Cookie/密码：

```ts
getCompanyGatewayStatus?(): Promise<{ origin: string | null; state: 'signed-in' | 'signed-out' | 'unavailable' }>;
signInCompany?(account: string, password: string): Promise<boolean>;
signOutCompany?(): Promise<boolean>;
```

- 登录、退出入口直接在设置中展示。未提供平台能力时显示明确不可用提示，不能退回弹框。
- 表单提交期间禁止重复操作；错误原位显示。成功后重读连接及员工投影；登录密码不持久化，提交结束即清空。
- 网关地址为只读部署配置，不支持 renderer 任意 URL 修改或直接 fetch。登录/退出成功后发送无敏感数据的 `huilima:employee-changed` 事件，侧栏重新读取员工投影。
- 平台切换或页面卸载后，旧请求不能覆盖新页面状态。

```mermaid
sequenceDiagram
  participant UI as 公司设置
  participant Main as 平台员工会话
  participant Gateway as 公司网关
  UI->>Main: 读取连接与员工
  Main->>Gateway: 使用 main 持有的凭据
  Gateway-->>UI: 经平台返回只读投影
  UI->>Main: 登录 / 退出
  Main-->>UI: 操作完成或错误
  UI->>Main: 重读连接与员工
```

## 验收

`packages/desktop/test/e2e/company/employee-memory.test.ts` 覆盖：

1. 原手机机器人入口保留。
2. 公司盘菜单进入设置 company，同一主窗口；未登录原位登录，错误凭据原位报错，正确凭据显示员工。
3. 打开记忆默认个人 overview；切换岗位 overview，召回 `Seal the day from the log file`；岗位/公司只读。
4. 切回个人写入便笺并确认成功及 overview 刷新。
5. 公司设置能进入现有技能、MCP 分区；返回公司设置退出，清除员工投影且保留单窗口。

验证状态：用例先于实现维护，运行证据由本轮最终报告记录，未运行不标为通过。

补充回归：`huilima-employee-isolation-smoke.mjs` 使用真实 Electron Cookie，挂起 A 的个人记忆请求，退出后登录 B 再放行旧响应，原调用必须返回 null。主进程按 Cookie epoch 取消员工请求；renderer 员工变更事件清空旧投影和草稿。
