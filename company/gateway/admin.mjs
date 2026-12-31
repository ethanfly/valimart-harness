import { AutomaticMemoryFault } from "./memory/automatic.mjs";
import { createHash } from "node:crypto";
import { adminStylesheet, renderAdmin } from "./admin-pages.mjs";
import { modelManagementScript } from "./model-management-script.mjs";
import { shareManagementScript } from "./share-management-script.mjs";
import { saveSharedManagement, SharedManagementFault } from "./share-management.mjs";
import { LoginBusy, SESSION_SECONDS } from "./employees.mjs";
import { MODEL_USAGE_RANGES } from "./model-usage.mjs";
import { PortalToolFault } from "./portal-tools.mjs";
import { zenTaoMappingAccounts, zenTaoMappingRevision } from "./zentao-database.mjs";
import {
  GatewaySettingsFault,
  discoverGatewayModels,
  saveGatewaySettings,
  saveSetupServices,
} from "./settings-actions.mjs";

// 使用量筛选沿用员工目录的账号格式；无效值以无数据状态呈现，不回显目录以外的信息。
const usageEmployeeId = /^[\p{L}\p{N}_.@-]{1,100}$/u;

export function createGatewayAdmin({
  directory,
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
  modelUsage,
  origin,
}) {
  const secure = new URL(origin).protocol === "https:";
  const cookieName = secure ? "__Secure-valimart_admin" : "valimart_admin_local";
  const cookie = (value, ttl) =>
    `${cookieName}=${value}; Path=/admin; HttpOnly; SameSite=Strict; Max-Age=${ttl}${secure ? "; Secure" : ""}`;
  const tokenFor = (req) =>
    (req.headers.cookie ?? "")
      .split(";")
      .map((value) => value.trim())
      .find((value) => value.startsWith(cookieName + "="))
      ?.slice(cookieName.length + 1);
  const valid = (token) =>
    Boolean(settingsAdmin && directory.session(token, "admin")?.employeeId === settingsAdmin);
  const currentPath = () =>
    directory.setupStep() === "complete" ? "/admin/" : `/admin/setup/${directory.setupStep()}`;
  const setupAvailable = () => Boolean(localSetup?.available());
  // 使用量账本可能未注入或读取失败；失败必须与真实的 0 区分（网关员工使用量统计规格）。
  async function readUsage(read) {
    if (!modelUsage) return undefined;
    try {
      return await read();
    } catch {
      return undefined;
    }
  }
  // 概览只取全历史汇总，不展开按日/按模型/按员工分组。
  async function usageOverview() {
    const totals = await readUsage(() => modelUsage.summary("all"));
    return totals ? { state: "ready", totals } : { state: "unavailable" };
  }
  const wizardEndpoint =
    settingsAdmin && modelRegistry ? directory.setupEndpointStore() : undefined;
  const hasSubscriptions = Boolean(modelManagement);
  // 原来每个管理页都扫描两次端点并逐一读取修订号。按页面取数，只有模型表单和向导核对需要快照。
  const endpointSettings = () => {
    const snapshots = modelRegistry?.listEndpointSnapshots() ?? [];
    return {
      endpoints: snapshots.map(({ entry }) => entry),
      endpointRevisions: Object.fromEntries(
        snapshots.map(({ entry, revision }) => [entry.endpoint, revision]),
      ),
      modelCapacityDefaults: defaultModel?.getLimits?.() ?? {},
    };
  };
  const serviceStatus = () => ({
    channel: directory.taskChannel(),
    memoryEnabled: Boolean(memory),
    taskAvailable: zentao?.configured() ?? false,
  });
  const sharedSettings = () => ({
    shareConfig: directory.shareConfig() ?? { skills: [], mcpServers: [] },
  });
  const taskSettings = () => ({
    zentaoConfig: zentao?.current() ?? null,
    zentaoRestConfig: directory.zentaoConfig(),
    zentaoManagedByEnv: zentao?.managedByEnv ?? false,
  });
  const setupServices = () => ({
    ...serviceStatus(),
    endpoints: modelRegistry?.listEndpoints() ?? [],
    wizard: true,
    wizardEndpoint: wizardEndpoint?.get(),
  });
  // 整理模型只接受目录中的精确公共 ID，且必须是文本聊天模型。
  async function maintenanceModelChoice(requested, saved, admitted) {
    if (!admitted()) throw new GatewaySettingsFault(401, "请重新登录。");
    let directory;
    try {
      directory = await catalog?.entries("chat");
    } catch {
      directory = undefined;
    }
    if (!admitted()) throw new GatewaySettingsFault(401, "请重新登录。");
    const model = directory?.models?.find((entry) => entry.id === requested);
    if (model && model.protocol !== "images") return model.id;
    // 目录暂时不可用时，只允许原样保留已经保存的选择。
    if (saved === requested) return saved;
    throw new GatewaySettingsFault(400, "请选择当前可用的聊天模型。");
  }
  function reviewSettings() {
    // 保持原核对字段和顺序，旧设置入口和重启前的修改也会进入确认校验。
    const data = {
      adminId: settingsAdmin,
      ...endpointSettings(),
      ...serviceStatus(),
      hasSubscriptions,
      ...sharedSettings(),
      ...taskSettings(),
      defaultModelId: defaultModel?.get() ?? null,
    };
    return { ...data, revision: createHash("sha256").update(JSON.stringify(data)).digest("hex") };
  }
  async function handle({ req, res, url, send, html, redirect, form }) {
    const { pathname, searchParams } = url;
    const post = req.method === "POST";
    const discovery = pathname === "/admin/settings/endpoints/discover";
    const json = (status, value) =>
      send(status, JSON.stringify(value), "application/json; charset=utf-8");
    const discoveryError = (status, message) => json(status, { error: { message } });
    if (req.method !== "GET" && !post)
      return discovery ? discoveryError(405, "请使用 POST 发现模型。") : send(405);
    if (post && req.headers.origin !== origin)
      return discovery
        ? discoveryError(403, "请求来源与网关不一致。")
        : send(403, "请求来源与网关不一致。");
    if (!post && ["/", "/admin"].includes(pathname)) return redirect("/admin/");
    if (!post && pathname === "/admin/style.css")
      return send(200, adminStylesheet, "text/css; charset=utf-8");
    if (!post && pathname === "/admin/share-management.js")
      return send(200, shareManagementScript, "text/javascript; charset=utf-8");
    if (!post && pathname === "/admin/model-management.js")
      return send(200, modelManagementScript, "text/javascript; charset=utf-8");
    const page = (view, data = {}, status = 200) => html(status, renderAdmin(view, data));
    if (!settingsAdmin)
      return discovery
        ? discoveryError(403, "请先登录管理台。")
        : post
          ? send(403)
          : page("unconfigured", {}, 503);
    if (!directory.hasEmployee(settingsAdmin) && directory.hasEmployees())
      return discovery
        ? discoveryError(403, "请先登录管理台。")
        : page("unconfigured", { adminId: settingsAdmin }, post ? 403 : 503);
    const token = tokenFor(req);
    const admitted = () => valid(token);
    const settings = {
      directory,
      modelRegistry,
      defaultModel,
      catalog,
      tasks: zentao?.tasks(),
      zentao,
      admitted,
      wizardEndpoint,
    };
    if (pathname === "/admin/login" || pathname === "/admin/setup/account") {
      const first = pathname === "/admin/setup/account";
      const view = first ? "setup-account" : "login";
      if (!post && admitted()) return redirect(currentPath());
      if (first !== setupAvailable()) {
        if (post) return send(409, "网关配置状态已更新，请重新打开管理台。");
        return redirect(first ? "/admin/login" : "/admin/setup/account");
      }
      const accountView = { adminId: settingsAdmin, codeLocation: localSetup?.codeLocation };
      if (!post) return page(view, {
        ...accountView,
        notice: !first && searchParams.get("reset") === "1" ? "管理员密码已重置，请使用新密码登录。" : undefined,
      });
      const data = await form(req, res);
      if (first && !(await localSetup.enroll(data)))
        return page(
          view,
          {
            ...accountView,
            error: "请确认两次输入的密码相同且至少有 12 个字符。",
          },
          400,
        );
      const account = first ? settingsAdmin : data.get("account");
      let session;
      try {
        if (account === settingsAdmin)
          session = await directory.login(account, data.get("password"), "admin", token);
      } catch (error) {
        if (!(error instanceof LoginBusy)) throw error;
        res.setHeader("Retry-After", "60");
        return page("login", { adminId: settingsAdmin, error: "尝试次数过多，请稍后再试。" }, 429);
      }
      if (!session)
        return page("login", { adminId: settingsAdmin, error: "管理员账号或密码不正确。" }, 401);
      return redirect(currentPath(), cookie(session, SESSION_SECONDS));
    }
    if (post && pathname === "/admin/logout") {
      directory.logout(token, "admin");
      return redirect("/admin/", cookie("", 0));
    }
    if (!admitted())
      return discovery
        ? discoveryError(403, "请先登录管理台。")
        : post
          ? send(403, "请先登录管理台。")
          : redirect(setupAvailable() ? "/admin/setup/account" : "/admin/login");
    if (!post && pathname === "/admin/") {
      if (directory.setupStep() !== "complete") return redirect(currentPath());
      const usage = await usageOverview();
      // 账本查询可能为异步；await 后复验会话，与设置页现有习惯一致，避免撤销后投递迟到结果。
      if (!admitted()) return send(401);
      return page("overview", {
        adminId: settingsAdmin,
        endpointCount: modelRegistry?.countEndpoints() ?? 0,
        ...serviceStatus(),
        hasSubscriptions,
        usage,
      });
    }
    if (pathname.startsWith("/admin/setup/") && directory.setupStep() === "complete")
      return post ? send(409, "首次配置已经完成。") : redirect("/admin/");
    if (pathname === "/admin/setup/services") {
      if (!post) return page("services", setupServices());
      const data = await form(req, res);
      if (!admitted()) return send(401);
      try {
        saveSetupServices(data, settings);
      } catch (error) {
        if (!(error instanceof GatewaySettingsFault)) throw error;
        if (error.status === 401) return send(401);
        return page("services", { ...setupServices(), error: error.message }, error.status);
      }
      return redirect("/admin/setup/review");
    }
    if (!post && pathname === "/admin/setup/review")
      return directory.setupStep() === "review"
        ? page("review", reviewSettings())
        : redirect(currentPath());
    if (post && pathname === "/admin/setup/finish") {
      const revision = (await form(req, res)).get("revision");
      const updated = directory.writeTransaction(() => {
        if (!admitted()) throw new GatewaySettingsFault(401, "请重新登录。");
        if (directory.setupStep() !== "review")
          throw new GatewaySettingsFault(409, "请先完成服务配置。");
        const current = reviewSettings();
        if (current.revision !== revision) return current;
        directory.setSetupStep("complete");
        wizardEndpoint?.clear();
      });
      if (updated)
        return page("review", { ...updated, error: "请重新核对当前配置，再确认启用。" }, 409);
      return redirect("/admin/");
    }
    if (directory.setupStep() !== "complete")
      return discovery
        ? discoveryError(409, "请先完成首次配置。")
        : post
          ? send(409, "请先完成首次配置。")
          : redirect(currentPath());
    if (discovery) {
      if (!post) return discoveryError(405, "请使用 POST 发现模型。");
      try {
        return json(200, await discoverGatewayModels(await form(req, res), settings));
      } catch (error) {
        if (!(error instanceof GatewaySettingsFault)) throw error;
        return discoveryError(error.status, error.message);
      }
    }
    const service = /^\/admin\/settings\/(endpoints|memory|tasks|skills|mcp)$/.exec(pathname)?.[1];
    const legacy = pathname === "/admin/settings";
    if (legacy && !post) return redirect("/admin/settings/endpoints");
    if (service || legacy) {
      const view = service ?? "endpoints";
      const route = `/admin/settings/${view}`;
      let openMappings = view === "tasks" && searchParams.get("mapping") === "1";
      const show = async (status = 200, error) => {
        const models = view === "endpoints" ? await catalog?.entries("admin") : undefined;
        // 目录不可用时保留页面与已保存选择，不把探测失败变成管理页故障。
        let memoryCatalog;
        if (view === "memory") {
          try {
            memoryCatalog = (await catalog?.entries("chat")) ?? { models: [] };
          } catch {
            memoryCatalog = { models: [], unavailable: true };
          }
        }
        let zentaoMappings;
        const taskOwner = view === "tasks" ? zentao?.tasks() : null;
        const connection = view === "tasks" && !zentao?.managedByEnv ? directory.zentaoDatabaseConfig()?.database : null;
        if (openMappings && connection) {
          try {
            const accounts = await zenTaoMappingAccounts(connection);
            if (taskOwner !== zentao.tasks()) return redirect(route);
            const employees = [];
            for (let after = "";;) {
              const batch = directory.listEmployees(after);
              employees.push(...batch);
              if (batch.length < 51) break;
              after = batch.at(-1).employeeId;
            }
            zentaoMappings = { accounts, employees, mappings: connection.mappings, revision: zenTaoMappingRevision(connection) };
          } catch {
            error ||= "暂时无法读取禅道账号，请检查数据库连接后重试。";
            if (status === 200) status = 502;
          }
        }
        const extras = view === "memory" ? await memoryExtras?.status() : undefined;
        if (!admitted()) return send(401);
        return page(
          view,
          {
            hasSubscriptions,
            ...(view === "endpoints" && endpointSettings()),
            ...(view === "tasks" && { ...serviceStatus(), ...taskSettings() }),
            ...((view === "skills" || view === "mcp") && sharedSettings()),
            zentaoMappings,
            catalog: models,
            portalTools: view === "endpoints" ? tools?.settings() : undefined,
            memoryEnabled: Boolean(memory),
            memoryAutomation: view === "memory" ? automaticMemory?.adminStatus() : undefined,
            memoryCatalog,
            memoryExtras: extras,
            wizard: false,
            error,
            notice: !error
              ? ({
                  started: "检索增强任务已启动，可刷新查看进度。",
                  cancelled: "已请求取消检索增强任务，可刷新查看状态。",
                  maintenance: "整理任务已提交，可刷新查看进度。",
                }[view === "memory" ? searchParams.get("memoryAction") : ""] ??
                (searchParams.get("saved") === "1" ? "设置已保存。" : undefined))
              : undefined,
          },
          status,
        );
      };
      if (!post) return await show();
      let preview = false;
      try {
        const data = await form(req, res);
        if (!admitted()) return send(401);
        if (view === "endpoints" && data.get("mode") === "portal-tools") {
          const available = (await catalog?.entries("admin"))?.models ?? [];
          tools.save(data, available, admitted);
        } else if (view === "memory") {
          if (!automaticMemory) throw new GatewaySettingsFault(503, "自动记忆服务暂不可用。");
          if (!["automatic-memory", "krouter-extras"].includes(data.get("mode")))
            throw new GatewaySettingsFault(400, "工作记忆操作无效。");
          if (data.get("mode") === "krouter-extras") {
            if (!memoryExtras) throw new GatewaySettingsFault(503, "KRouter 检索增强不可用。");
            try {
              const action = data.get("action");
              if (action === "install" || action === "rebuild") {
                const result = await memoryExtras.start(action);
                // owner 会返回 busy；不能把拒绝启动误报成保存成功（自动记忆规格）。
                if (result?.error === "busy")
                  throw new GatewaySettingsFault(
                    409,
                    "已有检索增强任务正在运行，请等待完成或取消任务。",
                  );
                return redirect(`${route}?memoryAction=started`);
              } else if (action === "cancel") {
                await memoryExtras.cancel();
                return redirect(`${route}?memoryAction=cancelled`);
              } else if (action === "settings") {
                // 禁用控件仍可能被旧页面或手工请求提交，服务端同样检查运行状态。
                if ((await memoryExtras.status()).running)
                  throw new GatewaySettingsFault(
                    409,
                    "检索增强任务正在运行，请等待完成或取消后再保存设置。",
                  );
                await memoryExtras.configure({
                  semantic: data.get("semantic") === "on",
                  rerank: data.get("rerank") === "on",
                });
                // configure 的 onChanged 已负责重启，管理页不能再触发第二次。
              } else throw new GatewaySettingsFault(400, "检索增强操作无效。");
            } catch (error) {
              if (error instanceof GatewaySettingsFault) throw error;
              if (error?.status === 409 || error?.statusCode === 409)
                throw new GatewaySettingsFault(409, "检索增强尚未就绪，请先安装对应依赖和模型。");
              throw new GatewaySettingsFault(503, "KRouter 检索增强操作失败，请查看状态后重试。");
            }
          } else if (data.get("action") === "run-now") {
            automaticMemory.runNow();
            return redirect(`${route}?memoryAction=maintenance`);
          } else if (data.get("action") === "save") {
            // 缺省字段保留已保存模型；显式空值恢复跟随默认。
            const next = {
              recall: data.get("recall") === "on",
              ...(data.has("decisionControl") && automaticMemory.capabilities.record
                ? { decision: data.get("decision") === "on" }
                : {}),
              ...(data.has("thinkingControl") && automaticMemory.capabilities.record
                ? {
                    decisionDisableThinking: data.get("decisionDisableThinking") === "on",
                    maintenanceDisableThinking: data.get("maintenanceDisableThinking") === "on",
                  }
                : {}),
              record: data.get("record") === "on",
              distill: data.get("distill") === "on",
              maintain: data.get("maintain") === "on",
              intervalHours: Number(data.get("intervalHours")),
            };
            if (data.has("maintenanceModel")) {
              const requested = data.get("maintenanceModel");
              const saved = automaticMemory.settings().maintenanceModelId;
              next.maintenanceModelId = requested
                ? await maintenanceModelChoice(requested, saved, admitted)
                : null;
            }
            if (data.has("decisionModel")) {
              const requested = data.get("decisionModel");
              const saved = automaticMemory.settings().decisionModelId;
              next.decisionModelId = requested
                ? await maintenanceModelChoice(requested, saved, admitted)
                : null;
            }
            if (!admitted()) return send(401);
            automaticMemory.configure(next);
          } else throw new GatewaySettingsFault(400, "自动记忆操作无效。");
        } else if (view === "skills" || view === "mcp") {
          saveSharedManagement(data, { directory, admitted }, view);
        } else {
          const mode = data.get("mode") ?? (data.has("channel") ? "channel" : null);
          openMappings = view === "tasks" && mode === "zentao-mappings";
          if (
            !legacy &&
            !(
              (view === "endpoints" && mode === "model") ||
              (view === "tasks" && ["zentao", "zentao-database", "zentao-mappings", "channel"].includes(mode))
            )
          )
            throw new GatewaySettingsFault(400, "请在对应的服务页面提交设置。");
          preview = mode === "model" && data.get("action") === "pull-models";
          const result = await saveGatewaySettings(data, settings);
          if (result) return json(200, result);
        }
      } catch (error) {
        if (
          !(error instanceof GatewaySettingsFault) &&
          !(error instanceof SharedManagementFault) &&
          !(error instanceof PortalToolFault) &&
          !(error instanceof AutomaticMemoryFault)
        )
          throw error;
        if (preview) return discoveryError(error.status, error.message);
        if (error.status === 401) return send(401);
        return await show(error.status, error.message);
      }
      return redirect(`${legacy ? "/admin/settings" : route}?saved=1${openMappings ? "&mapping=1#employee-mapping" : ""}`);
    }
    if (pathname === "/admin/employees") {
      const after = (searchParams.get("after") ?? "").slice(0, 100);
      const edit = searchParams.get("edit");
      const directoryPath = `/admin/employees${after ? `?${new URLSearchParams({ after })}` : ""}`;
      const preservedPage = new URLSearchParams(after ? { after } : {});
      if (edit !== null) {
        const showEdit = (status = 200, error) => {
          const profile = directory.profile(edit);
          if (!profile) return send(404, "未找到该员工账号。");
          const editParams = new URLSearchParams(preservedPage);
          editParams.set("edit", edit);
          return page("employee-edit", {
            hasSubscriptions, profile, directoryPath,
            editPath: `/admin/employees?${editParams}`, canDelete: edit !== settingsAdmin, error,
          }, status);
        };
        if (!post) return showEdit();
        const data = await form(req, res);
        if (!admitted()) return send(401);
        const action = data.get("action");
        let result;
        if (action === "profile") {
          result = directory.updateProfile(edit, {
            roleId: data.get("roleId"), displayName: data.get("displayName"), revision: data.get("revision"),
          }, admitted);
        } else if (action === "reset") {
          const next = data.get("newPassword");
          result = next === data.get("confirm") ? await directory.resetPassword(edit, next, admitted) : "invalid";
        } else if (action === "delete") {
          result = directory.deleteEmployee(edit, settingsAdmin, data.get("confirmEmployee"), admitted);
        } else return showEdit(400, "请选择有效的员工操作。");
        if (result === "unauthorized") return send(401);
        if (result === "missing") return send(404, "未找到该员工账号。");
        if (result === "protected") return showEdit(403, "不能删除网关管理员账号。");
        if (result === "conflict") return showEdit(409, "员工资料已更新，请核对当前内容后再保存。");
        if (result === "invalid") return showEdit(400, action === "reset"
          ? "请确认两次输入的新密码相同，长度至少 12 个字符且最多 512 字节。"
          : action === "delete" ? "请输入完整员工账号以确认删除。" : "请输入有效的显示名称和岗位标识。");
        if (action === "reset" && edit === settingsAdmin) return redirect("/admin/login?reset=1", cookie("", 0));
        preservedPage.set("updated", action);
        return redirect(`/admin/employees?${preservedPage}`);
      }
      const show = async (status = 200, error) => {
        const employees = directory.listEmployees(after);
        const listed = employees.slice(0, 50);
        const nextEmployee = employees.length > 50 ? employees[49].employeeId : undefined;
        // 一次批量读取当前页员工的默认范围（30 天）摘要，避免逐员工 N+1 查询。
        const byEmployee = await readUsage(() =>
          modelUsage.employees(
            listed.map((person) => person.employeeId),
            "30d",
          ),
        );
        // 账本查询可能为异步；await 后复验会话，与设置页现有习惯一致。
        if (!admitted()) return send(401);
        return page(
          "employees",
          {
            hasSubscriptions,
            employees: listed,
            usage: byEmployee ? { state: "ready", byEmployee } : { state: "unavailable" },
            nextEmployee,
            after,
            error,
            notice: error ? undefined : (new Map([
              ["profile", "员工资料已保存。"], ["reset", "员工密码已重置。"],
              ["delete", "员工账号已删除。"],
            ]).get(searchParams.get("updated")) ?? (searchParams.get("created") === "1" ? "员工账号已创建。" : undefined)),
          },
          status,
        );
      };
      if (!post) return await show();
      const data = await form(req, res);
      if (!admitted()) return send(401);
      const staff = Object.fromEntries(
        ["employeeId", "roleId", "displayName", "password"].map((key) => [key, data.get(key)]),
      );
      let created;
      try {
        created = await directory.provision(staff, { createOnly: true, admitted });
      } catch (error) {
        if (error.message !== "Invalid employee record") throw error;
        return await show(400, "请检查账号、姓名、岗位和密码。密码至少需要 12 个字符。");
      }
      if (!admitted()) return send(401);
      return created
        ? redirect("/admin/employees?created=1")
        : await show(409, "该员工账号已存在或已停用。");
    }
    if (pathname === "/admin/usage") {
      if (post) return send(405, "使用量页面只读。");
      // 无效 range 回退到 30d；纯空白或格式无效的员工筛选以无数据状态呈现
      // （网关员工使用量统计规格）；空值等同于清除筛选（选择框“全部员工”提交空值）。
      const requestedRange = searchParams.get("range");
      const range = MODEL_USAGE_RANGES.includes(requestedRange) ? requestedRange : "30d";
      const requestedEmployee = searchParams.get("employee") ?? "";
      const employee = usageEmployeeId.test(requestedEmployee.trim())
        ? requestedEmployee.trim()
        : undefined;
      const filterInvalid = requestedEmployee !== "" && !employee;
      const report = filterInvalid
        ? undefined
        : await readUsage(() => modelUsage.query(range, employee));
      const allTime = filterInvalid
        ? undefined
        : await readUsage(() => modelUsage.summary("all", employee));
      // 选择框遍历完整目录：复用 listEmployees 分页一次构造姓名与选项，避免逐人 profile；
      // 不在目录中的账号（如已删除）渲染时回退为 ID。渲染页只携带必需字段。
      const employeeChoices = [];
      const directoryNames = new Map();
      for (let after = "";;) {
        const batch = directory.listEmployees(after);
        for (const person of batch) {
          employeeChoices.push({
            employeeId: person.employeeId,
            displayName: person.displayName,
          });
          directoryNames.set(person.employeeId, person.displayName);
        }
        if (batch.length < 51) break;
        after = batch.at(-1).employeeId;
      }
      // 账本查询可能为异步；await 后复验会话，与设置页现有习惯一致。
      if (!admitted()) return send(401);
      return page("usage", {
        hasSubscriptions,
        range,
        employee,
        employeeName: employee ? directoryNames.get(employee) : undefined,
        employeeNames: new Map(
          (report?.byEmployee ?? []).map((row) => [row.employee, directoryNames.get(row.employee)]),
        ),
        filterInvalid,
        report,
        allTime,
        employeeChoices,
      });
    }
    return send(404, "未找到管理页面。");
  }
  handle.authorize = (req) => {
    const token = tokenFor(req);
    return valid(token) && directory.setupStep() === "complete" ? token : undefined;
  };
  return handle;
}
