import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { bankFor } from "./memory/memory.mjs";

export class TaskFault extends Error {
  constructor(status, message, upstreamStatus) {
    super(message);
    this.status = status;
    this.upstreamStatus = upstreamStatus;
  }
}
const fail = (status, message, upstreamStatus) => {
  throw new TaskFault(status, message, upstreamStatus);
};
const invalid = () => fail(400, "任务参数不正确。");
const badReply = () =>
  fail(502, "禅道未返回可确认的结果。若已提交操作，请先刷新核实，勿重复提交。");
export class ZenTaoBindingRequired extends TaskFault {}
const validToken = (token) => typeof token === "string" && /^[\x21-\x7e]{1,2048}$/.test(token);
export const standardTaskTypes = Object.freeze({
  design: "设计",
  devel: "开发",
  request: "需求",
  test: "测试",
  study: "研究",
  discuss: "讨论",
  ui: "界面",
  affair: "事务",
  misc: "其他",
});
const actions = {
  edit: ["name", "type", "pri", "estStarted", "deadline", "estimate", "desc", "descRevision"],
  assignto: ["assignedTo", "left", "comment"],
  start: ["consumed", "left", "comment"],
  pause: ["comment"],
  cancel: ["comment"],
  comment: ["comment"],
  restart: ["consumed", "left", "comment"],
  finish: ["realStarted", "finishedDate", "currentConsumed", "comment", "assignedTo"],
  close: ["comment"],
  activate: ["assignedTo", "left", "comment"],
  delete: ["confirm"],
  estimate: ["date", "consumed", "left", "work"],
};
const wantedStatus = {
  pause: "pause",
  close: "closed",
  activate: "doing",
};
const hoursPattern = /^(0|[1-9]\d{0,5})(\.\d{1,2})?$/;
const text = (v) => (typeof v === "string" ? v : "");
const account = (v) => text(v?.account ?? v);
export const TASK_DESCRIPTION_LIMIT = 3000;
const normalizedDescription = (v) => text(v).replace(/\r\n?/g, "\n");
const descriptionRevision = (v) => createHash("sha256").update(v).digest("hex");
const planDates = ["estStarted", "deadline"];
const savedDay = (v) => {
  const day = text(v).slice(0, 10);
  return day === "0000-00-00" ? "" : day;
};
const flag = (v) => v === true || v === 1 || v === "1";
const hourCents = (v) => (hoursPattern.test(String(v)) ? Math.round(Number(v) * 100) : NaN);
const uint = (v) =>
  /^(0|[1-9]\d{0,9})$/.test(String(v)) && Number(v) <= 0xffffffff ? Number(v) : -1;
const positive = (v) => {
  const n = uint(v);
  return n > 0 ? n : invalid();
};

async function executionAssignees(session, execution) {
  const id = uint(execution);
  if (id < 1) return [];
  try {
    const result = await session.request(`/executions/${id}?fields=members`);
    if (uint(result?.id) !== id || !result.members || typeof result.members !== "object" || Array.isArray(result.members)) return [];
    return Object.entries(result.members)
      .filter(([value, label]) => /^[\p{L}\p{N}_.@-]{1,30}$/u.test(value) &&
        !/^(guest|closed|system|ditto)$/i.test(value) && typeof label === "string")
      .slice(0, 500)
      .map(([value, name]) => ({ value, label: name && name !== value ? `${name.slice(0, 100)} · ${value}` : value }));
  } catch (error) {
    if (error instanceof TaskFault) return [];
    throw error;
  }
}

