import { renderAutomaticMemory } from "./memory/automatic-page.mjs";
import { MODEL_PROTOCOLS } from "./models.mjs";
import { e } from "./portal.mjs";
import { renderEndpointModels, renderModelCapacityDefaults } from "./model-management.mjs";
import { renderSkillManagement, renderMcpManagement } from "./share-management.mjs";
import { renderUsageOverview, renderUsagePage, usageDirectoryCell } from "./usage-page.mjs";
export { adminStylesheet } from "./admin-styles.mjs";

const petal = "/desk/valimart-petal.png";
const steps = [
  ["setup-account", "设置账号"],
  ["services", "配置服务"],
  ["review", "确认启用"],
];
const navigation = {
  overview: {
    path: "/admin/",
    label: "概览",
    icon: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  },
  usage: { path: "/admin/usage", label: "使用量", icon: "M3 3v18h18M8 16v-6m5 6V5m5 11v-3" },
  employees: {
    path: "/admin/employees",
    label: "员工管理",
    icon: "M2 20v-2a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v2M5 7a4 4 0 1 0 8 0 4 4 0 1 0-8 0M17 4a3 3 0 0 1 0 6m1 4a4 4 0 0 1 4 4v2",
  },
  endpoints: {
    path: "/admin/settings/endpoints",
    label: "模型服务",
    icon: "M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5m-9 5v10",
  },
  models: {
    path: "/admin/settings/models",
    label: "模型管理",
    icon: "m12 2 10 5-10 5L2 7zM2 12l10 5 10-5M2 17l10 5 10-5",
  },
  memory: {
    path: "/admin/settings/memory",
    label: "工作记忆",
    icon: "M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0v12a8 3 0 0 0 16 0V6M4 12a8 3 0 0 0 16 0",
  },
  tasks: {
    path: "/admin/settings/tasks",
    label: "禅道任务",
    icon: "M9 5H4v16h16V5h-5M9 3h6v4H9zM8 14l3 3 5-6",
  },
  skills: {
    path: "/admin/settings/skills",
    label: "共享技能",
    icon: "M5 18V5a2 2 0 0 1 2-2h12v18H7a2 2 0 0 1 0-4h12M9 7h6M9 11h4",
  },
  mcp: {
    path: "/admin/settings/mcp",
    label: "MCP 服务器",
    icon: "M3 3h18v7H3zM3 14h18v7H3zM7 6.5h.1M7 17.5h.1",
  },
};

