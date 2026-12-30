import { normalizeShareConfig } from "./share-config-schema.mjs";
import { endpointRoot, MODEL_PROTOCOLS } from "./models.mjs";
import { parseModelOptions } from "./model-options.mjs";
import { parseZenTaoDatabaseForm, parseZenTaoMappingForm, verifyZenTaoDatabase } from "./zentao-database.mjs";
import { TaskFault } from "./zentao.mjs";

export class GatewaySettingsFault extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
function checkChannel(channel, tasks) {
  if (channel !== "off" && channel !== "zentao")
    throw new GatewaySettingsFault(400, "请选择有效的任务渠道。");
  if (channel === "zentao" && !tasks) throw new GatewaySettingsFault(503, "请先配置禅道服务地址。");
}
function putEndpoint(data, { modelRegistry }, wizardEndpoint) {
  const address = data.get("endpoint")?.trim();
  let endpoint;
  try {
    endpoint = endpointRoot(address);
  } catch {
    throw new GatewaySettingsFault(400, "模型地址应使用 HTTP 或 HTTPS，且不能包含登录凭据、查询参数或片段。");
  }
  const protocols = [...MODEL_PROTOCOLS].filter((p) => data.get(`protocol-${p}`) === "on");
  if (!protocols.length)
    throw new GatewaySettingsFault(400, "请选择至少一种兼容协议。");
  const supportsWebSocket = data.get("supportsWebSocket") === "on";
  if (supportsWebSocket && !protocols.includes("responses"))
    throw new GatewaySettingsFault(400, "支持 WebSocket 需要同时勾选 Responses 协议。");
  const existing = modelRegistry.getEndpoint(endpoint);
  const previous = wizardEndpoint?.get();
  if (wizardEndpoint && existing && previous?.endpoint !== endpoint)
    throw new GatewaySettingsFault(409, "该端点已登记。可在完成向导后到服务设置中修改它。");
  const replacing = previous && previous.endpoint !== endpoint;
  const source = replacing ? modelRegistry.getEndpoint(previous.endpoint) : existing;
  const keepDisabled = replacing && !source.enabled;
  // 先移除自己登记的旧行，为已满的注册表腾出同一个名额。校验失败由整步事务回滚。
  if (replacing) modelRegistry.removeEndpoint(previous.address);
  // ZCode 原版式接入（specs/huilima/model-endpoints.md）：key 入库、可选自定义头、显式模型列表。
  // headers 每行一个 `名: 值`；models 每行一个模型 ID（空则自动发现）。
  const suppliedKey = (data.get("apiKey") ?? "").trim();
  // 换址时目标尚不存在，必须在删除向导源行前取出其 Key；新 Key 与显式清除仍优先。
  const apiKey = data.get("clearApiKey") === "on" ? "" : suppliedKey || source?.apiKey || "";
  const headerText = (data.get("headers") ?? "").trim();
  const clearingHeaders = data.get("clearHeaders") === "on";
  const headers = clearingHeaders || headerText ? {} : (source?.headers ?? {});
  // 请求头可能承载任意名称的凭据：空白保留，显式清空优先，非空整体替换。
  if (!clearingHeaders) {
    for (const line of headerText.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const sep = trimmed.indexOf(":");
      if (sep < 1) throw new GatewaySettingsFault(400, "自定义请求头每行应为 `名: 值`。");
      headers[trimmed.slice(0, sep).trim()] = trimmed.slice(sep + 1).trim();
    }
  }
  const modelsText = (data.get("models") ?? "").trim();
  const models = modelsText
    ? modelsText
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
    : wizardEndpoint
      ? null
      : data.has("models")
        ? []
        : existing
          ? existing.models
          : [];
  const modelOptions = data.has("modelOptions")
    ? parseModelOptions(data.get("modelOptions"))
    : undefined;
  modelRegistry.putEndpoint({
    endpoint: address,
    protocols,
    supportsWebSocket,
    apiKey,
    headers,
    models,
    ...(modelOptions === undefined ? {} : { modelOptions }),
  });
  if (keepDisabled) modelRegistry.setEndpointEnabled(address, false);
  wizardEndpoint?.set(endpoint, address);
}
function updateEndpoint(data, action, settings, wizardEndpoint) {
  try {
    const address = data.get("endpoint");
    if (action === "save-endpoint") putEndpoint(data, settings, wizardEndpoint);
    else if (action === "delete-endpoint") settings.modelRegistry.removeEndpoint(address);
    else if (action === "toggle-endpoint")
      settings.modelRegistry.setEndpointEnabled(address, data.get("enabled") === "1");
    else throw new GatewaySettingsFault(400, "未知的模型设置操作。");
  } catch (error) {
    if (error instanceof GatewaySettingsFault) throw error;
    throw new GatewaySettingsFault(400, "无法保存模型端点，请检查模型 ID、请求头和端点配置。");
  }
}
function modelRoot(data) {
  try {
    return endpointRoot(data.get("endpoint"));
  } catch {
    throw new GatewaySettingsFault(400, "请选择有效的模型端点。");
  }
}
function assertSession(settings) {
  if (!settings.admitted()) throw new GatewaySettingsFault(401, "请重新登录。");
}
function modelIDs(values) {
  if (
    values.length > 4096 ||
    values.some(
      (id) =>
        typeof id !== "string" || !id || id.length > 512 || id !== id.trim() || /\p{Cc}/u.test(id),
    )
  )
    throw new GatewaySettingsFault(400, "模型 ID 格式或数量不符合约束。");
  return [...new Set(values)];
}
function checkedSnapshot(data, settings) {
  const root = modelRoot(data);
  const snapshot = settings.modelRegistry.getEndpointSnapshot(root);
  if (!snapshot || snapshot.revision !== data.get("revision"))
    throw new GatewaySettingsFault(409, "端点已修改或删除，请刷新页面后重试。");
  return { root, ...snapshot };
}
export async function discoverGatewayModels(data, settings) {
  assertSession(settings);
  const { modelRegistry, catalog } = settings;
  if (!modelRegistry || !catalog?.fetchModels)
    throw new GatewaySettingsFault(503, "目录服务不支持模型拉取。");
  const root = modelRoot(data);
  const snapshot = modelRegistry.getEndpointSnapshot(root);
  if (!snapshot) throw new GatewaySettingsFault(404, "该端点未登记。");
  let result;
  try {
    result = await catalog.fetchModels(root, AbortSignal.timeout(8000));
  } catch {
    // 不回显上游异常（可能含凭据）；失败后仍复核会话与端点版本。
    result = undefined;
  }
  assertSession(settings);
  if (modelRegistry.getEndpointSnapshot(root)?.revision !== snapshot.revision)
    throw new GatewaySettingsFault(409, "端点已修改或删除，请刷新页面后重新拉取。");
  if (result?.error || !Array.isArray(result?.models))
    throw new GatewaySettingsFault(502, "拉取失败，请检查端点连接及鉴权配置。");
  let models;
  try {
    models = modelIDs(result.models).map((id) => ({ id }));
  } catch {
    throw new GatewaySettingsFault(502, "端点返回的模型列表不符合约束。");
  }
  return { endpoint: root, revision: snapshot.revision, models };
}
function capacityFields(data) {
  const limits = {};
  for (const key of ["contextWindow", "maxOutputTokens"]) {
    const text = (data.get(key) ?? "").trim();
    if (!text) continue;
    const value = Number(text);
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(value) || value > 1e9)
      throw new GatewaySettingsFault(400, "Token 上限必须是 0 到 1000000000 之间的整数。");
    if (value) limits[key] = value;
  }
  return limits;
}
async function updateSelectedModels(data, action, settings) {
  const snapshot = checkedSnapshot(data, settings);
  let models;
  if (action === "add-selected-models") {
    const selected = modelIDs(data.getAll("selectedModel"));
    if (!selected.length) return;
    models = modelIDs([...(snapshot.entry.models ?? []), ...selected]);
  } else {
    const [rawId] = modelIDs([data.get("rawId")]);
    const existing =
      snapshot.entry.models ??
      (await discoverGatewayModels(data, settings)).models.map((model) => model.id);
    models = modelIDs(existing.filter((id) => id !== rawId));
  }
  assertSession(settings);
  if (!settings.modelRegistry.setEndpointModelsIfRevision(snapshot.root, snapshot.revision, models))
    throw new GatewaySettingsFault(409, "端点已修改或删除，请刷新页面后重试。");
  settings.catalog.invalidate();
}
export async function saveGatewaySettings(data, settings) {
  const { directory, catalog, modelRegistry, defaultModel, tasks, admitted, zentao } =
    settings;
  const checkSession = () => {
    if (!admitted()) throw new GatewaySettingsFault(401, "请重新登录。");
  };
  checkSession();
  const mode = data.get("mode") ?? (data.has("channel") ? "channel" : null);
  if (mode === "zentao" || mode === "zentao-database" || mode === "zentao-mappings") {
    if (!zentao) throw new GatewaySettingsFault(503, "禅道接入服务尚未启用。");
    if (zentao.managedByEnv) throw new GatewaySettingsFault(400, "禅道接入由部署环境变量管理，界面只读。");
    const dbMode = mode !== "zentao";
    const mappingMode = mode === "zentao-mappings";
    const savedDb = dbMode ? directory.zentaoDatabaseConfig() : null;
    const previous = zentao.tasks();
    const base = mappingMode ? savedDb?.base ?? "" : (data.get("base") ?? "").trim();
    if (base.length > 512) throw new GatewaySettingsFault(400, "禅道地址过长。");
    const webRequestType = (mappingMode ? savedDb?.webRequestType : data.get("webRequestType")) === "GET" ? "GET" : "PATH_INFO";
    let database;
    if (dbMode) {
      try {
        const config = mappingMode ? parseZenTaoMappingForm(data, savedDb?.database) : parseZenTaoDatabaseForm(data, savedDb?.database);
        if (config.mappings.some(({ employeeId }) => !directory.profile(employeeId)))
          throw new TaskFault(400, "至少一个网关员工账号不存在。");
        database = await verifyZenTaoDatabase(config);
      } catch (error) {
        throw error instanceof TaskFault
          ? new GatewaySettingsFault(error.status, error.message)
          : new GatewaySettingsFault(502, "无法验证禅道数据库。请核对连接、TLS、表前缀和数据库权限。");
      }
    }
    checkSession();
    if (zentao.tasks() !== previous)
      throw new GatewaySettingsFault(409, "禅道接入已更新，请刷新后重试。");
    try {
      zentao.configure({ base, webRequestType, database }, (next) => {
        directory.writeTransaction(() => {
          if (dbMode && database.mappings.some(({ employeeId }) => !directory.profile(employeeId)))
            throw new GatewaySettingsFault(409, "员工目录已修改，请重新核对映射。");
          if (!dbMode) directory.saveZentaoConfig(next);
          directory.saveZentaoDatabaseConfig(dbMode ? next : null);
        });
      });
    } catch (error) {
      if (error instanceof GatewaySettingsFault) throw error;
      throw new GatewaySettingsFault(400, "无法保存禅道接入，请检查禅道地址和接入设置。");
    }
    return;
  }
  if (mode === "share-config") {
    // 网关下发的共享 skill/MCP 配置（specs：技能与 MCP 网关下发）。
    // 表单提交 JSON 文本；严格 schema 校验后才入库，防止注入恶意命令或密钥。
    if (!directory.saveShareConfig) throw new GatewaySettingsFault(503, "共享配置存储未启用。");
    const text = data.get("payload") ?? "";
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new GatewaySettingsFault(400, "共享配置应为合法 JSON。");
    }
    const normalized = normalizeShareConfig(parsed);
    if (!normalized) throw new GatewaySettingsFault(400, "共享配置格式或内容不符合约束。");
    checkSession();
    directory.writeTransaction(() => {
      directory.saveShareConfig(normalized);
    });
    return;
  }
  if (mode === "channel") {
    const channel = data.get("channel");
    checkChannel(channel, tasks);
    directory.setTaskChannel(channel);
    return;
  }
  if (mode !== "model") throw new GatewaySettingsFault(400, "未知的设置分区。");
  if (!modelRegistry || !catalog || !defaultModel)
    throw new GatewaySettingsFault(503, "模型注册表尚未启用。");
  const action = data.get("action");
  if (action === "pull-models") return await discoverGatewayModels(data, settings);
  if (action === "add-selected-models" || action === "remove-model")
    return await updateSelectedModels(data, action, settings);
  if (action === "save-model-defaults") {
    const limits = capacityFields(data);
    try {
      defaultModel.setLimits(limits);
    } catch {
      throw new GatewaySettingsFault(400, "请检查统一容量配置，最大输出不能大于上下文窗口。");
    }
    catalog.invalidate();
    return;
  }
  if (action === "set-default" || action === "clear-default") {
    const model = action === "set-default" ? data.get("model") : null;
    if (model) {
      const entries = await catalog.entries();
      checkSession();
      if (!entries.models.some((entry) => entry.id === model && entry.protocol !== "images"))
        throw new GatewaySettingsFault(400, "请选择当前可用的对话模型。");
    }
    defaultModel.set(model || null);
    return;
  }
  if (action === "save-model-options") {
    directory.writeTransaction(() => {
      checkSession();
      const { entry } = checkedSnapshot(data, settings);
      const rawId = data.get("rawId")?.trim();
      if (!rawId || rawId.length > 512)
        throw new GatewaySettingsFault(400, "请选择有效的模型 ID。");
      modelIDs([rawId]);
      const options = capacityFields(data);
      const modelUse = data.get("modelUse");
      if (modelUse !== null && !["inherit", "image"].includes(modelUse))
        throw new GatewaySettingsFault(400, "请选择有效的模型用途。");
      const savedOptions = Object.hasOwn(entry.modelOptions ?? {}, rawId) ? entry.modelOptions[rawId] : {};
      const existingImageOnly = savedOptions.imageOnly;
      if (modelUse === "image" && !existingImageOnly && !entry.protocols.includes("images"))
        throw new GatewaySettingsFault(400, "请先在端点连接设置中启用 Images 协议。");
      if (modelUse === "image" || (modelUse === null && existingImageOnly)) options.imageOnly = true;
      const supportsImage = data.get("supportsImage");
      if (supportsImage !== null && supportsImage !== "true" && supportsImage !== "false")
        throw new GatewaySettingsFault(400, "请选择有效的图片输入设置。");
      // 旧表单和仅生图行没有图片输入控件，编辑其他参数时保留已保存的能力。
      if (supportsImage !== null) options.supportsImage = supportsImage === "true";
      else if (savedOptions.supportsImage !== undefined) options.supportsImage = savedOptions.supportsImage;
      const levels = data.getAll("reasoningLevel");
      if (levels.length) options.reasoningLevels = ["default", ...levels];
      const defaultLevel = data.get("defaultReasoningLevel") ?? "default";
      if (defaultLevel !== "default") options.defaultReasoningLevel = defaultLevel;
      try {
        const modelOptions = parseModelOptions(
          JSON.stringify({ ...entry.modelOptions, [rawId]: options }),
        );
        modelRegistry.putEndpoint({ ...entry, modelOptions });
      } catch {
        throw new GatewaySettingsFault(
          400,
          "请检查模型参数：上下文与输出应为有效上限，默认思考等级必须在该协议支持的已选等级中。",
        );
      }
    });
    catalog.invalidate();
    return;
  }
  updateEndpoint(data, action, { modelRegistry });
  catalog.invalidate();
}