function taskFrom(raw, identity, canUseV2 = false) {
  if (
    !raw ||
    uint(raw.id) < 1 ||
    typeof raw.name !== "string" ||
    !raw.name ||
    typeof raw.status !== "string" ||
    flag(raw.deleted)
  )
    badReply();
  const menu = new Set(
    Array.isArray(raw.operateMenu) ? raw.operateMenu.map((v) => text(v).toLowerCase()) : [],
  );
  // 22.7 的 REST 详情只返回 mainActions。编辑和删除属于 suffixActions，由员工权限预检。
  const taskRights = identity?.rights?.rights?.task;
  const admin = identity?.profile?.admin === true;
  menu.delete("comment");
  if (canUseV2 && (admin || flag(identity?.rights?.rights?.action?.comment))) menu.add("comment");
  if (admin || flag(taskRights?.edit)) menu.add("edit");
  // 原生删除父任务会级联删除子任务，此处只允许删除单个任务。
  menu.delete("delete");
  const isParent = flag(raw.isParent) || Object.keys(raw.children ?? {}).length > 0;
  if ((admin || flag(taskRights?.delete)) && !isParent) menu.add("delete");
  if (
    !canUseV2 ||
    isParent ||
    !account(raw.openedBy) ||
    !(admin || flag(taskRights?.cancel)) ||
    !["wait", "doing", "pause"].includes(raw.status)
  )
    menu.delete("cancel");
  menu.delete("estimate");
  if (menu.has("recordworkhour")) menu.add("estimate");
  // 团队任务的编辑/工时表带成员分摊，本表单尚不能表达，不能按单人任务覆盖。
  const hasNativeTeamMode = raw.mode === "multi" || raw.mode === "linear";
  const teamTask =
    hasNativeTeamMode || Object.keys(raw.team ?? {}).length > 0 || flag(raw.multiple);
  const canTransitionTeam = hasNativeTeamMode && !isParent;
  // 原生暂停只更新任务状态；父任务可能联动子任务，继续走禅道原页。
  const canPauseTeam = !isParent && raw.status === "doing";
  // 串行任务只允许当前负责的成员登记。原生接口按员工令牌定位成员行。
  const actor = account(identity?.profile);
  const member = Array.isArray(raw.team) ? raw.team.find((row) => account(row) === actor) : null;
  const canWorkTeam =
    !isParent &&
    actor &&
    (raw.mode === "multi" || (raw.mode === "linear" && account(raw.assignedTo) === actor)) &&
    !!member;
  const canStartTeam =
    canWorkTeam && member.status === "wait" && ["wait", "doing"].includes(raw.status);
  const canRestartTeam = canWorkTeam && member.status === "doing" && raw.status === "pause";
  const canFinishTeam = canWorkTeam && member.status === "doing" && raw.status === "doing";
  return {
    id: uint(raw.id),
    name: raw.name,
    status: raw.status,
    type: text(raw.type),
    assignedTo: account(raw.assignedTo),
    openedBy: account(raw.openedBy),
    assigneeName: text(raw.assignedTo?.realname),
    isParent,
    isTeam: teamTask,
    pri: uint(raw.pri),
    estStarted: savedDay(raw.estStarted),
    deadline: savedDay(raw.deadline),
    estimate: raw.estimate ?? "",
    executionName: text(raw.executionName),
    realStarted: text(raw.realStarted),
    finishedDate: text(raw.finishedDate),
    serverTime: text(raw.serverTime),
    consumed: raw.consumed ?? "",
    left: raw.left ?? "",
    actions: Object.keys(actions).filter(
      (a) =>
        menu.has(a) &&
        (!teamTask ||
          a === "comment" ||
          (a === "pause" && canPauseTeam) ||
          (a === "estimate" && canWorkTeam) ||
          (a === "start" && canStartTeam) ||
          (a === "restart" && canRestartTeam) ||
          (a === "finish" && canFinishTeam) ||
          (canTransitionTeam &&
            (a === "cancel" || (a === "close" && ["done", "cancel"].includes(raw.status))))),
    ),
  };
}
function payload(action, form) {
  const out = {};
  for (const [k, v] of form) {
    if (!actions[action].includes(k) || form.getAll(k).length !== 1 || typeof v !== "string")
      invalid();
    const value = k === "desc" ? normalizedDescription(v) : v.trim();
    if (!value && !planDates.includes(k) && k !== "desc") continue;
    if (k === "name" || k === "comment" || k === "work" || k === "desc") {
      const maxLength = k === "name" ? 255 : k === "desc" ? TASK_DESCRIPTION_LIMIT : 4000;
      if (value.length > maxLength || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)) invalid();
      out[k] = value;
    } else if (k === "descRevision") {
      if (!/^[a-f0-9]{64}$/.test(value)) invalid();
      out[k] = value;
    } else if (k === "confirm") {
      if (value !== "1") invalid();
      out[k] = value;
    } else if (k === "type") {
      if (!Object.hasOwn(standardTaskTypes, value)) invalid();
      out[k] = value;
    } else if (k === "pri") {
      if (!/^[0-4]$/.test(value)) invalid();
      out[k] = Number(value);
    } else if (k === "date" || planDates.includes(k)) {
      if (!value) {
        out[k] = "";
        continue;
      }
      const date = new Date(value + "T00:00:00Z");
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        !Number.isFinite(+date) ||
        date.toISOString().slice(0, 10) !== value
      )
        invalid();
      out[k] = value;
    } else if (k === "assignedTo") {
      if (!/^[\p{L}\p{N}_.@-]{1,100}$/u.test(value)) invalid();
      out[k] = value;
    } else if (k === "realStarted" || k === "finishedDate") {
      const normalized = value.replace(" ", "T").replace(/(:\d\d:\d\d)\.000$/, "$1");
      // UTC 仅用于严格校验日历，不换算禅道时区。保留旧客户端的分钟精度供数据库兼容。
      if (!/^[1-9]\d{3}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(normalized)) invalid();
      const instant = normalized.length === 16 ? normalized + ":00" : normalized;
      const date = new Date(instant + "Z");
      if (!Number.isFinite(+date) || date.toISOString().slice(0, 19) !== instant) invalid();
      out[k] = normalized.replace("T", " ");
    } else {
      if (!hoursPattern.test(value)) invalid();
      out[k] = Number(value);
    }
  }
  const required = actions[action].filter(
    (k) =>
      (k !== "comment" || ["pause", "close", "comment"].includes(action)) &&
      k !== "work" &&
      (action !== "edit" || k === "name") &&
      !(action === "assignto" && k === "left") &&
      !(action === "finish" && k === "assignedTo"),
  );
  if (
    required.some((k) => !Object.hasOwn(out, k)) ||
    Object.hasOwn(out, "desc") !== Object.hasOwn(out, "descRevision") ||
    (action === "finish" && withSeconds(out.finishedDate) < withSeconds(out.realStarted)) ||
    (action === "estimate" && out.consumed <= 0)
  )
    invalid();
  return out;
}
export function withSeconds(value) {
  return value.length === 16 ? value + ":00" : value;
}
export function finishPayload(form) {
  return payload("finish", form);
}

