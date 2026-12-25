import { readFile } from "node:fs/promises";
import { isAutomaticMemoryPath, serveAutomaticMemory } from "./memory/automatic-api.mjs";
import { createModelApi, isModelApi } from "./model-api.mjs";
import { MODEL_USAGE_RANGES } from "./model-usage.mjs";
import { EMPLOYEE_SESSION_SECONDS, LoginBusy } from "./employees.mjs";
import { loginPage, memoryPage, modelsPage, modelSettings, scopes, stylesheet } from "./portal.mjs";
import { createPortalTools, PortalToolFault } from "./portal-tools.mjs";
import { TaskFault, ZenTaoBindingRequired } from "./zentao.mjs";
import {
  taskDetail,
  taskList,
  tasksPage,
  taskPage,
  taskBindingPage,
  tasksDisabledPage,
} from "./task-pages.mjs";
import { body as layout } from "./portal.mjs";
import { createGatewayAdmin } from "./admin.mjs";
import { GatewaySettingsFault, saveGatewaySettings } from "./settings-actions.mjs";
import { ModelManagementFault } from "../models/management.mjs";
import { modelSettingsPage, parseModelSettings } from "./model-settings-page.mjs";
import { createModelSubscriptions } from "./model-subscriptions.mjs";
import { parseVertexImport } from "./model-subscriptions-import.mjs";
import { subscriptionsPage, vertexImportErrorPage } from "./model-subscriptions-page.mjs";
import { clientReleasePath, serveClientRelease } from "./client-releases.mjs";
import { updatePath, serveUpdate } from "./managed-updates.mjs";

const brandIcon = await readFile(new URL("./valimart-petal.png", import.meta.url));

class Fault extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const reject = (status, msg) => {
  throw new Fault(status, msg);
};
const loopback = (hostname) => ["127.0.0.1", "[::1]"].includes(hostname);
export function publicOrigin(value) {
  const u = new URL(value);
  if (
    !["https:", "http:"].includes(u.protocol) ||
    u.pathname !== "/" ||
    u.username ||
    u.password ||
    u.search ||
    u.hash
  )
    throw new Error("Expected an HTTP or HTTPS gateway origin");
  return u;
}
function sessionCookieName(origin) {
  return new URL(origin).protocol === "https:" ? "__Host-huilima" : "huilima_local";
}
export function employeeSessionToken(req, origin) {
  const explicit = req.headers["x-valimart-session"];
  if (typeof explicit === "string" && /^[a-f\d]{64}$/i.test(explicit)) return explicit.toLowerCase();
  const name = sessionCookieName(origin);
  return (req.headers.cookie ?? "")
    .split(";")
    .map((value) => value.trim())
    .find((value) => value.startsWith(`${name}=`))
    ?.slice(name.length + 1);
}
const hasExplicitEmployeeSession = (req) => {
  const value = req.headers["x-valimart-session"];
  return typeof value === "string" && /^[a-f\d]{64}$/i.test(value);
};
const MAX_INPUT_BYTES = 32_768;
// JSON.parse silently collapses duplicate keys. Require exactly one string field on the wire.
const singleStringField =
  /^[\t\n\r ]*\{[\t\n\r ]*"(?:[^"\\]|\\.)*"[\t\n\r ]*:[\t\n\r ]*"(?:[^"\\]|\\.)*"[\t\n\r ]*\}[\t\n\r ]*$/u;
async function requestBody(req, res, maxBytes = MAX_INPUT_BYTES) {
  const tooLarge = () => {
    res.setHeader("Connection", "close");
    reject(413, "内容太长");
  };
  if (Number(req.headers["content-length"]) > maxBytes) tooLarge();
  let size = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) tooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}
