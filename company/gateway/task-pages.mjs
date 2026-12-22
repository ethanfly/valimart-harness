import { body, e } from "./portal.mjs";
import { standardTaskTypes, TASK_DESCRIPTION_LIMIT } from "./zentao.mjs";

const eventLabels = new Map(
  Object.entries({
    opened: "创建任务",
    edited: "编辑任务",
    assigned: "指派任务",
    started: "开始任务",
    paused: "暂停任务",
    restarted: "继续任务",
    finished: "完成任务",
    closed: "关闭任务",
    activated: "激活任务",
    canceled: "取消任务",
    commented: "添加备注",
    recordworkhour: "登记工时",
  }),
);
const escapedEntities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function textPreview(value = "", limit) {
  // 投影为纯文本，并在 HTML 插值前做统一转义。原页保留附件和富文本。
  return value
    .slice(0, limit * 4)
    .replace(/<(?:br|\/p|\/div|\/li)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g, (_, key) => escapedEntities[key] ?? "'")
    .trim()
    .slice(0, limit);
}

const taskPath = (id) => `/desk/tasks/${e(encodeURIComponent(id))}`;
const statuses = new Map(
  Object.entries({
    wait: "未开始",
    doing: "进行中",
    pause: "已暂停",
    done: "已完成",
    cancel: "已取消",
    closed: "已关闭",
  }),
);
const statusLabel = (status) => statuses.get(status) ?? (status || "—");
function datePart(value) {
  const day = /^(\d{4}-\d{2}-\d{2})(?:$|[ T])/.exec(value)?.[1];
  return day && day !== "0000-00-00" ? day : "";
}

// 渠道关闭或禅道未接入时的引导页（specs/huilima/zentao-channel.md「渠道未启用时的任务页」）。
// 用公司盘布局给出明确返回路径，避免员工停在无法离开的裸错误页。
export function tasksDisabledPage({ connected }) {
  return body(
    `<a href="/desk/">返回公司盘</a><h1>我的任务</h1>
    <p>禅道任务渠道当前${connected ? "未启用" : "尚未接入"}。${
      connected
        ? "请联系管理员在公司盘「网关设置」中开启禅道渠道。"
        : "请联系管理员在管理台「记忆与任务」中配置禅道接入。"
    }</p>`,
    "我的任务",
  );
}

export function taskBindingPage({ message = "", form = false, databaseMode = false } = {}) {
  const title = databaseMode ? "禅道账号映射" : "绑定禅道账号";
  return body(
    `<a href="${form ? "/desk/tasks" : "/desk/"}">${form ? "返回我的任务" : "返回公司盘"}</a>
    <h1>${title}</h1>
    ${message ? `<p role="alert">${e(message)}</p>` : ""}
    ${form ? `<p>使用你在禅道中的账号和密码完成授权。</p>
    <form method="post" action="/desk/tasks/binding">
      <label>禅道账号<input name="account" autocomplete="username" maxlength="128" required></label>
      <label>禅道密码<input name="password" type="password" autocomplete="current-password" maxlength="512" required></label>
      <button>绑定并查看任务</button>
    </form>` : databaseMode ? "" : '<p><a href="/desk/tasks/binding">绑定禅道账号</a></p>'}`,
    title,
  );
}

export function tasksPage(
  { tasks, page, total, limit, supportsNativeList, databaseMode },
  { updated = false } = {},
) {
  const pageLink = (n, label) =>
    `<a href="/desk/tasks?page=${n}&amp;limit=${e(limit)}">${label}</a>`;
  const prev = page > 1 ? pageLink(page - 1, "上一页") : "";
  const next = page * limit < total ? pageLink(Number(page) + 1, "下一页") : "";
  const items = tasks.map(
    (task) => `<li><a href="${taskPath(task.id)}">${e(task.name)}</a>
    <small>${e(statusLabel(task.status))} · 截止：${e(datePart(task.deadline) || "未设置")}</small></li>`,
  );
  return body(
    `<a href="/desk/">返回公司盘</a><h1>我的任务</h1>
    ${databaseMode ? "" : '<p><a href="/desk/tasks/binding">更换禅道绑定</a></p>'}
    ${updated ? '<p role="status">禅道已确认操作。</p>' : ""}
    ${supportsNativeList ? '<p><a href="/desk/tasks/native" target="_blank" rel="noopener noreferrer">打开禅道任务列表</a></p>' : ""}
    <p>第 ${e(page)} 页 · 共 ${e(total)} 项</p>
    ${items.length ? `<ul class="task-list">${items.join("")}</ul>` : "<p>本页没有任务。</p>"}
    ${prev || next ? `<nav aria-label="任务分页">${prev}${next}</nav>` : ""}`,
    "我的任务",
  );
}

const field = (name, label, type = "text", options = {}) => ({ name, label, type, ...options });
const hours = (name, label, value = "", required = true, min = 0) =>
  field(name, label + (required ? "（小时）" : "（小时，选填）"), "number", { value, required, min, step: 0.01 });