export function orderReviewers(candidates, task, actor) {
  const eligible = candidates.filter((person) => person.account !== actor);
  eligible.sort((first, second) => first.account < second.account ? -1 : first.account > second.account ? 1 : 0);
  if (eligible.length < 2) return eligible;
  const creator = eligible.findIndex((person) => person.account === account(task.openedBy));
  const preferred = creator < 0 ? Number(task.id) % eligible.length : creator;
  eligible.unshift(...eligible.splice(preferred, 1));
  return eligible;
}

export function selectReviewer(choices, requested, testers) {
  const selected = requested ? choices.find((person) => person.account === requested) : choices[0];
  if (!selected || !testers().some((person) => person.employeeId === selected.employeeId))
    fail(409, "没有匹配的项目测试人员，请刷新并核对网关测试岗位、禅道映射和项目成员。");
  return selected;
}

async function readJson(response) {
  if (!response.body) badReply();
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > 4 * 1024 * 1024) badReply();
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    badReply();
  }
}
export function zenTaoNativePage(root, webRequestType, id) {
  if (!root) return "";
  if (webRequestType === "GET") {
    const query = id === undefined ? "m=my&f=work&mode=task" : `m=task&f=view&taskID=${id}`;
    return `${root}/index.php?${query}`;
  }
  return `${root}/${id === undefined ? "my-work-task.html" : `task-view-${id}.html`}`;
}