export function saveSetupServices(data, settings) {
  const { directory, tasks, modelRegistry, wizardEndpoint, catalog, admitted } = settings;
  const intent = data.get("intent");
  if (!["skip", "continue"].includes(intent)) throw new GatewaySettingsFault(400, "请选择下一步。");
  const endpoint = intent === "continue" && data.get("endpoint")?.trim();
  const channel = intent === "continue" ? data.get("channel") : null;
  if (channel !== null) {
    if (channel === "zentao" && !tasks)
      throw new GatewaySettingsFault(400, "请先配置禅道服务地址。");
    checkChannel(channel, tasks);
  }
  // 端点、渠道和向导进度同属这份 SQLite，整步提交后才允许进入确认页。
  const changedEndpoint = directory.writeTransaction(() => {
    if (!admitted()) throw new GatewaySettingsFault(401, "请重新登录。");
    if (directory.setupStep() === "complete")
      throw new GatewaySettingsFault(409, "首次配置已经完成。");
    const previous = wizardEndpoint?.get();
    if (endpoint) {
      if (!wizardEndpoint) throw new GatewaySettingsFault(503, "模型注册表尚未启用。");
      updateEndpoint(data, "save-endpoint", settings, wizardEndpoint);
    } else if (previous) modelRegistry.removeEndpoint(previous.address);
    if (channel !== null) directory.setTaskChannel(channel);
    directory.setSetupStep("review");
    return Boolean(endpoint || previous);
  });
  if (changedEndpoint) catalog.invalidate();
}