function icon(path) {
  return `<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;
}

function sidebar(view, { wizard, hasSubscriptions }) {
  const signedIn = view === "review" || Object.hasOwn(navigation, view);
  let menu = "";
  if (view === "setup-account" || view === "review" || (view === "services" && wizard)) {
    const items = steps.map(
      ([step, label]) => `<li${view === step ? ' aria-current="step"' : ""}>${label}</li>`,
    );
    menu = `<div class="progress"><p id="steps-label">首次配置</p><ol aria-labelledby="steps-label">${items.join("")}</ol></div>`;
  } else if (signedIn) {
    const items = Object.entries(navigation)
      .filter(([page]) => page !== "models" || hasSubscriptions)
      .map(
        ([page, item]) =>
          `${page === "endpoints" ? '<span class="nav-group">服务设置</span>' : ""}<a href="${item.path}"${view === page ? ' aria-current="page"' : ""}>${icon(item.icon)}${item.label}</a>`,
      );
    menu = `<nav class="navigation" aria-label="管理导航">${items.join("")}</nav>`;
  }
  return `<aside class="sidebar" aria-label="网关管理台">
    <a class="brand" href="/admin/"><img src="${petal}" alt="" width="24" height="24">惠利玛管理台</a>
    ${menu}
    <div class="sidebar-footer"><a href="/desk/">员工入口</a>
      ${signedIn ? '<form method="post" action="/admin/logout"><button class="text-button" type="submit">退出登录</button></form>' : ""}
    </div>
  </aside>`;
}

function setupAccount({ adminId }) {
  return `<form class="fields" method="post" action="/admin/setup/account">
    <label>管理员账号<input readonly autocomplete="username" value="${e(adminId ?? "")}"></label>
    <p class="hint">第一个完成创建的管理员账号将成为网关管理员。请确认你在受信任的网络中操作。</p>
    <label>新密码（至少 12 个字符）<input type="password" name="password" required minlength="12" maxlength="512" autocomplete="new-password"></label>
    <label>确认密码<input type="password" name="confirm" required minlength="12" maxlength="512" autocomplete="new-password"></label>
    <button type="submit">创建账号并继续</button>
  </form>`;
}

function login({ adminId }) {
  return `<form class="fields" method="post" action="/admin/login">
    <label>管理员账号<input name="account" required maxlength="100" autocomplete="username" value="${e(adminId ?? "")}"></label>
    <label>密码<input type="password" name="password" required maxlength="512" autocomplete="current-password"></label>
    <button type="submit">登录管理台</button>
  </form>`;
}

const modelFields = (action) =>
  `<input type="hidden" name="mode" value="model"><input type="hidden" name="action" value="${action}">`;
const endpointKey = (endpoint) => `<input type="hidden" name="endpoint" value="${e(endpoint)}">`;

function endpointFields(entry, optional = false) {
  const address =
    entry && !optional
      ? endpointKey(entry.endpoint)
      : `<label class="field">端点根地址${optional ? "（可选）" : ""}<input type="url" name="endpoint" maxlength="512" value="${e(entry?.address ?? "")}"${optional ? "" : " required"} spellcheck="false" placeholder="https://models.example.org/v1"><small>支持兼容服务的 API 根地址，自动处理 /v1 后缀。</small></label>`;
  const labels = {
    "chat-completions": "Chat Completions",
    responses: "Responses",
    messages: "Messages",
    images: "Images",
  };
  const protocols = [...MODEL_PROTOCOLS].map(
    (p) =>
      `<label><input type="checkbox" name="protocol-${e(p)}" value="on"${entry?.protocols.includes(p) ? " checked" : ""}><span>${labels[p]}</span></label>`,
  );
  return `${address}<label class="field">API Key<input type="password" name="apiKey" maxlength="2048" autocomplete="new-password" spellcheck="false" placeholder="${entry?.apiKey ? "已保存 · 留空保留现有密钥" : "可选 · 输入服务密钥"}"><small>仅保存在网关，不向员工下发，也不在页面回显。</small></label>
    ${entry?.apiKey ? '<label class="check-field"><input type="checkbox" name="clearApiKey" value="on"><span>清除已保存的 API Key</span></label>' : ""}
    <fieldset><legend>兼容协议 <span class="hint">至少选择一项</span></legend><div class="protocols">${protocols.join("")}</div></fieldset>
    <div><label class="check-field"><input type="checkbox" name="supportsWebSocket"${entry?.supportsWebSocket ? " checked" : ""}>支持 WebSocket</label><small>需勾选 Responses。沿用当前端点地址、API Key 和自定义请求头。</small></div>
    ${optional || !entry ? `<label class="field">模型列表<textarea name="models" rows="3" spellcheck="false" placeholder="每行一个模型 ID">${e(Array.isArray(entry?.models) ? entry.models.join("\n") : "")}</textarea><small>可稍后拉取或手填。只提供生图接口的端点可直接填入生图模型 ID。</small></label>` : ""}<div class="form-grid">
    <label class="field">自定义请求头<textarea name="headers" rows="3" autocomplete="off" spellcheck="false" placeholder="${Object.keys(entry?.headers ?? {}).length ? "已保存 · 留空保留现有请求头" : "X-Custom-Header: value"}"></textarea><small>每行「名称: 值」。留空保留已有配置；输入后整体替换。${Object.keys(entry?.headers ?? {}).length ? `已保存 ${Object.keys(entry.headers).length} 项，值不回显。` : ""}</small></label>
    ${Object.keys(entry?.headers ?? {}).length ? '<label class="check-field"><input type="checkbox" name="clearHeaders" value="on"><span>清除已保存的请求头</span></label>' : ""}</div>`;
}

function endpointLabel(entry) {
  return `<code>${e(entry.endpoint)}</code> <span class="state">${entry.enabled ? "已启用" : "已停用"}</span>${entry.supportsWebSocket ? ' <span class="badge">WebSocket</span>' : ""}`;
}

function endpointList(endpoints) {
  if (!endpoints.length) return "";
  return `<ul class="entries">${endpoints.map((entry) => `<li>${endpointLabel(entry)}<small>${e(entry.protocols.join(" · "))}</small></li>`).join("")}</ul>`;
}

const endpointRoute = "/admin/settings/endpoints";
function endpointManager(endpoints, catalog, revisions = {}) {
  const rows = endpoints.map(
    (entry) => `<li class="service-card endpoint-card">
    <div class="section-header"><h3>${endpointLabel(entry)}</h3><div class="actions">
      <form method="post" action="${endpointRoute}">${modelFields("toggle-endpoint")}${endpointKey(entry.endpoint)}<input type="hidden" name="enabled" value="${entry.enabled ? "0" : "1"}"><button class="secondary" type="submit">${entry.enabled ? "停用端点" : "启用端点"}</button></form>
      <form method="post" action="${endpointRoute}">${modelFields("delete-endpoint")}${endpointKey(entry.endpoint)}<button class="danger" type="submit">删除端点</button></form>
    </div></div>
    <details class="connection-settings"><summary>连接设置</summary><form class="fields" method="post" action="${endpointRoute}">${modelFields("save-endpoint")}${endpointFields(entry)}<div class="form-actions"><button type="submit">保存端点</button></div></form></details>
    ${renderEndpointModels(entry, catalog, revisions[entry.endpoint] ?? "")}</li>`,
  );
  return `<section><div class="section-header"><h2>端点连接</h2><span class="hint">${endpoints.length} 个端点</span></div>
    ${rows.length ? `<ul class="resource-list">${rows.join("")}</ul>` : '<p class="hint">尚未登记端点。</p>'}
    <details class="service-card add-resource"${rows.length ? "" : " open"}><summary>添加端点</summary><form class="fields" method="post" action="${endpointRoute}">
      ${modelFields("save-endpoint")}${endpointFields()}<div class="form-actions"><button type="submit">添加端点</button></div></form></details></section>`;
}

function defaultModel({ models = [], default: current, unavailable } = {}) {
  const options = models
    .filter((m) => m.protocol !== "images")
    .map(
      (m) =>
        `<option value="${e(m.id)}"${m.id === current ? " selected" : ""}>${e([m.name, m.id !== m.name && m.id, m.protocol].filter(Boolean).join(" · "))}</option>`,
    );
  return `<section><h2>默认模型</h2>${unavailable ? '<p class="hint" role="status">部分模型服务暂不可用，已保存的配置不受影响。</p>' : ""}
    <form class="fields" method="post" action="${endpointRoute}"><input type="hidden" name="mode" value="model">
    ${options.length ? `<label class="field">默认对话模型<select name="model" required><option value="" disabled${current ? "" : " selected"}>请选择模型</option>${options.join("")}</select></label>` : '<p class="hint">暂无可选的对话模型。</p>'}
    <div class="form-actions">${options.length ? '<button type="submit" name="action" value="set-default">保存默认模型</button>' : ""}<button class="secondary" type="submit" name="action" value="clear-default" formnovalidate>清除默认模型</button></div></form></section>
    <details class="service-card context-help"><summary>上下文用量如何计算？</summary><p class="hint">窗口上限优先使用管理员为模型设置的值，其次使用企业统一默认值（空白或 0 不覆盖），再读取上游目录的 context_window，未提供时使用 32,768 tokens；默认最大输出为 4,096 tokens。用量主要取最近一次主会话请求的输入 + 输出 token，而非历次请求累加；缺少 usage 时按消息内容估算。系统指令、消息和工具内容占用窗口。默认 32K / 4K 配置约在 15,672 tokens 进入自动压缩判断，圆环百分比仍以完整窗口计算，不代表距离压缩的百分比。</p></details>`;
}

const memoryStatus = (enabled) => (enabled ? "已接入" : "未接入");

function channelStatus({ taskAvailable, channel }) {
  if (taskAvailable === false) return channel === "zentao" ? "禅道（服务未接入）" : "未接入";
  return channel === "zentao" ? "禅道" : "已关闭";
}

function memoryService(data) {
  return `<p class="page-description">KRouter 为员工提供个人、岗位与公司三级记忆；内容直接在客户端设置中查看。</p>
    <section class="service-card"><h2>服务连接</h2><dl class="facts"><div><dt>工作记忆</dt><dd>${memoryStatus(data.memoryEnabled)}</dd></div><div><dt>运行方式</dt><dd>默认内嵌 KRouter + Python</dd></div></dl><p class="hint">内嵌模式无需另行安装 Python 或部署 KRouter。若部署时设置了 HUILIMA_KROUTER_ORIGIN，则使用指定的外部服务；此页不重复保存部署级配置。</p></section>
    ${renderAutomaticMemory(data.memoryAutomation, data.memoryExtras, data.memoryCatalog)}<section><h2>记忆作用域</h2><ul class="scope-list"><li><strong>个人</strong><span>每位员工独立，支持搜索和便笺写入。</span></li><li><strong>岗位</strong><span>按员工岗位共享，员工端只读。</span></li><li><strong>公司</strong><span>企业公共记忆，员工端只读。</span></li></ul><p class="hint">概览读取 KRouter 主题索引，不等于所有原始便笺全文。外部 KRouter 需启用 KROUTER_TOPICS=1。</p></section>`;
}

function databaseTaskConnection(config, open) {
  const db = config?.database;
  const field = (name, label, value, attributes = "") =>
    `<label class="field">${label}<input name="${name}" value="${e(value ?? "")}" ${attributes}></label>`;
  return `<details${open ? " open" : ""}><summary>MySQL / MariaDB 数据库</summary>
    <form class="fields task-connection" method="post" action="/admin/settings/tasks">
    <input type="hidden" name="mode" value="zentao-database">
    <div class="task-field-grid">
    ${field("dbHost", "数据库主机", db?.host, 'required maxlength="253" placeholder="127.0.0.1"')}
    ${field("dbPort", "端口", db?.port ?? 3306, 'type="number" required min="1" max="65535"')}
    ${field("dbName", "数据库名", db?.database, 'required maxlength="64"')}
    ${field("dbPrefix", "表前缀", db?.prefix ?? "zt_", 'maxlength="40"')}
    ${field("dbUser", "数据库用户", db?.user, 'required maxlength="64" autocomplete="off"')}
    ${field("dbPassword", "数据库密码", "", `type="password" maxlength="1024" autocomplete="new-password"${db ? ' placeholder="同一连接留空保留"' : " required"}`)}
    </div>
    <details class="task-advanced"${db && !config.base ? " open" : ""}><summary>连接与任务操作</summary><div class="task-connection fields">
    <label class="check-field"><input type="checkbox" name="dbTls"${db?.tls ? " checked" : ""}>使用 TLS 加密数据库连接</label>
    <label class="field">数据库 CA（TLS 专用，可选 PEM）<textarea name="dbCa" rows="3" maxlength="12000" spellcheck="false">${e(db?.ca ?? "")}</textarea><small>勾选 TLS 时填写证书匹配的 DNS 主机名。关闭 TLS 时可直接填写数据库 IP 或主机名。</small></label>
    <label class="check-field"><input type="checkbox" name="dbWritable"${db?.writable ? " checked" : ""}>允许在公司盘修改本人任务的名称和优先级</label>
    <label class="check-field"><input type="checkbox" name="dbFinish"${db?.finish ? " checked" : ""}>允许完成本人独立任务并指派项目测试人员</label>
    <p class="hint">完成任务会登记工时并写入禅道历史。接收人须在网关登记为「测试」岗位，已映射禅道账号且属于该项目。</p>
    <div class="task-field-grid">
    ${field("base", "禅道 Web 根地址（可选）", db ? config.base : "", 'type="url" maxlength="512" placeholder="https://zentao.example.com/zentao"')}
    <label class="field">Web 路由类型<select name="webRequestType"><option value="PATH_INFO"${config?.webRequestType !== "GET" ? " selected" : ""}>PATH_INFO</option><option value="GET"${config?.webRequestType === "GET" ? " selected" : ""}>GET</option></select></label>
    </div><p class="hint">填写员工平时登录禅道的 HTTP 或 HTTPS 站点根地址，客户端就能从任务详情打开原页。</p></div></details>
    <div class="form-actions"><button type="submit">验证并保存数据库接入</button></div>
    </form></details>`;
}

function taskMappingPage(db, data) {
  if (!db) return "";
  const count = db.mappings ? db.mappings.split("\n").length : 0;
  const header = `<div class="task-map-heading"><h2>员工账号映射</h2><span class="badge">已映射 ${count} 人</span></div>`;
  if (!data) return `<section class="service-card" id="employee-mapping">${header}<a href="/admin/settings/tasks?mapping=1#employee-mapping">编辑员工映射</a></section>`;
  const saved = new Map(data.mappings.map(({ employeeId, account }) => [employeeId, account]));
  const rows = data.employees.map(({ employeeId, displayName }) => {
    const account = saved.get(employeeId) ?? "";
    const gone = account && !data.accounts.some((candidate) => candidate.account === account);
    const choices = data.accounts.map(({ account: value, realname }) =>
      `<option value="${e(value)}"${value === account ? " selected" : ""}>${e(realname && realname !== value ? `${realname} · ${value}` : value)}</option>`).join("");
    return `<label class="task-mapping-row"><span><strong>${e(displayName)}</strong><small>${e(employeeId)}</small></span><select name="mapping.${e(employeeId)}" aria-label="${e(employeeId)} 的禅道账号"><option value="">未映射</option>${gone ? `<option value="${e(account)}" selected>${e(account)}（不可用）</option>` : ""}${choices}</select></label>`;
  }).join("");
  return `<section class="service-card" id="employee-mapping">${header}<form class="fields task-connection" method="post" action="/admin/settings/tasks?mapping=1"><input type="hidden" name="mode" value="zentao-mappings"><input type="hidden" name="revision" value="${e(data.revision)}"><div class="task-mapping-list">${rows}</div><div class="form-actions"><button type="submit">保存员工映射</button></div></form></section>`;
}

function taskService(data) {
  const current = data.zentaoConfig;
  const zc = current?.database ? data.zentaoRestConfig : current;
  const form = data.zentaoManagedByEnv
    ? `<p class="hint">禅道接入由部署环境变量管理，此处只读。</p><dl class="facts"><div><dt>REST 地址</dt><dd><code>${e(zc?.base ?? "")}</code></dd></div><div><dt>Web 路由</dt><dd>${e(zc?.webRequestType ?? "PATH_INFO")}</dd></div></dl>`
    : `<form class="fields" method="post" action="/admin/settings/tasks"><input type="hidden" name="mode" value="zentao"><label class="field">禅道 REST 根地址<input type="url" name="base" maxlength="512" spellcheck="false" placeholder="https://zentao.example.com/api.php/v1" value="${e(zc?.base ?? "")}"><small>接入第三方已部署的禅道服务；不内置禅道服务器。</small></label><label class="field">Web 路由类型<select name="webRequestType"><option value="PATH_INFO"${zc?.webRequestType !== "GET" ? " selected" : ""}>PATH_INFO</option><option value="GET"${zc?.webRequestType === "GET" ? " selected" : ""}>GET</option></select></label><p class="hint">保存后立即生效。留空地址并保存可断开接入。指派提醒的数据库只读连接由部署者配置 HUILIMA_ZENTAO_DATABASE_FILE。</p><div class="form-actions"><button type="submit">保存禅道接入</button></div></form>`;
  const connections = data.zentaoManagedByEnv ? form :
    `<details${current?.database ? "" : " open"}><summary>REST API</summary>${form}</details>${databaseTaskConnection(current, current?.database || data.error)}`;
  return `<section class="service-card"><h2>禅道连接 <span class="badge">${data.taskAvailable ? current?.database ? "数据库" : "REST API" : "未接入"}</span></h2>${connections}</section>${taskMappingPage(current?.database, data.zentaoMappings)}<section><h2>任务渠道</h2>${data.taskAvailable ? `<form class="task-channel" method="post" action="/admin/settings/tasks"><input type="hidden" name="mode" value="channel"><label class="field">员工任务来源<select name="channel"><option value="off"${data.channel === "zentao" ? "" : " selected"}>关闭</option><option value="zentao"${data.channel === "zentao" ? " selected" : ""}>禅道</option></select></label><button type="submit">保存渠道</button></form>` : data.channel === "zentao" ? '<form method="post" action="/admin/settings/tasks"><input type="hidden" name="mode" value="channel"><input type="hidden" name="channel" value="off"><button class="secondary" type="submit">关闭禅道渠道</button></form>' : '<p class="hint">先保存禅道接入，再启用任务渠道。</p>'}</section>`;
}

function services(data) {
  const endpoints = data.endpoints ?? [];
  const owned = endpoints.find((entry) => entry.endpoint === data.wizardEndpoint?.endpoint);
  const editable = owned && { ...owned, address: data.wizardEndpoint.address };
  return `<form method="post" action="/admin/setup/services"><section><h2>模型端点</h2>${endpointList(endpoints.filter((entry) => entry !== owned))}<p class="hint">${owned ? "清空地址或跳过此步会移除本次向导添加的端点。" : "可添加一个端点，地址留空会保留现有设置。其他服务可在配置完成后独立管理。"}</p><div class="fields">${endpointFields(editable, true)}</div></section><section><h2>服务状态</h2><dl class="facts"><div><dt>工作记忆</dt><dd>${memoryStatus(data.memoryEnabled)}</dd></div><div><dt>任务服务</dt><dd>${channelStatus(data)}</dd></div></dl>${data.taskAvailable ? `<label class="field">任务渠道<select name="channel"><option value="off"${data.channel === "zentao" ? "" : " selected"}>关闭</option><option value="zentao"${data.channel === "zentao" ? " selected" : ""}>禅道</option></select></label>` : ""}</section><div class="actions"><button type="submit" name="intent" value="continue">继续</button><button class="secondary" type="submit" name="intent" value="skip" formnovalidate>跳过此步</button></div></form>`;
}

function gatewayFacts(data) {
  return `<dl class="facts">
    <div><dt>管理员账号</dt><dd><code>${e(data.adminId ?? "")}</code></dd></div>
    <div><dt>模型端点</dt><dd>${e(data.endpointCount ?? data.endpoints?.length ?? 0)} 个</dd></div>
    ${data.defaultModelId ? `<div><dt>默认对话模型</dt><dd><code>${e(data.defaultModelId)}</code></dd></div>` : ""}
    <div><dt>工作记忆</dt><dd>${memoryStatus(data.memoryEnabled)}</dd></div>
    <div><dt>任务渠道</dt><dd>${channelStatus(data)}</dd></div>
  </dl>`;
}

function overview(data) {
  const shortcut = (item, label, value) => `<a href="${item.path}">
    <span>${icon(item.icon)}${label}</span><strong>${e(value)}</strong>${icon("m9 6 6 6-6 6")}
  </a>`;
  return `<section class="overview-services">
    <div class="section-header"><h2>服务配置</h2><p class="hint">管理员账号 <code>${e(data.adminId ?? "")}</code></p></div>
    <div class="service-shortcuts">
      ${shortcut(navigation.endpoints, "模型端点", `${data.endpointCount ?? 0} 个`)}
      ${shortcut(navigation.memory, "工作记忆", memoryStatus(data.memoryEnabled))}
      ${shortcut(navigation.tasks, "任务渠道", channelStatus(data))}
    </div></section>${renderUsageOverview(data.usage)}`;
}

function review(data) {
  return `${typeof data.summary === "string" && data.summary ? `<p>${e(data.summary)}</p>` : ""}${gatewayFacts(data)}
    ${data.endpoints?.length ? `<section><h2>已登记的端点</h2>${endpointList(data.endpoints)}</section>` : ""}
    <div class="actions"><form method="post" action="/admin/setup/finish"><input type="hidden" name="revision" value="${e(data.revision)}"><button type="submit">启用管理台</button></form><a href="/admin/setup/services">返回服务配置</a></div>`;
}

function portalToolSettings(settings, models = []) {
  if (!settings) return "";
  function options(protocol, current) {
    const choices = models.filter((model) => model.protocol === protocol || model.protocols?.includes(protocol));
    if (current && !choices.some(({ id }) => id === current)) choices.unshift({ id: current, name: `${current}（当前不可用）` });
    return choices.map(({ id, name }) => `<option value="${e(id)}"${id === current ? " selected" : ""}>${e(name ?? id)}</option>`).join("");
  }
  return `<section class="service-card" id="conversation-tools"><h2>对话生图与搜索</h2><form class="fields" method="post" action="/admin/settings/endpoints">
    <input type="hidden" name="mode" value="portal-tools">
    <label class="field">图片生成模型<select name="imageModel"><option value="">未配置</option>${options("images", settings.imageModel)}</select>
      <small>在模型端点启用图片生成协议并登记生图模型后，即可在此选择。</small></label>
    <label class="field">AnySearch API Key<input type="password" name="anySearchKey" maxlength="2048" autocomplete="new-password" placeholder="${settings.hasAnySearchKey ? "已配置 · 留空保留" : "未配置"}"></label>
    ${settings.hasAnySearchKey ? '<label class="check-field"><input type="checkbox" name="clearAnySearchKey">清除 AnySearch API Key</label>' : ""}
    <button type="submit">保存对话工具</button></form></section>`;
}

function employees({ employees = [], usage, nextEmployee, after, error }) {
  const rows = employees.map((person) => {
    const query = new URLSearchParams(after ? { after, edit: person.employeeId } : { edit: person.employeeId });
    return `<tr><td data-label="员工账号"><code>${e(person.employeeId)}</code></td><td data-label="显示名称">${e(person.displayName)}</td><td data-label="岗位"><code>${e(person.roleId)}</code></td><td data-label="使用量（30 天）">${usageDirectoryCell(usage, person.employeeId)}</td><td><a href="/admin/employees?${e(String(query))}" aria-label="编辑 ${e(person.employeeId)}">编辑</a></td></tr>`;
  });
  return `<details class="create-employee"${error ? " open" : ""}><summary>创建员工账号</summary>
    <form class="fields" method="post" action="/admin/employees">
      <label>员工账号<input name="employeeId" required maxlength="100" autocomplete="off" spellcheck="false"></label>
      <label>显示名称<input name="displayName" required maxlength="120" autocomplete="off"></label>
      <label>岗位标识<input name="roleId" required maxlength="100" autocomplete="off" spellcheck="false"></label>
      <label>初始密码（至少 12 个字符）<input type="password" name="password" required minlength="12" maxlength="512" autocomplete="new-password"></label>
      <p class="hint">新账号可写入个人记忆。</p><button type="submit">创建员工账号</button>
    </form></details>
    <section><h2 id="directory-title">员工目录</h2>
    ${rows.length ? `<table class="employee-table" aria-labelledby="directory-title"><thead><tr><th scope="col">员工账号</th><th scope="col">显示名称</th><th scope="col">岗位</th><th scope="col">使用量（30 天）</th><th scope="col">操作</th></tr></thead><tbody>${rows.join("")}</tbody></table>` : '<p class="hint">暂无员工账号。</p>'}
    ${nextEmployee ? `<a class="next-page" rel="next" href="/admin/employees?after=${e(encodeURIComponent(nextEmployee))}">下一页</a>` : ""}</section>`;
}

function editEmployee({ profile, directoryPath, editPath, canDelete }) {
  const back = e(directoryPath);
  const action = e(editPath);
  return `<section class="service-card"><h2>员工资料</h2>
      <form class="fields" method="post" action="${action}">
        <input type="hidden" name="action" value="profile"><input type="hidden" name="revision" value="${e(profile.revision)}">
        <label>员工账号<input readonly value="${e(profile.employeeId)}"></label>
        <label>显示名称<input name="displayName" required maxlength="120" value="${e(profile.displayName)}"></label>
        <label>岗位标识<input name="roleId" required maxlength="100" autocomplete="off" spellcheck="false" value="${e(profile.roleId)}"></label>
        <p class="hint">更改岗位后，该员工将使用新岗位的共享记忆。</p>
        <div class="form-actions"><button type="submit">保存员工资料</button><a href="${back}">返回员工目录</a></div>
      </form></section>
    <section class="service-card"><h2>重置密码</h2>
      <p class="hint">重置后，该账号在员工端和管理台的现有会话会失效。</p>
      <form class="fields" method="post" action="${action}">
        <input type="hidden" name="action" value="reset">
        <label>新密码（至少 12 个字符）<input type="password" name="newPassword" required minlength="12" maxlength="512" autocomplete="new-password"></label>
        <label>确认密码<input type="password" name="confirm" required minlength="12" maxlength="512" autocomplete="new-password"></label>
        <button class="danger" type="submit">重置密码</button>
      </form></section>${canDelete ? `
    <section class="service-card"><h2>删除员工</h2>
      <p class="hint">删除后该员工将退出登录，账号不可复用，历史记忆继续保留。</p>
      <form class="fields" method="post" action="${action}">
        <input type="hidden" name="action" value="delete">
        <label>输入员工账号确认删除<input name="confirmEmployee" required maxlength="100" autocomplete="off" spellcheck="false"></label>
        <button class="danger" type="submit">删除员工</button>
      </form></section>` : ""}`;
}

function adminLayout(view, data, title, content) {
  const heading = e(title);
  const compact = ["login", "setup-account", "unconfigured"].includes(view);
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <title>${heading} · 惠利玛网关管理台</title><link rel="icon" href="${petal}"><link rel="stylesheet" href="/admin/style.css"></head>
      <body${view === "login" ? ' class="admin-login"' : ""}>${sidebar(view, data)}<main${compact ? ' class="compact"' : ""}><h1>${heading}</h1>
      ${data.error ? `<p class="message error" role="alert">${e(data.error)}</p>` : ""}
      ${data.notice ? `<p class="message" role="status">${e(data.notice)}</p>` : ""}
      ${content}</main>${view === "endpoints" ? '<script type="module" src="/admin/model-management.js"></script>' : ""}${["skills", "mcp"].includes(view) ? '<script type="module" src="/admin/share-management.js"></script>' : ""}</body></html>`;
}