async function form(req, res) {
  if (req.headers["content-type"]?.split(";")[0] !== "application/x-www-form-urlencoded")
    reject(415, "不支持的请求格式");
  // 共享编辑器允许有界 Markdown/JSON；登录与推理工具仍保持原 32KiB 限制。
  // URL 编码最坏可将 Unicode 字节扩大三倍，因此仅两个管理员分享路径放宽到 3MiB。
  const shareForm = /^\/admin\/settings\/(skills|mcp)(?:\?|$)/.test(req.url ?? "");
  // 数据库接入表单同时提交 PEM 与员工映射，给 URL 编码预留空间。
  const taskSettings = /^\/admin\/settings\/tasks(?:\?|$)/.test(req.url ?? "");
  return new URLSearchParams(
    (
      await requestBody(
        req,
        res,
        shareForm ? 3 * 1024 * 1024 : taskSettings ? 256 * 1024 : MAX_INPUT_BYTES,
      )
    ).toString("utf8"),
  );
}
async function toolJson(req, res) {
  if (req.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json")
    reject(415, "不支持的请求格式");
  const bytes = await requestBody(req, res);
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (singleStringField.test(text)) return new Map(Object.entries(JSON.parse(text)));
  } catch {
    // Invalid UTF-8 or JSON escapes use the same fixed input error.
  }
  reject(400, "请检查输入内容和长度。");
}
async function sessionJson(req, res) {
  if (req.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json")
    reject(415, "不支持的请求格式");
  const bytes = await requestBody(req, res);
  let value;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    reject(400, "请输入账号和密码。");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) reject(400, "请输入账号和密码。");
  const keys = Object.keys(value);
  if (keys.length !== 2 || !keys.includes("account") || !keys.includes("password")) reject(400, "请输入账号和密码。");
  if (typeof value.account !== "string" || typeof value.password !== "string")
    reject(400, "请输入账号和密码。");
  return [value.account, value.password];
}
async function taskActionForm(req, res) {
  const type = req.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase();
  if (type !== "application/json") return form(req, res);
  const bytes = await requestBody(req, res);
  let value;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    reject(400, "任务参数不正确。");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) reject(400, "任务参数不正确。");
  const entries = Object.entries(value);
  if (entries.length > 16) reject(400, "任务参数不正确。");
  const data = new URLSearchParams();
  for (const [name, field] of entries) {
    if (
      !/^[a-zA-Z][a-zA-Z0-9]*$/.test(name) ||
      name.length > 30 ||
      (typeof field !== "string" && typeof field !== "number") ||
      (typeof field === "number" && !Number.isFinite(field))
    )
      reject(400, "任务参数不正确。");
    data.append(name, String(field));
  }
  return data;
}
function scopeOf(value) {
  if (typeof value !== "string" || !Object.hasOwn(scopes, value)) reject(400, "未知的记忆范围");
  return value;
}
function isPortalActivity(pathname, method) {
  if (method === "GET") {
    return (
      ["/desk/", "/desk/memory", "/desk/models", "/desk/settings"].includes(pathname) ||
      pathname.startsWith("/desk/tasks") ||
      pathname.startsWith("/desk/settings/")
    );
  }
  return (
    method === "POST" &&
    (["/desk/recall", "/desk/note", "/desk/memory/note", "/desk/settings"].includes(pathname) ||
      pathname.startsWith("/desk/tasks/") ||
      pathname.startsWith("/desk/settings/") ||
      pathname.startsWith("/desk/tool-api/"))
  );
}
export function portalHandler({
  origin,
  clientReleaseHome,
  directory,
  modelUsage,
  memory,
  automaticMemory,
  memoryExtras,
  catalog,
  modelManagement,
  serveModelApi = createModelApi().serveModelApi,
  secrets,
  resourceOwners,
  localSetup,
  zentao,
  settingsAdmin,
  notices,
  modelRegistry,
  defaultModel,
}) {
  const u = publicOrigin(origin);
  const tools = createPortalTools(catalog, process.env, directory);
  const subscriptions = modelManagement && createModelSubscriptions(modelManagement.oauth);
  const csp =
    "default-src 'none'; style-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
  const sec = u.protocol === "https:";
  const name = sessionCookieName(u);
  const employeeCookie = (id, lifetime) =>
    `${name}=${id}; Path=/; HttpOnly; SameSite=Strict; ${lifetime}${sec ? "; Secure" : ""}`;
  const setCookie = (id, ttl) => employeeCookie(id, `Max-Age=${ttl}`);
  const admin = createGatewayAdmin({
    directory,
    modelUsage,
    localSetup,
    settingsAdmin,
    modelRegistry,
    defaultModel,
    catalog,
    tools,
    memory,
    automaticMemory,
    memoryExtras,
    zentao,
    modelManagement,
    origin: u.origin,
  });
  const canUseModelAdmin = Boolean(modelRegistry && defaultModel && catalog);
  const localLogin = loopback(u.hostname) || u.hostname === "localhost";
  const signedOutPage = (message) =>
    loginPage(message, {
      localSetup:
        localLogin &&
        (localSetup?.available() || (settingsAdmin && directory.setupStep() !== "complete")),
    });
  return async (req, res) => {
    const toolApi = /^\/desk\/tool-api\/v1\/(image|search)$/.exec(req.url?.split(/[?#]/, 1)[0]);
    const taskJson =
      req.headers.accept === "application/json" && /^\/desk\/tasks(?:[/?]|$)/.test(req.url ?? "");
    let activityToken;
    let portalActivity = false;
    let renewed = false;
    const renewActivity = () => {
      if (activityToken && !renewed && !res.destroyed) {
        renewed = directory.renewEmployeeSession(activityToken);
      }
    };
    const attachRenewalCookie = () => {
      if (!renewed || res.destroyed || res.headersSent) return;
      // 并行请求可能已延长会话，慢响应发送当前截止时间，不回写本请求准入时的期限。
      const expiration = directory.employeeSessionExpiration(activityToken);
      if (expiration !== undefined) {
        res.setHeader(
          "Set-Cookie",
          employeeCookie(activityToken, `Expires=${new Date(expiration).toUTCString()}`),
        );
      }
    };
    const send = (status, body = "", type = "text/plain; charset=utf-8", extra = {}) => {
      if (portalActivity && ((status >= 200 && status < 300) || status === 303)) renewActivity();
      if (status !== 401) attachRenewalCookie();
      res.writeHead(status, {
        "Content-Type": type,
        "Cache-Control": "no-store",
        "Content-Security-Policy": req.url?.startsWith("/admin/")
          ? csp + "; script-src 'self'; connect-src 'self'; object-src 'none'"
          : csp,
        "X-Content-Type-Options": "nosniff",
        // 同源表单需要真实 Origin；no-referrer 会让 Chromium 导航 POST 提交 Origin: null。
        "Referrer-Policy": "same-origin",
        ...extra,
      });
      res.end(body);
    };
    const html = (status, body, extra) => send(status, body, "text/html; charset=utf-8", extra);
    const json = (status, value) =>
      send(status, JSON.stringify(value), "application/json; charset=utf-8");
    const redirect = (location, cookie) =>
      send(303, "", "text/plain", {
        Location: location,
        ...(cookie ? { "Set-Cookie": cookie } : {}),
      });
    try {
      if (req.headers.host !== u.host || !req.url?.startsWith("/") || req.url.startsWith("//"))
        reject(400, "网关地址不符");
      const url = new URL(req.url, u);
      if (url.origin !== u.origin) reject(400, "网关地址不符");
      const { pathname, searchParams } = url;
      const method = req.method;
      if (clientReleaseHome && pathname.startsWith(updatePath)) {
        return await serveUpdate(clientReleaseHome, req, res, pathname.slice(updatePath.length));
      }
      if (clientReleaseHome && pathname.startsWith(clientReleasePath)) {
        return await serveClientRelease(
          clientReleaseHome,
          req,
          res,
          pathname.slice(clientReleasePath.length),
        );
      }
      const managementRoute =
        /^\/(desk|admin)\/settings\/models(?:\/(subscriptions(?:\/open)?))?$/.exec(pathname);
      const adminModelRoute = managementRoute?.[1] === "admin";
      if (
        !adminModelRoute &&
        (pathname === "/" || pathname === "/admin" || pathname.startsWith("/admin/"))
      )
        return await admin({ req, res, url, send, html, redirect, form });
      if (method === "GET" && pathname === "/healthz") return send(200, "ok");
      if (method === "GET" && (pathname === "/readyz/memory" || pathname === "/readyz/models")) {
        const service = pathname === "/readyz/memory" ? memory : catalog;
        const ready = await service?.ready();
        if (res.destroyed) return;
        if (ready === undefined) return send(404, "disabled");
        return ready ? send(200, "ok") : send(503, "unavailable");
      }
      if (method === "GET" && pathname === "/desk/valimart-petal.png")
        return send(200, brandIcon, "image/png");
      if (method === "GET" && pathname === "/desk/style.css")
        return send(200, stylesheet, "text/css; charset=utf-8");
      const token = adminModelRoute ? admin.authorize(req) : employeeSessionToken(req, u);
      const principal = () => directory.session(token, adminModelRoute ? "admin" : "employee");
      const explicitSession = !adminModelRoute && hasExplicitEmployeeSession(req);
      if (
        !adminModelRoute &&
        req.headers["x-huilima-session-renewal"] === "1" &&
        (!req.headers.origin || req.headers.origin === u.origin) &&
        !["cross-site", "same-site"].includes(req.headers["sec-fetch-site"])
      ) {
        activityToken = token;
        portalActivity = isPortalActivity(pathname, method);
      }
      if (method === "GET" && pathname === "/desk/session") return send(principal() ? 204 : 401);
      if (pathname === "/desk/api/session") {
        if (method === "GET") {
          const me = principal();
          if (!me) return json(401, { error: { message: "请重新登录公司网关。" } });
          return json(200, {
            employee: {
              employeeId: me.employeeId,
              displayName: me.displayName,
              roleId: me.roleId,
              writableScopes: me.writableScopes,
            },
            expiresAt: directory.employeeSessionExpiration(token) ?? null,
          });
        }
        if (method === "POST") {
          if (req.headers.origin && req.headers.origin !== u.origin) reject(403, "来源不匹配");
          if (["cross-site", "same-site"].includes(req.headers["sec-fetch-site"])) reject(403, "来源不匹配");
          const [accountValue, credentialValue] = await sessionJson(req, res);
          let id;
          try {
            id = await directory.login(accountValue, credentialValue, "employee", token);
          } catch (error) {
            if (error instanceof LoginBusy)
              return send(429, JSON.stringify({ error: { message: "请稍后再试" } }), "application/json; charset=utf-8", {
                "Retry-After": "60",
              });
            throw error;
          }
          if (!id) return json(401, { error: { message: "账号或密码不正确。" } });
          const me = directory.session(id, "employee");
          if (!me) return json(401, { error: { message: "账号或密码不正确。" } });
          return json(200, {
            token: id,
            expiresAt: directory.employeeSessionExpiration(id) ?? null,
            employee: {
              employeeId: me.employeeId,
              displayName: me.displayName,
              roleId: me.roleId,
              writableScopes: me.writableScopes,
            },
          });
        }
        if (method === "DELETE") {
          const me = principal();
          if (!me) return send(204);
          directory.logout(token);
          return send(204);
        }
        reject(405, "不支持的会话操作。");
      }
      if (isAutomaticMemoryPath(pathname))
        return await serveAutomaticMemory({
          req,
          res,
          url,
          origin: u.origin,
          principal,
          automation: automaticMemory,
          explicitSession,
          send,
        });
      // 记忆 JSON API（renderer 记忆页直取个人/岗位/公司 KRouter 记忆）。
      // 概览和召回只读取 session 对应 bank；写入按员工 writableScopes 限制。
      if (memory && (pathname === "/desk/memory" || pathname === "/desk/memory/note")) {
        const staffMember = principal();
        if (!staffMember) return send(401);
        const memScope = (value) => scopeOf(value ?? "personal");
        // 面板关闭后旧的 JSON 请求仍会占用 KRouter 直到超时。将本次连接的断开传入
        // 记忆服务，未确认的写入不自动重发。
        const controller = new AbortController();
        const cancel = () => controller.abort();
        res.once("close", cancel);
        try {
          if (method === "GET" && pathname === "/desk/memory") {
            const query = url.searchParams.get("query") ?? "";
            const scope = memScope(url.searchParams.get("scope"));
            if (query.length > 2048) reject(400, "查询过长。");
            const result = query.trim()
              ? await memory.recall(staffMember, scope, query, controller.signal)
              : await memory.overview(staffMember, scope, controller.signal);
            if (res.destroyed) return;
            return json(200, result);
          }
          if (method === "POST" && pathname === "/desk/memory/note") {
            if (!explicitSession && req.headers.origin !== u.origin) reject(403, "来源不匹配");
            const data = await form(req, res);
            if (res.destroyed) return;
            const scope = memScope(data.get("scope"));
            const text = data.get("text");
            const employee = principal();
            if (!employee) return send(401);
            if (!employee.writableScopes.includes(scope)) reject(403, "此范围为只读");
            if (typeof text !== "string" || !text.trim() || [...text].length > 500)
              reject(400, "记忆便笺须包含 1 至 500 个字符。");
            const result = await memory.remember(employee, scope, text, controller.signal);
            if (res.destroyed) return;
            return json(200, result);
          }
          reject(405, "不支持的记忆操作。");
        } catch (error) {
          if (res.destroyed) return;
          if (error.status) throw error;
          // 超时需要明确提示，不能误报为该员工没有记忆，更不能自动重发写请求。
          if (error.name === "TimeoutError" && method === "GET") return send(504, "记忆检索超时，请稍后重试。");
          if (error.code === "MEMORY_INDEX_REFRESHING" && method === "GET") return send(503, "记忆索引正在后台更新，请稍后重试。");
          return send(503, "记忆服务暂不可用。");
        } finally {
          res.off("close", cancel);
        }
      }
      // 网关下发的共享 skill/MCP 配置（specs：技能与 MCP 网关下发）。员工只读；
      // 内容由管理员在管理台登记并经 schema 校验，不携带管理凭据或密钥。
      if (method === "GET" && pathname === "/desk/share-config") {
        const staffMember = principal();
        if (!staffMember) return send(401);
        const shared = directory.shareConfig() ?? { mcpServers: [], skills: [] };
        // 5.0.14 会把缺失的请求头传成 undefined，导致工作台被停用。只补全下发格式，保留管理端原始配置。
        return json(200, {
          ...shared,
          mcpServers: shared.mcpServers.map((server) => ({ ...server, headers: server.headers ?? {} })),
        });
      }
      // 员工只读取自己的模型用量汇总；金额/Token 超出安全整数时按十进制字符串传输，
      // 避免 JSON.stringify 丢失精度。账本缺失或读取失败与真实的 0 明确区分。
      if (method === "GET" && pathname === "/desk/api/usage") {
        const staffMember = principal();
        if (!staffMember) return json(401, { error: { message: "请重新登录公司网关。" } });
        if (!modelUsage) return json(200, { state: "unavailable" });
        const requested = url.searchParams.get("range");
        const range = MODEL_USAGE_RANGES.includes(requested) ? requested : "30d";
        try {
          const [report, allTime] = await Promise.all([
            modelUsage.query(range, staffMember.employeeId),
            modelUsage.summary("all", staffMember.employeeId),
          ]);
          const body = JSON.stringify(
            {
              state: "ready",
              range,
              totals: report.totals,
              byDay: report.byDay,
              byModel: report.byModel,
              allTime,
            },
            (_, value) => (typeof value === "bigint" ? value.toString() : value),
          );
          return send(200, body, "application/json; charset=utf-8");
        } catch {
          return json(200, { state: "unavailable" });
        }
      }
      // 员工只读身份（客户端显示已登录员工信息）。不含凭据；未登录返回 401。
      if (method === "GET" && pathname === "/desk/me") {
        const me = principal();
        if (!me) return send(401);
        return json(200, {
          employeeId: me.employeeId,
          displayName: me.displayName,
          roleId: me.roleId,
          writableScopes: me.writableScopes,
        });
      }
      if (isModelApi(pathname))
        return await serveModelApi({
          req,
          res,
          send,
          url,
          origin: u.origin,
          catalog,
          modelUsage,
          resourceOwners,
          secrets,
          sessionToken: token,
          principal,
          renewActivity,
          attachRenewalCookie,
          explicitSession,
        });
      if (method !== "GET" && method !== "POST") reject(405, "不支持的操作");
      if (method === "POST" && !explicitSession && req.headers.origin !== u.origin) reject(403, "来源不匹配");
      if (method === "POST" && pathname === "/desk/login") {
        const data = await form(req, res);
        const id = await directory.login(data.get("account"), data.get("password"));
        if (!id) return html(401, signedOutPage("账号或密码不正确。"));
        directory.logout(token);
        return redirect("/desk/", setCookie(id, EMPLOYEE_SESSION_SECONDS));
      }
      if (method === "POST" && pathname === "/desk/logout") {
        directory.logout(token);
        return redirect("/desk/", setCookie("", 0));
      }
      const taskRoute = /^\/desk\/tasks(?:\/([1-9]\d{0,9})(?:\/([a-z]+))?)?$/.exec(pathname);
      const nativeTaskList = pathname === "/desk/tasks/native";
      const taskBinding = pathname === "/desk/tasks/binding";
      if (method === "GET" && pathname === "/desk/tools") return redirect("/desk/");
      if (
        !taskRoute &&
        !nativeTaskList &&
        !taskBinding &&
        !managementRoute &&
        !toolApi &&
        ![
          "/desk/",
          "/desk/me",
          "/desk/memory",
          "/desk/memory/note",
          "/desk/share-config",
          "/desk/recall",
          "/desk/note",
          "/desk/models",
          "/desk/settings",
          "/desk/notices",
          "/desk/notices/ack",
        ].includes(pathname)
      )
        reject(404, "未找到");
      const staff = principal();
      const canManageTasks = Boolean(settingsAdmin && staff?.employeeId === settingsAdmin);
      if (method === "GET" && pathname === "/desk/") {
        if (!staff) return html(200, signedOutPage());
        return html(
          200,
          memoryPage(staff, memory ? scopeOf(searchParams.get("scope") ?? "personal") : undefined, {
            memoryEnabled: Boolean(memory),
            canManageTasks,
            flash: searchParams.get("saved") === "1" ? "记忆已保存。" : "",
          }),
        );
      }
      if (!staff) {
        if (adminModelRoute) {
          if (method === "GET") return redirect("/admin/");
          reject(403, "请先登录管理台。");
        }
        if (toolApi || taskJson) reject(401, "请重新登录。");
        return html(401, signedOutPage("请重新登录。"));
      }
      if (toolApi) {
        const [, tool] = toolApi;
        if (req.url !== pathname) reject(400, "工具只接受 JSON 输入。");
        if (method !== "POST") reject(405, "不支持的工具操作。");
        const controller = new AbortController();
        const cancel = () => controller.abort();
        res.once("close", cancel);
        try {
          const data = await toolJson(req, res);
          if (res.destroyed) return;
          if (!principal()) reject(401, "请重新登录。");
          const result = await tools.run(tool, staff.employeeId, data, controller.signal);
          if (res.destroyed) return;
          if (!principal()) reject(401, "请重新登录。");
          if (tool === "image") return send(200, result, "image/png");
          return json(200, { results: result });
        } catch (error) {
          if (!(error instanceof PortalToolFault)) throw error;
          if (res.destroyed) return;
          if (!principal()) reject(401, "请重新登录。");
          throw error;
        } finally {
          res.off("close", cancel);
        }
      }
      if (managementRoute) {
        const base = adminModelRoute ? "/admin" : "/desk";
        const modelsPath = `${base}/settings/models`;
        const subscriptionsPath = `${modelsPath}/subscriptions`;
        if (!canManageTasks) reject(403, "只有网关管理员可以管理模型。");
        if (!modelManagement) reject(503, "尚未启用模型管理。");
        const admit = () => {
          if (principal()?.employeeId !== settingsAdmin) reject(401, "请重新登录。");
        };
        const controller = new AbortController();
        const cancel = () => controller.abort();
        res.once("close", cancel);
        try {
          const context = { admit, signal: controller.signal };
          if (managementRoute[2] === "subscriptions/open") {
            if (method !== "GET") reject(405, "不支持的授权操作。");
            if (searchParams.size !== 1 || !searchParams.has("flow"))
              reject(400, "无效的订阅授权请求。");
            admit();
            const authorizationUrl = subscriptions.open(token, searchParams.get("flow"));
            if (req.headers.accept === "application/json")
              return json(200, { url: authorizationUrl });
            return send(303, "", "text/plain", {
              Location: authorizationUrl,
              "Referrer-Policy": "no-referrer",
            });
          }
          if (managementRoute[2] === "subscriptions") {
            const imported = adminModelRoute && method === "GET" && url.search === "?imported=1";
            if (searchParams.size && !imported) reject(400, "无效的订阅授权请求。");
            if (method === "POST") {
              const contentType = req.headers["content-type"];
              if (contentType?.split(";", 1)[0].trim().toLowerCase() === "multipart/form-data") {
                if (!adminModelRoute) reject(403, "请先登录管理台。");
                try {
                  const upload = await parseVertexImport(await requestBody(req, res), contentType);
                  await modelManagement.subscriptions.importVertex(upload, context);
                } catch (error) {
                  if (res.destroyed) return;
                  admit();
                  if (
                    !(error instanceof Fault || error instanceof ModelManagementFault) ||
                    ![400, 413, 422, 503].includes(error.status) ||
                    !req.headers.accept?.includes("text/html")
                  )
                    throw error;
                  return html(
                    error.status,
                    vertexImportErrorPage(subscriptionsPath, error.message),
                  );
                }
                admit();
                return redirect(`${subscriptionsPath}?imported=1`);
              }
              const data = await form(req, res);
              admit();
              if (data.get("action") === "set-disabled")
                await modelManagement.subscriptions.setDisabled(data, context);
              else await subscriptions.act(token, data, context);
              admit();
              return redirect(subscriptionsPath);
            }
            const [state, accounts] = await Promise.all([
              subscriptions.view(token, context),
              modelManagement.subscriptions.list(context).catch((error) => {
                if (!(error instanceof ModelManagementFault) || error.status !== 503) throw error;
                return undefined;
              }),
            ]);
            admit();
            return html(200, subscriptionsPage({ ...state, accounts, imported }, base));
          }
          if (method === "POST") {
            if (searchParams.size) reject(400, "无效的模型管理请求。");
            const data = await form(req, res);
            admit();
            await modelManagement.change(parseModelSettings(data), context);
            admit();
            return redirect(`${modelsPath}?saved=1`);
          }
          const snapshot = await modelManagement.list(context);
          admit();
          return html(200, modelSettingsPage(snapshot, searchParams.get("saved") === "1", base));
        } finally {
          res.off("close", cancel);
        }
      }
      if (pathname === "/desk/settings") {
        if (!canManageTasks) reject(403, "只有网关管理员可以更改设置。");
        if (method === "POST") {
          await saveGatewaySettings(await form(req, res), {
            directory,
            catalog,
            modelRegistry,
            defaultModel,
            tasks: zentao.tasks(),
            secure: sec,
            admitted: () => Boolean(principal()),
          });
          return redirect("/desk/settings");
        }
        const enabled = directory.taskChannel() === "zentao";
        const channelForm = `<form method="post" action="/desk/settings"><input type="hidden" name="mode" value="channel"><label>公司任务渠道<select name="channel"><option value="off" ${enabled ? "" : "selected"}>关闭</option><option value="zentao" ${enabled ? "selected" : ""} ${zentao.tasks() ? "" : "disabled"}>禅道</option></select></label><button>保存渠道</button></form>`;
        const modelsSection = canUseModelAdmin
          ? modelSettings(modelRegistry.listEndpoints(), await catalog.entries())
          : "";
        if (!principal()) reject(401, "请重新登录。");
        const managementLink = modelManagement
          ? '<nav aria-label="网关管理"><a href="/desk/settings/models">模型管理</a></nav>'
          : "";
        return html(
          200,
          layout(
            `<a href="/desk/">返回公司盘</a><h1>网关设置</h1>${managementLink}${channelForm}${modelsSection}`,
          ),
        );
      }
      const admit = () => {
        if (!zentao.tasks() || directory.taskChannel() !== "zentao")
          reject(503, "禅道任务渠道未启用。");
        if (!principal()) reject(401, "请重新登录。");
      };
      if (taskBinding) {
        if (method === "GET" && (!zentao.tasks() || directory.taskChannel() !== "zentao"))
          return taskJson
            ? json(200, { kind: "disabled", connected: zentao.configured() })
            : html(200, tasksDisabledPage({ connected: zentao.configured() }));
        admit();
        const tasks = zentao.tasks();
        if (!tasks.bind) {
          if (method !== "GET") reject(403, "数据库模式由管理员配置禅道账号映射。");
          if (taskJson)
            return json(403, {
              kind: "binding",
              canBind: false,
              message: "请联系管理员配置禅道账号映射。",
            });
          return html(
            200,
            taskBindingPage({
              databaseMode: true,
              message: "数据库模式由管理员配置禅道账号映射。",
            }),
          );
        }
        if (method === "GET")
          return taskJson ? json(200, { kind: "binding", canBind: true }) : html(200, taskBindingPage({ form: true }));
        const controller = new AbortController();
        res.once("close", () => controller.abort());
        try {
          await tasks.bind(
            staff,
            await form(req, res),
            () => {
              admit();
              if (zentao.tasks() !== tasks) reject(409, "禅道配置已更新，请重新绑定。");
            },
            controller.signal,
          );
          return taskJson ? json(200, { kind: "saved" }) : redirect("/desk/tasks");
        } catch (error) {
          if (res.destroyed || res.headersSent) return;
          const expected = error instanceof Fault || error instanceof TaskFault;
          if (taskJson) throw error;
          return html(
            expected ? error.status : 503,
            taskBindingPage({
              form: true,
              message: expected ? error.message : "禅道暂不可用，请稍后重试。",
            }),
          );
        }
      }
      if (pathname === "/desk/notices" || pathname === "/desk/notices/ack") {
        admit();
        if (!notices || zentao.current()?.database) reject(503, "指派提醒尚未启用。");
        const tasks = zentao.tasks();
        const admitNotices = () => {
          admit();
          if (zentao.tasks() !== tasks) reject(409, "禅道接入已更新，请刷新后重试。");
        };
        const controller = new AbortController();
        res.once("close", () => controller.abort());
        if (method === "GET" && pathname === "/desk/notices") {
          const result = await notices.list(staff, admitNotices, controller.signal);
          admitNotices();
          return send(200, JSON.stringify(result), "application/json; charset=utf-8");
        }
        if (method !== "POST" || pathname !== "/desk/notices/ack")
          reject(405, "不支持的通知操作。");
        const data = await form(req, res),
          id = Number(data.get("id"));
        if (
          data.size !== 1 ||
          !/^[1-9]\d*$/.test(data.get("id") ?? "") ||
          !Number.isSafeInteger(id)
        )
          reject(400, "无效的通知编号。");
        admitNotices();
        await notices.ack(staff, id, admitNotices, controller.signal);
        return send(204);
      }
      if (taskRoute || nativeTaskList) {
        const [, id, action] = taskRoute ?? [];
        // 渠道关闭或禅道未接入时，列表给带返回链接的引导页而非裸 503（spec：渠道未启用时的任务页）。
        // 详情、操作与原页入口仍按权限失败关闭。
        if (
          method === "GET" &&
          pathname === "/desk/tasks" &&
          !id &&
          !action &&
          (!zentao.tasks() || directory.taskChannel() !== "zentao")
        ) {
          const connected = zentao.configured();
          if (taskJson) return json(200, { kind: "disabled", connected });
          return html(200, tasksDisabledPage({ connected }));
        }
        admit();
        const tasks = zentao.tasks();
        const admitCurrent = () => {
          admit();
          if (zentao.tasks() !== tasks) reject(409, "禅道接入已更新，请刷新后重试。");
        };
        const controller = new AbortController();
        res.once("close", () => controller.abort());
        if (nativeTaskList || action === "native") {
          if (method !== "GET") reject(405, "不支持的任务操作。");
          if (searchParams.size) reject(400, "无效的禅道原页请求。");
          const target = await tasks.nativeTaskUrl(staff, id, controller.signal);
          admitCurrent();
          return json(200, { url: target });
        }
        if (method === "GET" && !action) {
          let result;
          try {
            result = id
              ? await tasks.get(staff, id, controller.signal)
              : await tasks.list(staff, searchParams.get("page") ?? 1, controller.signal);
          } catch (error) {
            if (!(error instanceof ZenTaoBindingRequired)) throw error;
            admitCurrent();
            if (taskJson)
              return json(403, {
                kind: "binding",
                canBind: Boolean(tasks.bind),
                message: error.message,
              });
            return html(
              403,
              taskBindingPage({ message: error.message, databaseMode: !tasks.bind }),
            );
          }
          admitCurrent();
          if (taskJson) return json(200, id ? taskDetail(result) : taskList(result));
          return html(
            200,
            id
              ? taskPage(result)
              : tasksPage(result, { updated: searchParams.get("updated") === "1" }),
          );
        }
        if (method !== "POST" || !action) reject(405, "不支持的任务操作。");
        const data = await taskActionForm(req, res);
        admitCurrent();
        const receipt = await tasks.act(staff, id, action, data, admitCurrent, controller.signal);
        admitCurrent();
        if (taskJson) return json(200, { kind: "saved", ...receipt });
        return redirect("/desk/tasks?updated=1");
      }
      if (method === "GET" && pathname === "/desk/models") {
        if (!catalog) reject(503, "管理员尚未配置模型服务。");
        return html(200, modelsPage(await catalog.entries()));
      }
      if (method !== "POST" || !["/desk/recall", "/desk/note"].includes(pathname))
        reject(405, "不支持的操作");
      if (!memory) reject(503, "工作记忆尚未启用。");
      const data = await form(req, res),
        scope = scopeOf(data.get("scope")),
        text = data.get("text");
      if (!text?.trim() || [...text].length > (pathname === "/desk/note" ? 500 : 2048))
        reject(400, "内容为空或太长");
      const controller = new AbortController();
      res.once("close", () => controller.abort());
      if (pathname === "/desk/note") {
        if (!staff.writableScopes.includes(scope)) reject(403, "此范围为只读");
        await memory.remember(staff, scope, text, controller.signal);
        return redirect(`/desk/?scope=${scope}&saved=1`);
      }
      const lookup = await memory.recall(staff, scope, text, controller.signal);
      return html(200, memoryPage(staff, scope, { lookup, canManageTasks }));
    } catch (error) {
      if (res.destroyed || res.headersSent) return;
      if (toolApi) {
        if (error instanceof Fault || error instanceof PortalToolFault)
          return json(error.status, { error: { message: error.message } });
        return json(503, { error: { message: "工具服务暂不可用。" } });
      }
      if (taskJson) {
        const expected = error instanceof Fault || error instanceof TaskFault;
        return json(expected ? error.status : 503, {
          kind: error instanceof Fault && error.status === 401 ? "signed-out" : "error",
          message: expected ? error.message : "禅道暂不可用，请稍后重试。",
          ...(expected && [403, 404].includes(error.status) && { unavailable: true }),
        });
      }
      if (error instanceof LoginBusy)
        return send(429, "请稍后再试", "text/plain; charset=utf-8", { "Retry-After": "60" });
      if (
        error instanceof Fault ||
        error instanceof TaskFault ||
        error instanceof GatewaySettingsFault ||
        error instanceof ModelManagementFault
      )
        return send(error.status, error.message);
      return send(503, "网关服务暂不可用。如刚提交记忆，请先核实结果再重试。");
    }
  };
}