const comment = (required = false) => field("comment", required ? "备注" : "备注（选填）", "textarea", { required });
function serverDateTime(value) {
  // 禅道返回服务器本地时间，不能用客户端时区转换，也不能截掉已有的秒。
  const local = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(:\d{2})?/.exec(value);
  return local && local[1] !== "0000-00-00" ? local[1] + " " + local[2] + (local[3] || ":00") : "";
}
function dateField(name, label, value = "") {
  return field(name, label + "（禅道服务器时间）", "datetime-local", {
    value: serverDateTime(value).replace(" ", "T"), required: true, step: 1,
  });
}
function effortFields(task) {
  return [
    task.isTeam ? hours("consumed", "本人累计已消耗工时") : hours("consumed", "已消耗工时", task.consumed),
    task.isTeam ? hours("left", "本人剩余工时", "", true, 0.01) : hours("left", "剩余工时", task.left),
    comment(),
  ];
}
function editFields(task) {
  const name = field("name", "任务名称", "text", { value: task.name, maxLength: 255, required: true });
  const priority = field("pri", "优先级", "select", {
    value: task.pri, required: true, options: [0, 1, 2, 3, 4].map((value) => ({ value, label: String(value || "未设置") })),
  });
  if (task.databaseMode) return [name, priority, field("revision", "", "hidden", { value: task.databaseRevision })];
  return [
    name,
    ...(Object.hasOwn(standardTaskTypes, task.type) ? [field("type", "任务类型", "select", {
      value: task.type, required: true, options: Object.entries(standardTaskTypes).map(([value, label]) => ({ value, label })),
    })] : []),
    priority,
    ...(task.descriptionRevision ? [
      field("desc", "任务描述（HTML 源码）", "textarea", { value: task.description, maxLength: TASK_DESCRIPTION_LIMIT, rows: 8 }),
      field("descRevision", "", "hidden", { value: task.descriptionRevision }),
    ] : []),
    field("estStarted", "计划开始日期", "date", { value: datePart(task.estStarted) }),
    field("deadline", "截止日期", "date", { value: datePart(task.deadline) }),
    ...(task.isParent ? [] : [hours("estimate", "预计工时", task.estimate, false)]),
  ];
}
const assigneeField = ({ assignees }) => assignees?.length
  ? field("assignedTo", "指派给", "select", { required: true, options: assignees })
  : field("assignedTo", "指派给（禅道账号）", "text", { required: true, maxLength: 30 });
const actions = [
  ["edit", "编辑任务", editFields],
  ["assignto", "指派任务", (task) => [assigneeField(task), hours("left", "剩余工时", task.left, false), comment()]],
  ["start", "开始任务", effortFields],
  ["pause", "暂停任务", () => [comment(true)]],
  ["cancel", "取消任务", () => [comment()]],
  ["comment", "添加备注", () => [comment(true)]],
  ["restart", "继续任务", effortFields],
  ["finish", "完成任务", (task) => [
    dateField("realStarted", "实际开始时间", task.realStarted), dateField("finishedDate", "完成时间", task.serverTime),
    ...(task.reviewers?.length ? [field("assignedTo", "指派给测试人员", "select", {
      value: task.reviewers[0].account, required: true,
      options: task.reviewers.map((person) => ({ value: person.account, label: person.displayName + " · " + person.account })),
    })] : []),
    hours("currentConsumed", "本次消耗工时"), comment(),
    ...(task.databaseMode ? [field("revision", "", "hidden", { value: task.databaseRevision })] : []),
  ]],
  ["close", "关闭任务", () => [comment(true)]],
  ["estimate", "登记工时", (task) => [
    field("date", "工作日期（禅道服务器日期）", "date", { required: true }),
    hours("consumed", "本次消耗工时", "", true, 0.01),
    task.isTeam ? hours("left", "个人剩余工时") : hours("left", "剩余工时", task.left),
    field("work", "工作内容（选填）", "textarea", { maxLength: 4000 }),
  ]],
  ["activate", "激活任务", (task) => [assigneeField(task), hours("left", "剩余工时"), comment()]],
  ["delete", "删除任务", (task) => [field("confirm", "确认将「" + task.name + "」移入禅道回收站", "checkbox", { value: "1", required: true })]],
];

function fieldHtml({ name, label, type, value, required, options, maxLength, min, step, rows }) {
  const attrs = [required ? "required" : "", maxLength && 'maxlength="' + e(maxLength) + '"',
    min !== undefined && 'min="' + e(min) + '"', step && 'step="' + e(step) + '"'].filter(Boolean).join(" ");
  const named = 'name="' + e(name) + '"' + (attrs ? ' ' + attrs : '');
  const val = e(value ?? "");
  const input = '<input type="' + e(type) + '" ' + named + ' value="' + val + '">';
  if (type === "hidden") return input;
  if (type === "checkbox") return "<label>" + input + " " + e(label) + "</label>";
  const control = type === "textarea"
    ? '<textarea ' + named + ' rows="' + e(rows ?? 2) + '">\n' + val + '</textarea>'
    : type === "select"
      ? '<select ' + named + '>' + (value == null ? '<option value="" selected disabled>请选择</option>' : '') + options.map((option) => '<option value="' + e(option.value) + '"' +
        (String(option.value) === String(value) ? ' selected' : '') + '>' + e(option.label) + '</option>').join("") + '</select>'
      : input;
  return "<label>" + e(label) + control + "</label>";
}

