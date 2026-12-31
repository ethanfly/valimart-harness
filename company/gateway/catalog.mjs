import { readFile, stat } from "node:fs/promises";
import { endpointRoot, MODEL_PROTOCOL_BY_PATH, MODEL_PROTOCOLS } from "./models.mjs";
import { responsesBridge } from "./responses-bridge.mjs";

const MAX_CATALOG_BYTES = 2 * 1024 * 1024;
const TTL_MS = 10_000;
const RETRY_AFTER_MS = 1_000;
const CHAT_PROTOCOLS = ["chat-completions", "responses", "messages"];
const SOCKET_RESERVED_HEADERS = new Set([
  "host", "connection", "upgrade", "content-length", "transfer-encoding", "cookie", "x-valimart-session",
]);
const optionalPositiveInt = (value) =>
  Number.isSafeInteger(value) && value > 0 ? value : undefined;

function validId(id) {
  return (
    typeof id === "string" &&
    id.length > 0 &&
    id.length <= 512 &&
    id === id.trim() &&
    !/[\p{ASCII}&&\p{Cc}]/v.test(id)
  );
}

async function readJson(response, maxBytes) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error("Endpoint response unavailable");
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > maxBytes) throw new Error("Invalid endpoint response size");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks, bytes).toString("utf8"));
}

async function readCatalog(response, field, maxBytes = MAX_CATALOG_BYTES) {
  const entries = (await readJson(response, maxBytes))?.[field];
  if (!Array.isArray(entries) || entries.length > 4096) throw new Error("Invalid endpoint catalog");
  return entries;
}

function qwenImageUrl(route) {
  if (!/^qwen-image-3\.0(?:-pro)?$/.test(route.rawId)) return;
  const endpoint = new URL(route.endpoint);
  const nativePath = "/multimodal-generation/generation";
  // 管理员填写的完整原生地址保留私有前缀；仅百炼公共根地址需要补全路径。
  if (endpoint.pathname.endsWith(nativePath)) return route.endpoint;
  if (endpoint.protocol === "https:" && !endpoint.port &&
      ["dashscope.aliyuncs.com", "dashscope-intl.aliyuncs.com"].includes(endpoint.hostname) &&
      ["/", "/compatible-mode"].includes(endpoint.pathname))
    return endpoint.origin + "/api/v1/services/aigc" + nativePath;
}

async function qwenImageResponse(response) {
  if (!response.ok) return response;
  if (response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    await response.body?.cancel();
    throw new Error("Unexpected Qwen image response");
  }
  const { output } = await readJson(response, 32 * 1024 * 1024);
  const choices = output?.choices;
  const content = choices?.[0]?.message?.content;
  const image = content?.[0]?.image;
  const prefix = "data:image/png;base64,";
  if (!Array.isArray(choices) || choices.length !== 1 || choices[0]?.finish_reason !== "stop" ||
      !Array.isArray(content) || content.length !== 1 || typeof image !== "string" ||
      !image.startsWith(prefix) || image.length === prefix.length)
    throw new Error("Missing Qwen image result");
  return Response.json({ data: [{ b64_json: image.slice(prefix.length) }] });
}

function directoryCache(load, clock, ttl) {
  let cached, inflight;
  function refresh() {
    if (!inflight) {
      const controller = new AbortController();
      const task = load(controller.signal)
        .then((directory) => {
          // 端点停用时撤销旧探测，晚到的目录不能恢复旧的可用模型。
          if (!controller.signal.aborted)
            cached = {
              ...directory,
              expires: clock() + (directory.unavailable ? RETRY_AFTER_MS : ttl),
            };
        })
        .finally(() => {
          if (inflight?.controller === controller) inflight = undefined;
        });
      inflight = { controller, task };
    }
    return inflight.task;
  }
  return {
    async get({ staleWhileRevalidate = false } = {}) {
      if (staleWhileRevalidate && cached && !cached.unavailable) {
        if (cached.expires <= clock()) void refresh().catch(() => {});
        return cached;
      }
      while (!cached || cached.expires <= clock()) {
        await refresh();
      }
      return cached;
    },
    invalidate() {
      cached = undefined;
      inflight?.controller.abort();
      inflight = undefined;
    },
  };
}