// 模型页面在构建正文片段时转义字段，标题由外层布局转义。
export function renderAdminModelPage(title, content) {
  return adminLayout("models", { hasSubscriptions: true }, title, content);
}

export function renderAdmin(view, data = {}) {
  const page = (title, content) => adminLayout(view, data, title, content);
  switch (view) {
    case "setup-account":
      return page("设置管理员账号", setupAccount(data));
    case "login":
      return page("管理员登录", login(data));
    case "services":
      return page("配置服务", services(data));
    case "endpoints":
      return page(
        "模型服务",
        '<p class="page-description">连接任意兼容模型端点，统一配置凭据、模型列表与推理参数。</p>' +
          renderModelCapacityDefaults(data.modelCapacityDefaults ?? {}) +
          endpointManager(data.endpoints ?? [], data.catalog, data.endpointRevisions ?? {}) +
          defaultModel(data.catalog) + portalToolSettings(data.portalTools, data.catalog?.models),
      );
    case "memory":
      return page("工作记忆", memoryService(data));
    case "tasks":
      return page("禅道任务", taskService(data));
    case "skills":
      return page("共享技能", renderSkillManagement(data));
    case "mcp":
      return page("MCP 服务器", renderMcpManagement(data));
    case "review":
      return page("确认配置", review(data));
    case "overview":
      return page("网关概览", overview(data));
    case "usage":
      return page("使用量统计", `<div class="usage-report">${renderUsagePage(data)}</div>`);
    case "employees":
      return page("员工管理", employees(data));
    case "employee-edit":
      return adminLayout("employees", data, "编辑员工", editEmployee(data));
    case "unconfigured":
      if (data.adminId)
        return page(
          "管理员账号尚未创建",
          `<p>请联系部署人员，在网关主机上使用 <code>provision</code> 创建已指定的管理员账号 <code>${e(data.adminId)}</code>，然后重新打开管理台。</p>`,
        );
      return page(
        "尚未指定管理员",
        "<p>请联系部署人员，将 <code>HUILIMA_SETTINGS_ADMIN</code> 设为管理员账号，并通过 <code>provision</code> 创建该账号。</p>",
      );
    default:
      throw new RangeError("Unknown admin view");
  }
}