export function taskDetail(task) {
  const { assigneeName, assignedTo } = task;
  const assignee =
    assigneeName && assignedTo && assigneeName !== assignedTo
      ? `${assigneeName}（${assignedTo}）`
      : assigneeName || assignedTo;
  const facts = [
    ["任务编号", task.id],
    ["状态", statusLabel(task.status)],
    [
      "任务类型",
      Object.hasOwn(standardTaskTypes, task.type) ? standardTaskTypes[task.type] : task.type,
    ],
    ["所属执行", task.executionName],
    ["指派给", assignee],
    ["优先级", task.pri > 0 ? task.pri : ""],
    ["计划开始日期", datePart(task.estStarted)],
    ["截止日期", datePart(task.deadline)],
    ["预计（小时）", task.estimate],
    ["实际开始时间", serverDateTime(task.realStarted)],
    ...(serverDateTime(task.finishedDate) ? [["完成时间", serverDateTime(task.finishedDate)]] : []),
    ["已消耗（小时）", task.consumed],
    ["剩余（小时）", task.left],
    ...(task.reviewers?.length === 0 ? [["测试交接", "暂无已绑定的项目测试人员，请联系网关管理员核对岗位和映射。"]] : []),
  ].map(([label, value]) => ({ label, value: value == null || value === "" ? "—" : String(value) }));
  const allowed = Array.isArray(task.actions) ? task.actions : [];
  const forms = actions.filter(([id]) => allowed.includes(id) && !(id === "finish" && task.reviewers?.length === 0)).map(([id, label, fields]) => ({
    id, label: id === "finish" && task.isTeam ? "完成我的工序" : label, fields: fields(task),
  }));
  const description = textPreview(task.description ?? "", 6000);
  const team = (task.team ?? []).map((member) => ({
    name: member.name, consumed: String(member.consumed ?? "—"), left: String(member.left ?? "—"),
  }));
  const activity = (task.activity ?? []).map(({ action, actor, date, comment }) => ({
    action: eventLabels.get(action.toLowerCase()) ?? action,
    byline: [actor, date].filter(Boolean).join(" · "), comment: textPreview(comment ?? "", 1000),
  }));
  return { kind: "detail", id: Number(task.id), title: task.name, description, facts, forms, team, activity,
    hasNative: Boolean(task.nativeUrl), ...(task.databaseMode && { databaseMode: true }) };
}

export function taskList({ tasks, page, total, limit, supportsNativeList, databaseMode }) {
  return { kind: "list", page: Number(page), total: Number(total), limit: Number(limit),
    hasNative: Boolean(supportsNativeList), canBind: !databaseMode,
    tasks: tasks.map(({ id, name, status, deadline }) => ({ id: Number(id), title: name, status: statusLabel(status), deadline: datePart(deadline) })) };
}

export function taskPage(task) {
  const { facts, forms, description, team, activity } = taskDetail(task);
  const factHtml = facts.map(({ label, value }) => "<dt>" + e(label) + "</dt><dd>" + e(value) + "</dd>");
  const formHtml = forms.map(({ id, label, fields }) => '<details><summary>' + e(label) + '</summary><form action="' + taskPath(task.id) + '/' + id + '" method="post">' + fields.map(fieldHtml).join("") + '<button type="submit">' + e(label) + '</button></form></details>');
  const teamHtml = team.map(({ name, consumed, left }) => "<li>" + e(name) + " · 已用 " + e(consumed) + " 小时 · 剩余 " + e(left) + " 小时</li>");
  const activityHtml = activity.map(({ action, byline, comment }) => "<li>" + e(action) + "<small>" + e(byline) + "</small>" + (comment ? '<p class="task-text">' + e(comment) + '</p>' : '') + "</li>");
  const native = task.nativeUrl
    ? `<p><a href="${taskPath(task.id)}/native" target="_blank" rel="noopener noreferrer">打开禅道原页</a></p>`
    : "";
  return body(
    `<a href="/desk/tasks">返回我的任务</a><h1>${e(task.name)}</h1><dl class="task-facts">${factHtml.join("")}</dl>
    ${description ? `<section><h2>任务描述</h2><p class="task-text">${e(description)}</p></section>` : ""}
    <h2>任务操作</h2>${forms.length ? formHtml.join("") : "<p>当前没有可用操作。</p>"}
    ${team.length ? `<details><summary>团队工时</summary><ul>${teamHtml.join("")}</ul></details>` : ""}
    ${activity.length ? `<details><summary>最近动态</summary><ul class="task-list">${activityHtml.join("")}</ul></details>` : ""}
    ${native}`,
    task.name,
  );
}