export function modelRegistryCatalog({
  registry,
  defaultModelStore,
  keyFiles = new Map(),
  cpaOrigin,
  cpaKeyFile,
  ttl = TTL_MS,
  clock = Date.now,
}) {
  if (Boolean(cpaOrigin) !== Boolean(cpaKeyFile))
    throw new Error("Both CPA origin and key file are required");
  const cpaEndpoint = cpaOrigin && endpointRoot(cpaOrigin);
  const socketEndpointCurrent = (target) => registry.endpointRevision(target.endpoint) === target.revision;
  const bridge = responsesBridge(socketEndpointCurrent);

  function enabled(endpoint, protocol) {
    const entry = registry.getEndpoint(endpoint);
    return entry?.enabled && (!protocol || entry.protocols.includes(protocol));
  }

  function permittedCpaEndpoint(protocol) {
    const entry = cpaEndpoint && registry.getEndpoint(cpaEndpoint);
    if (!entry?.enabled) return undefined;
    // 注册表没有单列的视频、Gemini 等协议，只在完整 CPA 配置下开放。
    const permitted = protocol
      ? entry.protocols.includes(protocol)
      : [...MODEL_PROTOCOLS].every((p) => entry.protocols.includes(p));
    return permitted ? cpaEndpoint : undefined;
  }

  function permitsSocket(entry) {
    return entry?.enabled && entry.supportsWebSocket && entry.protocols.includes("responses");
  }

  const credentialCache = new Map();
  async function credential(file, signal) {
    try {
      const info = await stat(file, { bigint: true });
      const cached = credentialCache.get(file);
      if (
        cached &&
        cached.mtimeNs === info.mtimeNs &&
        cached.ctimeNs === info.ctimeNs &&
        cached.size === info.size &&
        cached.ino === info.ino
      )
        return cached.key;
      const key = (await readFile(file, { encoding: "utf8", signal })).trim();
      if (!key) {
        credentialCache.delete(file);
        throw new Error("Missing model service key");
      }
      credentialCache.set(file, {
        key,
        mtimeNs: info.mtimeNs,
        ctimeNs: info.ctimeNs,
        size: info.size,
        ino: info.ino,
      });
      return key;
    } catch (error) {
      credentialCache.delete(file);
      throw error;
    }
  }

  async function endpointHeaders(endpoint, init, messages, authorization) {
    const headers = new Headers(init.headers);
    for (const name of ["authorization", "cookie", "x-api-key"]) headers.delete(name);
    // 端点内嵌 key（ZCode 原版式接入，specs/huilima/model-endpoints.md）：
    // 部署 env keyFiles 显式映射优先；否则用端点入库的 apiKey。注入该端点自定义请求头。
    const entryConfig = endpoint === cpaEndpoint ? null : registry.getEndpoint(endpoint);
    for (const [name, value] of Object.entries(entryConfig?.headers ?? {}))
      headers.set(name, value);
    const file = endpoint === cpaEndpoint ? cpaKeyFile : keyFiles.get(endpoint);
    if (authorization) {
      headers.set("authorization", authorization);
      return headers;
    }
    const key = file ? await credential(file, init.signal) : entryConfig?.apiKey;
    if (key) {
      headers.set("authorization", `Bearer ${key}`);
      if (messages) headers.set("x-api-key", key);
    }
    return headers;
  }

  async function request(
    endpoint,
    path,
    init,
    { protocol, messages, probe, authorization, native, authorize, urlRoot = endpoint } = {},
  ) {
    const headers = await endpointHeaders(endpoint, init, messages, authorization);
    // CPA 用 Anthropic-Version 选择 Claude 专属目录，注册表探测需要全量目录。
    if (messages && !(probe && endpoint === cpaEndpoint))
      headers.set("anthropic-version", "2023-06-01");
    if (native ? !permittedCpaEndpoint(protocol) : !enabled(endpoint, protocol))
      throw new Error("Model endpoint is disabled");
    authorize?.();
    return fetch(`${urlRoot}${path}`, { ...init, headers, redirect: "error" });
  }

  async function probe(entry, signal) {
    try {
      const response = await request(
        entry.endpoint,
        "/v1/models",
        {
          headers: { accept: "application/json" },
          signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]),
        },
        { messages: entry.protocols.includes("messages"), probe: true },
      );
      return (await readCatalog(response, "data")).map((item) => {
        const id = item?.id;
        if (!validId(id)) throw new Error("Invalid upstream model identifier");
        return {
          rawId: id,
          name:
            typeof item.display_name === "string" && item.display_name.trim()
              ? item.display_name.trim().slice(0, 120)
              : id,
          contextWindow: optionalPositiveInt(item.context_window),
          maxOutputTokens: optionalPositiveInt(item.max_output_tokens),
        };
      });
    } catch {
      return null;
    }
  }

  const full = directoryCache(
    async (signal) => {
      const endpoints = registry.listEndpoints().filter((entry) => entry.enabled);
      const results = await Promise.all(endpoints.map((entry) => probe(entry, signal)));
      const models = new Map();
      const capacityDefaults = defaultModelStore.getLimits?.() ?? {};
      let unavailable = 0;
      if (!signal.aborted) {
        for (const [i, entry] of endpoints.entries()) {
          const upstream = results[i];
          const explicitImages = entry.protocols.length === 1 && entry.protocols[0] === "images" && entry.models?.length;
          if (!upstream && !explicitImages) {
            unavailable++;
            continue;
          }
          const offersImages = entry.protocols.includes("images");
          const chatProtocols = entry.protocols.filter((p) => p !== "images");
          // 混合端点的模型目录可能没有用途字段。显式标记后，各模型只进入相应的目录。
          const splitImages = chatProtocols.length > 0 &&
            Object.values(entry.modelOptions ?? {}).some((options) => options.imageOnly);
          // 纯生图服务可能只提供生成接口，管理员手填的模型可直接路由。
          const byId = new Map((upstream ?? []).map((model) => [model.rawId, model]));
          // 显式列表之前丢失 /models 中的窗口元数据；按原始 ID 合并而非重新生成空条目。
          const discovered = Array.isArray(entry.models)
            ? entry.models.filter(validId).map((rawId) => byId.get(rawId) ?? { rawId, name: rawId })
            : upstream;
          for (const model of discovered) {
            const { imageOnly, ...options } = Object.hasOwn(entry.modelOptions ?? {}, model.rawId)
              ? entry.modelOptions[model.rawId]
              : {};
            if (imageOnly && !offersImages) continue;
            const protocols = imageOnly ? ["images"] : splitImages ? chatProtocols : entry.protocols;
            const protocol = entry.endpoint !== cpaEndpoint && permitsSocket(entry) && !imageOnly
              ? "responses" : CHAT_PROTOCOLS.find((p) => protocols.includes(p)) ?? "images";
            const id = registry.modelId(entry.endpoint, model.rawId);
            const effective = {
              ...model,
              ...capacityDefaults,
              ...options,
            };
            if (effective.contextWindow !== undefined && effective.maxOutputTokens !== undefined)
              effective.maxOutputTokens = Math.min(
                effective.contextWindow,
                effective.maxOutputTokens,
              );
            models.set(id, {
              id,
              ...effective,
              protocol,
              protocols,
              ...(protocol === "responses" && permitsSocket(entry) ? { supportsWebSocket: true } : {}),
              endpoint: entry.endpoint,
            });
          }
        }
      }
      return { models, unavailable, endpointCount: endpoints.length };
    },
    clock,
    ttl,
  );

  const chat = directoryCache(
    async (signal) => {
      const directory = await full.get();
      let unavailable = directory.unavailable;
      const candidates = [...directory.models.values()].filter((m) => m.protocol !== "images");
      let visible;
      if (candidates.some((m) => m.endpoint === cpaEndpoint)) {
        visible = new Set();
        try {
          const response = await request(cpaEndpoint, "/v1/models?client_version=0.133.0", {
            headers: { accept: "application/json" },
            signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
          });
          for (const item of await readCatalog(response, "models", 4 * MAX_CATALOG_BYTES)) {
            if (!validId(item?.slug) || typeof item.visibility !== "string")
              throw new Error("Invalid chat model");
            if (item.visibility !== "hide") visible.add(item.slug);
          }
        } catch {
          visible.clear();
          unavailable++;
        }
      }
      const models = new Map(
        candidates
          .filter((m) => m.endpoint !== cpaEndpoint || visible.has(m.rawId))
          .map((m) => [m.id, m]),
      );
      return { models, unavailable };
    },
    clock,
    ttl,
  );

  async function resolveRoute(model, protocol) {
    const { models } = await full.get({ staleWhileRevalidate: true });
    const route = models.get(model);
    return route?.protocols.includes(protocol) ? route : null;
  }

  async function forward(route, path, init = {}, authorize, context) {
    const protocol = MODEL_PROTOCOL_BY_PATH.get(path);
    if (!protocol || !route.protocols.includes(protocol)) throw new Error("Invalid model protocol");
    const imageUrl = protocol === "images" && qwenImageUrl(route);
    if (imageUrl) {
      const payload = JSON.parse(init.body);
      const size = !payload.size || payload.size === "auto" ? "1024*1024" : String(payload.size).replace("x", "*");
      const response = await request(route.endpoint, "", {
        ...init,
        body: JSON.stringify({
          model: route.rawId,
          input: { messages: [{ role: "user", content: [{ text: payload.prompt }] }] },
          parameters: { n: 1, size, response_format: "b64_json", prompt_extend: false, enable_thinking: false },
        }),
      }, { protocol, authorize, urlRoot: imageUrl });
      return qwenImageResponse(response);
    }
    if (protocol === "responses") {
      const snapshot = registry.getEndpointSnapshot(route.endpoint);
      if (permitsSocket(snapshot?.entry)) {
        const payload = context?.payload ?? JSON.parse(init.body);
        // Background jobs use HTTP polling, which has no equivalent on the Responses socket.
        if (!payload.background) {
          const target = { endpoint: route.endpoint, id: route.id, revision: snapshot.revision };
          const dial = await modelSocketConfig({ kind: "responses" }, init.signal, route.endpoint);
          if (!socketEndpointCurrent(target)) throw new Error("Model endpoint changed");
          const response = await bridge.forward(
            target, dial, payload, init.signal ?? AbortSignal.timeout(600_000), authorize, context,
          );
          if (response) return response;
          context?.transport("http-fallback");
        }
      }
    }
    return request(route.endpoint, path, init, {
      protocol,
      messages: protocol === "messages",
      authorize,
    });
  }

  async function modelSocketConfig(route, signal, endpoint) {
    if (!permitsSocket(registry.getEndpoint(endpoint))) throw new Error("Model endpoint unavailable");
    const headers = await endpointHeaders(endpoint, { signal });
    // 握手字段由 ws 生成，不能让端点的 HTTP 自定义头覆盖连接和帧协商。
    for (const name of [...headers.keys()])
      if (name.startsWith("sec-websocket-") || SOCKET_RESERVED_HEADERS.has(name)) headers.delete(name);
    if (route.kind === "responses" && !headers.has("openai-beta"))
      headers.set("openai-beta", "responses_websockets=2026-02-06");
    const url = new URL(endpoint + (route.path ?? (route.kind === "realtime" ? "/v1/realtime" : "/v1/responses")));
    if (route.model) url.searchParams.set("model", route.model);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    return { url, headers: Object.fromEntries(headers) };
  }

  return {
    async entries(view) {
      const { models, unavailable } = await (view === "chat" ? chat : full).get();
      const current = defaultModelStore.get();
      return {
        models: [...models.values()]
          .sort((a, b) => a.id.localeCompare(b.id))
          .map(
            ({
              id,
              name,
              protocol,
              protocols,
              supportsWebSocket,
              supportsImage,
              contextWindow,
              maxOutputTokens,
              reasoningLevels,
              defaultReasoningLevel,
              endpoint,
              rawId,
            }) => ({
              id,
              name,
              protocol,
              protocols,
              ...(supportsWebSocket && { supportsWebSocket }),
              // 识图需要管理员逐模型声明，旧配置按未开启处理。
              ...(protocol === "images" ? {} : { supportsImage: supportsImage === true }),
              contextWindow,
              maxOutputTokens,
              ...(reasoningLevels === undefined ? {} : { reasoningLevels }),
              ...(defaultReasoningLevel === undefined ? {} : { defaultReasoningLevel }),
              // 原始服务地址/ID 仅供管理员定向编辑，员工目录绝不增加路由信息。
              ...(view === "admin" ? { endpoint, rawId } : {}),
            }),
          ),
        default:
          current && models.has(current) && models.get(current).protocol !== "images"
            ? current
            : null,
        unavailable,
      };
    },
    async ready() {
      const { endpointCount, unavailable } = await full.get();
      return endpointCount ? unavailable === 0 : undefined;
    },
    /** 一键拉取：对指定端点用其 key/headers 探测 /v1/models，返回模型 ID 清单。
     * 失败返回 { error } 的固定原因（不含 key 或上游正文）。specs/huilima/model-endpoints.md */
    async fetchModels(endpoint, signal) {
      const root = endpointRoot(endpoint);
      const entry = registry.getEndpoint(root);
      if (!entry) return { error: "端点未登记" };
      try {
        const discovered = await probe(
          { endpoint: root, protocols: entry.protocols },
          AbortSignal.any([signal, AbortSignal.timeout(5000)].filter(Boolean)),
        );
        if (!discovered) return { error: "连接或鉴权失败" };
        if (!discovered.length) return { error: "端点未返回模型" };
        return { models: discovered.map((m) => m.rawId) };
      } catch {
        return { error: "连接或鉴权失败" };
      }
    },
    resolveRoute,
    forward,
    permittedCpaEndpoint,
    forwardCpa(path, init, protocol, authorization, authorize) {
      if (!permittedCpaEndpoint(protocol)) throw new Error("CPA endpoint unavailable");
      return request(cpaEndpoint, path, init, {
        native: true,
        protocol,
        authorization,
        authorize,
        messages: path === "/v1/messages/count_tokens",
      });
    },
    cpaSocketEndpoint() {
      return cpaEndpoint && permitsSocket(registry.getEndpoint(cpaEndpoint)) ? cpaEndpoint : undefined;
    },
    async responsesSocketRoutes(modelId) {
      const endpoints = registry.listEndpointSnapshots().filter(
        ({ entry }) => permitsSocket(entry) && entry.models?.length !== 0,
      );
      // 仅有 CPA 时保留原生握手，不要求旧部署额外提供 /v1/models。
      if (!modelId && !endpoints.some(({ entry }) => entry.endpoint !== cpaEndpoint)) return;
      const revisions = new Map(endpoints.map(({ entry, revision }) => [entry.endpoint, revision]));
      const { models } = await full.get();
      const routes = new Map();
      for (const model of models.values()) {
        if (modelId && model.id !== modelId) continue;
        const revision = revisions.get(model.endpoint);
        if (revision && model.protocols.includes("responses"))
          routes.set(model.id, { endpoint: model.endpoint, rawId: model.rawId, revision });
      }
      return routes;
    },
    socketEndpointCurrent,
    modelSocketConfig,
    close: bridge.close,
    async forwardImage(path, init, modelId) {
      const route = await resolveRoute(modelId, "images");
      if (!route) throw new Error("Image model is unavailable");
      const payload = JSON.parse(init.body);
      return forward(route, path, {
        ...init,
        body: JSON.stringify({ ...payload, model: route.rawId }),
      });
    },
    invalidate() {
      bridge.invalidate();
      full.invalidate();
      chat.invalidate();
    },
  };
}