export function zenTaoTasks({ base, home, webRequestType = "PATH_INFO", testers = () => [] }) {
  if (webRequestType !== "PATH_INFO" && webRequestType !== "GET")
    throw new Error("Invalid ZenTao web request type (expected PATH_INFO or GET)");
  const u = new URL(base);
  if (
    !["https:", "http:"].includes(u.protocol) ||
    u.search ||
    u.hash ||
    u.username ||
    u.password
  )
    throw new Error("Invalid ZenTao REST endpoint");
  const prefix = u.href.replace(/\/+$/, "");
  const v2 = prefix.endsWith("/v1") ? prefix.slice(0, -1) + "2" : null;
  const nativeRoot = prefix.endsWith("/api.php/v1") ? prefix.slice(0, -"/api.php/v1".length) : "";
  // 禅道的 Web 路由由部署选择。REST 地址只用来确定安装目录，列表和详情的参数都由网关生成。
  const nativePage = (id) => zenTaoNativePage(nativeRoot, webRequestType, id);
  const bindingFile = (staff) => join(home, "zentao", `${bankFor(staff, "personal")}.json`);
  const bindingInFlight = new Set();
  async function asEmployee(staff, signal, query = "fields=rights") {
    let binding;
    try {
      binding = JSON.parse(
        await readFile(bindingFile(staff), {
          encoding: "utf8",
          signal,
        }),
      );
    } catch (e) {
      if (e.code === "ENOENT") throw new ZenTaoBindingRequired(403, "尚未绑定本人的禅道账号。");
      fail(503, "无法读取禅道账号绑定。");
    }
    if (
      typeof binding?.account !== "string" ||
      !binding.account ||
      !validToken(binding.token) ||
      (binding.endpoint !== undefined && binding.endpoint !== prefix)
    )
      throw new ZenTaoBindingRequired(403, "请重新绑定本人的禅道账号。");
    return verifyBinding(binding, signal, query);
  }
  async function verifyBinding(binding, signal, query = "fields=rights") {
    async function request(path, method = "GET", data, root = prefix) {
      try {
        const res = await fetch(root + path, {
          method,
          redirect: "error",
          signal,
          headers: {
            Token: binding.token,
            Accept: "application/json",
            ...(data ? { "Content-Type": "application/json" } : {}),
          },
          body: data ? JSON.stringify(data) : undefined,
        });
        if (!res.ok) {
          await res.body?.cancel();
          if ([401, 403].includes(res.status))
            fail(403, "禅道拒绝访问，请检查账号绑定和操作权限。", res.status);
          if (res.status === 404) fail(404, "任务不存在或不可访问。");
          if ([400, 409, 422].includes(res.status))
            fail(409, "禅道未接受本次操作，请刷新任务并检查所填字段。", res.status);
          badReply();
        }
        return await readJson(res);
      } catch (e) {
        if (e instanceof TaskFault) throw e;
        badReply();
      }
    }
    let identity;
    try {
      identity = await request(`/user?${query}`);
    } catch (error) {
      if (error.upstreamStatus === 401)
        throw new ZenTaoBindingRequired(403, "禅道授权已失效，请重新绑定。");
      throw error;
    }
    if (identity?.profile?.account !== binding.account)
      throw new ZenTaoBindingRequired(403, "禅道令牌与员工绑定的身份不符。");
    return {
      request,
      identity,
      requestV2: v2 ? (path, method, data) => request(path, method, data, v2) : null,
    };
  }
  const deadline = (signal) =>
    signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000);
  async function rawDetail({ request }, id) {
    const raw = await request(`/tasks/${id}?timeFormat=raw`);
    if (uint(raw?.id) !== id) badReply();
    return raw;
  }
  async function visibleDetail(session, id) {
    const raw = await rawDetail(session, id);
    if (flag(raw.deleted)) fail(404, "任务不存在或不可访问。");
    return raw;
  }
  async function detail(session, id) {
    return taskFrom(await visibleDetail(session, id), session.identity, !!session.requestV2);
  }
  async function reviewers(session, task, members, signal) {
    const allowed = new Set(members.map((member) => member.value));
    if (!allowed.size) return [];
    const candidates = [];
    for (const person of testers()) {
      signal.throwIfAborted();
      try {
        const binding = JSON.parse(await readFile(bindingFile(person), { encoding: "utf8", signal }));
        if (binding.endpoint !== prefix || !validToken(binding.token) || !allowed.has(binding.account)) continue;
        candidates.push({ ...person, account: binding.account });
        allowed.delete(binding.account);
      } catch (error) {
        if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
      }
    }
    return orderReviewers(candidates, task, session.identity.profile.account);
  }
  return {
    async bind(staff, data, admit, callerSignal) {
      const account = data.get("account")?.trim();
      const secret = data.get("password");
      if (!account || account.length > 128 || /[\s\p{Cc}]/u.test(account) ||
          !secret || Buffer.byteLength(secret) > 512 || data.size !== 2)
        fail(400, "请填写有效的禅道账号和密码。");
      const path = bindingFile(staff);
      if (bindingInFlight.has(path) || bindingInFlight.size >= 4)
        fail(429, "正在处理账号绑定，请稍后重试。");
      bindingInFlight.add(path);
      const signal = deadline(callerSignal);
      const temporary = `${path}.${randomUUID()}.tmp`;
      try {
        const response = await fetch(`${prefix}/tokens`, {
          method: "POST", redirect: "error", signal,
          headers: { Accept: "application/json", "Content-Type": "application/json" },
          body: JSON.stringify({ account, password: secret }),
        });
        if (!response.ok) {
          await response.body?.cancel();
          if ([400, 401, 403].includes(response.status)) fail(401, "禅道账号或密码校验失败。");
          badReply();
        }
        const { token } = await readJson(response);
        if (!validToken(token)) fail(401, "禅道账号或密码校验失败。");
        const binding = { account, token, endpoint: prefix };
        await verifyBinding(binding, signal);
        await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        await writeFile(temporary, JSON.stringify(binding), { flag: "wx", mode: 0o600, signal });
        signal.throwIfAborted();
        admit();
        await rename(temporary, path);
      } finally {
        bindingInFlight.delete(path);
        await rm(temporary, { force: true }).catch(() => {});
      }
    },
    async noticeAccess(staff, signal) {
      const session = await asEmployee(staff, deadline(signal));
      const assignedAccount = session.identity.profile.account;
      return {
        account: assignedAccount,
        async assignmentTitle(id) {
          try {
            const task = await detail(session, positive(id));
            return task.assignedTo === assignedAccount ? task.name : null;
          } catch (error) {
            // 22.7 task->view sends accessDenied without a code; the REST entry defaults to 400.
            if (
              error instanceof TaskFault &&
              (error.status === 404 || error.upstreamStatus === 400 || error.upstreamStatus === 403)
            )
              return null;
            throw error;
          }
        },
      };
    },
    async list(staff, page, signal) {
      page = positive(page);
      // 22.7 的 /tasks 无执行 ID 分支错位地传入 order；/user?fields=task 正确调用我的工作控制器。
      const { identity } = await asEmployee(
        staff,
        deadline(signal),
        `fields=task&type=assignedTo&limit=20&page=${page}`,
      );
      const result = identity.task;
      if (!Array.isArray(result?.tasks) || result.tasks.length > 20 || uint(result.total) < 0)
        badReply();
      return {
        page,
        total: uint(result.total),
        limit: 20,
        supportsNativeList: Boolean(nativeRoot),
        tasks: result.tasks.map((v) => taskFrom(v)),
      };
    },
    async nativeTaskUrl(staff, id, signal) {
      if (!nativeRoot) fail(404, "当前禅道配置没有原页地址。");
      const session = await asEmployee(staff, deadline(signal));
      if (id === undefined) {
        const { profile, rights } = session.identity;
        if (!flag(profile.admin) && !flag(rights?.rights?.my?.work))
          fail(403, "当前禅道账号没有查看我的工作的权限。");
        return nativePage();
      }
      id = positive(id);
      await visibleDetail(session, id);
      return nativePage(id);
    },
    async get(staff, id, signal) {
      id = positive(id);
      signal = deadline(signal);
      const session = await asEmployee(staff, signal);
      const raw = await visibleDetail(session, id);
      const description = normalizedDescription(raw.desc);
      const task = taskFrom(raw, session.identity, !!session.requestV2);
      // 号码来自已经授权的任务，选人只读取该执行成员，详情兼容未提供字段的旧服务。
      const handoff = task.actions.includes("finish") &&
        (!task.isTeam || raw.team.filter((member) => member.status !== "done").length === 1);
      const assign = task.actions.some((action) => action === "assignto" || action === "activate");
      const members = assign || handoff ? await executionAssignees(session, raw.execution) : [];
      return {
        ...task,
        assignees: assign ? members : [],
        reviewers: handoff ? await reviewers(session, task, members, signal) : undefined,
        description,
        descriptionRevision:
          typeof raw.desc === "string" && description.length <= TASK_DESCRIPTION_LIMIT
            ? descriptionRevision(description)
            : "",
        nativeUrl: nativePage(id),
        team: (Array.isArray(raw.team) ? raw.team : []).slice(0, 100).map((member) => ({
          name: text(member?.realname || member?.account),
          consumed: member?.consumed,
          left: member?.left,
        })),
        activity: (Array.isArray(raw.actions) ? raw.actions : [])
          .filter((entry) => uint(entry?.id) > 0 && typeof entry.action === "string")
          .sort((a, b) => Number(b.id) - Number(a.id))
          .slice(0, 20)
          .map((entry) => ({
            action: entry.action,
            actor: text(entry.actor),
            date: text(entry.date),
            comment: text(entry.comment),
          })),
      };
    },
    async act(staff, id, action, form, admit, signal) {
      id = positive(id);
      if (!Object.hasOwn(actions, action)) fail(404, "未知的禅道操作。");
      signal = deadline(signal);
      const data = payload(action, form);
      const session = await asEmployee(staff, signal);
      const before = await visibleDetail(session, id);
      const current = taskFrom(before, session.identity, !!session.requestV2);
      if (!current.actions.includes(action)) fail(403, "此任务当前不允许该操作。");
      if (action === "comment") {
        admit();
        const receipt = await session.requestV2(
          `/actions/comment?objectType=task&objectID=${id}`,
          "POST",
          data,
        );
        if (receipt?.status !== "success" || uint(receipt.data) < 1) badReply();
        const saved = await visibleDetail(session, id);
        if (
          !Array.isArray(saved.actions) ||
          !saved.actions.some(
            (entry) => uint(entry?.id) === uint(receipt.data) && entry.action === "commented",
          )
        )
          badReply();
        return;
      }
      if (action === "cancel") {
        admit();
        // v2 返回通用回执。用同一员工令牌回读，确认任务已取消并交回创建人。
        const receipt = await session.requestV2(`/tasks/${id}/cancel`, "PUT", data);
        // HTTP 200 也可能携带业务拒绝，此处只有解析后的回执，没有 HTTP 响应对象。
        if (receipt?.status === "fail") fail(409, "禅道未接受本次操作，请刷新任务并检查所填字段。");
        if (receipt?.status !== "success") badReply();
        const saved = await rawDetail(session, id);
        if (
          flag(saved.deleted) ||
          saved.status !== "cancel" ||
          account(saved.assignedTo) !== current.openedBy ||
          account(saved.canceledBy) !== session.identity.profile.account
        )
          badReply();
        return;
      }
      if (action === "delete") {
        admit();
        const receipt = await session.request(`/tasks/${id}`, "DELETE");
        // 22.7 的 DELETE 回执没有任务 ID。回读同一任务确认原生软删除。
        if (receipt?.message !== "success" || !flag((await rawDetail(session, id)).deleted))
          badReply();
        return;
      }
      if (action === "estimate") {
        const previous = hourCents(current.consumed);
        if (!Number.isFinite(previous)) badReply();
        admit();
        const raw = await session.request(`/tasks/${id}/estimate`, "POST", {
          date: [data.date],
          consumed: [data.consumed],
          left: [data.left],
          work: [data.work ?? ""],
        });
        // 历史工时也会增加累计消耗，但不一定覆盖当前的剩余工时。
        if (
          uint(raw?.id) !== id ||
          flag(raw.deleted) ||
          hourCents(raw.consumed) !== previous + hourCents(data.consumed)
        )
          badReply();
        return;
      }
      if (action === "finish") {
        if (!["wait", "doing", "pause"].includes(current.status)) fail(409, "任务已结束，请勿重复完成。");
        const actor = session.identity.profile.account;
        const unfinished = current.isTeam ? before.team.filter((row) => row.status !== "done") : [];
        const complete = !current.isTeam || unfinished.length === 1;
        const linear = before.mode === "linear";
        const previous = hourCents(current.consumed);
        if (current.isTeam && !Number.isFinite(previous)) badReply();
        if (linear && account(unfinished[0]) !== actor) fail(403, "当前串行工序不可完成。");
        if (complete) {
          const members = await executionAssignees(session, before.execution);
          const choices = await reviewers(session, current, members, signal);
          data.assignedTo = selectReviewer(choices, data.assignedTo, testers).account;
        } else {
          if (data.assignedTo) invalid();
          if (linear) {
            data.assignedTo = account(unfinished[1]);
            if (!data.assignedTo) badReply();
          }
        }
        admit();
        const raw = await session.request(`/tasks/${id}/finish`, "POST", data);
        const member = Object.values(raw?.team ?? {}).find((row) => account(row) === actor);
        if (
          uint(raw?.id) !== id ||
          flag(raw.deleted) ||
          raw.status !== (complete ? "done" : "doing") ||
          (complete && account(raw.finishedBy) !== actor) ||
          (current.isTeam && (member?.status !== "done" || hourCents(member.left) !== 0 ||
            hourCents(raw.consumed) !== previous + hourCents(data.currentConsumed)))
        )
          badReply();
        if (account(raw.assignedTo) !== (data.assignedTo ?? current.assignedTo)) {
          if (complete) fail(502, "禅道已完成任务，但未确认指派给测试人员，请核实指派，勿重复完成。");
          badReply();
        }
        return complete ? { status: "done", assignedTo: data.assignedTo } : { status: "doing" };
      }
      if (current.isTeam && (action === "start" || action === "restart")) {
        if (data.left <= 0) invalid();
        admit();
        const raw = await session.request(`/tasks/${id}/${action}`, "POST", data);
        // 原生写入回执保留两位小数，GET 详情会将团队成员工时舍入到一位。
        const actor = session.identity.profile.account;
        const member = Object.values(raw?.team ?? {}).find((row) => account(row) === actor);
        if (
          uint(raw?.id) !== id ||
          flag(raw.deleted) ||
          raw.status !== "doing" ||
          account(raw.assignedTo) !== current.assignedTo ||
          member?.status !== "doing" ||
          hourCents(member.consumed) !== hourCents(data.consumed) ||
          hourCents(member.left) !== hourCents(data.left)
        )
          badReply();
        return;
      }
      // start 的 REST 接口不会默认沿用指派人，assign 省略剩余工时也会触发校验或改动工时。
      const starting = action === "start" || action === "restart";
      if (starting) data.assignedTo = current.assignedTo;
      if (action === "activate" && data.left <= 0) invalid();
      if (action === "assignto" && data.left === undefined) {
        if (!hoursPattern.test(String(current.left))) invalid();
        data.left = Number(current.left);
      }
      const edit = action === "edit";
      if (edit) {
        if (Object.hasOwn(data, "desc")) {
          if (typeof before.desc !== "string") badReply();
          const original = normalizedDescription(before.desc);
          if (data.desc === original) delete data.desc;
          else if (
            original.length > TASK_DESCRIPTION_LIMIT ||
            data.descRevision !== descriptionRevision(original)
          )
            fail(409, "禅道任务描述已变更，请刷新后重新编辑。");
          delete data.descRevision;
        }
        const start = data.estStarted ?? current.estStarted;
        const end = data.deadline ?? current.deadline;
        if (
          (start && end && start > end) ||
          (current.isParent && Object.hasOwn(data, "estimate")) ||
          (Object.hasOwn(data, "type") && !Object.hasOwn(standardTaskTypes, current.type))
        )
          invalid();
      }
      const nextStatus = starting ? (data.left === 0 ? "done" : "doing") : wantedStatus[action];
      admit();
      const raw = await session.request(
        `/tasks/${id}${edit ? "" : action === "activate" ? "/active" : "/" + action}`,
        edit ? "PUT" : "POST",
        data,
      );
      // 部分原生动作的成功/失败字段不同；即使 HTTP 200，也不把原样返回的旧任务当作成功。
      if (
        uint(raw?.id) !== id ||
        flag(raw.deleted) ||
        (edit &&
          (raw.name !== data.name ||
            (Object.hasOwn(data, "type") && raw.type !== data.type) ||
            (Object.hasOwn(data, "pri") && uint(raw.pri) !== data.pri) ||
            planDates.some((key) => Object.hasOwn(data, key) && savedDay(raw[key]) !== data[key]) ||
            (Object.hasOwn(data, "estimate") &&
              hourCents(raw.estimate) !== hourCents(data.estimate)) ||
            (Object.hasOwn(data, "desc") &&
              (typeof raw.desc !== "string" || normalizedDescription(raw.desc) !== data.desc)))) ||
        (["assignto", "activate"].includes(action) &&
          account(raw.assignedTo) !== data.assignedTo) ||
        (starting && nextStatus === "doing" && account(raw.assignedTo) !== current.assignedTo) ||
        (action === "close" &&
          current.isTeam &&
          account(raw.closedBy) !== session.identity.profile.account) ||
        (nextStatus && raw.status !== nextStatus)
      )
        badReply();
    },
  };
}
