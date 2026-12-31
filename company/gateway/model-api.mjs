import { MODEL_PROTOCOL_BY_PATH } from "./models.mjs";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { finished, pipeline } from "node:stream/promises";
import { observeModelResponse, usageFromModelJson } from "./model-usage-response.mjs";
import {
  completedInteractionEventId,
  completedInteractionId,
  interactionRequest,
  observeOwnedModelResult,
  readOwnedModelResult,
} from "./model-interactions.mjs";
import { callIdFromLocation, realtimePost } from "./model-realtime.mjs";
import {
  completedResponseEventId,
  completedResponseId,
  responsesRequest,
} from "./model-responses.mjs";
import { readVideoCreation, videoCreationRequest, videoRoute } from "./model-video.mjs";

const PREFIX = "/desk/model-api";
const CPA_INFERENCE = new Map([
  ["/v1/completions", "chat-completions"],
  ["/v1/responses/compact", "responses"],
  ["/v1/messages/count_tokens", "messages"],
  ["/v1/images/edits", "images"],
  ["/v1/alpha/search", "responses"],
  ["/v1/audio/speech", null],
  ["/v1/tts", null],
  ["/muse-code/search", null],
  ["/muse-code/browser_open", null],
]);
const CODEX_ALIASES = new Map([
  ["/backend-api/codex/responses", "/v1/responses"],
  ["/backend-api/codex/responses/compact", "/v1/responses/compact"],
  ["/backend-api/codex/alpha/search", "/v1/alpha/search"],
]);
const MODEL_DETAIL = /^\/(v1|v1beta)\/models\/(?:[\w-][\w.-]*\/)*[\w-][\w.(),=+-]*$/;
const CLIENT_VERSION = /^[0-9][0-9A-Za-z.+-]{0,63}$/;
const ANTHROPIC_VERSION = /^\d{4}-\d{2}-\d{2}$/;
const SPEECH = new Set(["/v1/audio/speech", "/v1/tts"]);
const USAGE_PROTOCOL_BY_PATH = new Map([
  ...MODEL_PROTOCOL_BY_PATH,
  ["/v1/completions", "chat-completions"],
  ["/v1/responses/compact", "responses"],
  ["/v1/images/edits", "images"],
  ["/v1beta/interactions", "interactions"],
  ...Array.from(SPEECH, (path) => [path, "audio"]),
]);
const AUDIO_TYPES = new Set(["audio/mpeg", "audio/mp3", "audio/wav", "audio/x-wav", "audio/pcm"]);
const IMAGE_MULTIPART =
  /^multipart\/form-data;\s*boundary=(?:[A-Za-z0-9'()+_,./:=?-]{1,70}|"[A-Za-z0-9'()+_,./:=? -]{1,70}")$/i;
const GEMINI_INFERENCE =
  /^\/v1beta\/models\/(?:[\w-][\w.-]*\/)*[\w-][\w.(),=+-]*:(generateContent|streamGenerateContent|countTokens)$/;
const INTERACTIONS = "/v1beta/interactions";
const MAX_BODY_BYTES = 32 * 1024 * 1024;
const MEDIA_TYPES = new Set(["application/json", "text/event-stream"]);
const mediaType = (header) => header?.split(";", 1)[0].trim().toLowerCase();

function validRetryAfter(header) {
  if (!header || header.length > 64) return false;
  if (/^\d+$/.test(header)) return Number.isSafeInteger(Number(header));
  const timestamp = Date.parse(header);
  return Number.isFinite(timestamp) && new Date(timestamp).toUTCString() === header;
}

class ModelAccessError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function isModelApi(pathname) {
  return pathname === PREFIX || pathname.startsWith(`${PREFIX}/`);
}

export function createModelApi({
  concurrent = 16,
  perEmployee = Math.min(4, concurrent),
  perEndpoint = 8,
  bufferedBytes = 96 * 1024 * 1024,
} = {}) {
  if (
    !Number.isInteger(concurrent) ||
    concurrent < 1 ||
    concurrent > 128 ||
    !Number.isInteger(perEmployee) ||
    perEmployee < 1 ||
    perEmployee > concurrent ||
    !Number.isInteger(perEndpoint) ||
    perEndpoint < 1 ||
    perEndpoint > 128 ||
    !Number.isSafeInteger(bufferedBytes) ||
    bufferedBytes < 1
  )
    throw new Error("Invalid model inference capacity");
  const runningByEmployee = new Map();
  const runningByEndpoint = new Map();
  const hangups = new Set();
  let running = 0;
  let buffered = 0;

  function reserveEndpoint(endpoint) {
    const active = runningByEndpoint.get(endpoint) ?? 0;
    if (active >= perEndpoint) return undefined;
    runningByEndpoint.set(endpoint, active + 1);
    return () => {
      const count = runningByEndpoint.get(endpoint);
      if (count === 1) runningByEndpoint.delete(endpoint);
      else runningByEndpoint.set(endpoint, count - 1);
    };
  }

  function admit(employee, endpoint) {
    const busy = runningByEmployee.get(employee) ?? 0;
    if (running >= concurrent || busy >= perEmployee) return undefined;
    const releaseEndpoint = endpoint && reserveEndpoint(endpoint);
    if (endpoint && !releaseEndpoint) return undefined;
    running++;
    runningByEmployee.set(employee, busy + 1);
    return () => {
      releaseEndpoint?.();
      running--;
      const active = runningByEmployee.get(employee);
      if (active === 1) runningByEmployee.delete(employee);
      else runningByEmployee.set(employee, active - 1);
    };
  }

  function admitHangup(employee) {
    if (hangups.size >= concurrent || hangups.has(employee)) return undefined;
    hangups.add(employee);
    return () => hangups.delete(employee);
  }

  const activeRequests = new Set();

  async function serveModelApi(params) {
    const request = handleModelApi(params);
    activeRequests.add(request);
    try {
      return await request;
    } finally {
      activeRequests.delete(request);
    }
  }

  async function handleModelApi({
    req,
    res,
    send,
    url,
    origin,
    catalog,
    toolSettings,
    principal,
    resourceOwners,
    secrets,
    sessionToken,
    renewActivity,
    attachRenewalCookie,
    explicitSession = false,
    modelUsage,
  }) {
    const staff = principal();
    const json = (status, value) =>
      send(status, JSON.stringify(value), "application/json; charset=utf-8");
    const fail = (status, message) => json(status, { error: { message } });
    if (!staff) return fail(401, "请重新登录公司网关。");
    const admitted = () => principal()?.employeeId === staff.employeeId;
    const rawPath = url.pathname.slice(PREFIX.length);
    const path = CODEX_ALIASES.get(rawPath) ?? rawPath;
    const registryProtocol = MODEL_PROTOCOL_BY_PATH.get(path);
    const modelIndex = path === "/v1/models";
    const modelDetail = path.length <= 560 && MODEL_DETAIL.test(path);
    const v1ModelRoute = modelIndex || (modelDetail && path.startsWith("/v1/"));
    const clientVersion = v1ModelRoute ? url.searchParams.get("client_version") : null;
    const codexModelQuery =
      clientVersion !== null && url.searchParams.size === 1 && CLIENT_VERSION.test(clientVersion);
    const anthropicVersion = v1ModelRoute ? req.headers["anthropic-version"] : undefined;
    if (anthropicVersion !== undefined && !ANTHROPIC_VERSION.test(anthropicVersion))
      return fail(400, "模型目录的 Anthropic-Version 格式无效。");
    const userAgent = v1ModelRoute ? (req.headers["user-agent"] ?? "") : "";
    let nativeModelAgent;
    // 旧投影丢弃了协议标识，导致 Claude 和 Grok 收到 OpenAI 精简目录。
    // 只向 CPA 传递识别客户端所需的标识，省略版本以外的本机信息。
    if (userAgent.toLowerCase().includes("grok-shell")) nativeModelAgent = "grok-shell";
    else if (userAgent.startsWith("claude-cli")) nativeModelAgent = "claude-cli";
    const list = modelIndex && !codexModelQuery && !anthropicVersion && !nativeModelAgent;
    const museConfig = path === "/muse-code/config";
    const metadata =
      museConfig ||
      path === "/muse-code/models" ||
      path === "/v1beta/models" ||
      modelDetail ||
      (modelIndex && !list);
    const realtime = realtimePost(path);
    const video = videoRoute(path);
    const isVideoGet = video?.method === "GET";
    const translationRead = req.method === "GET" && path === "/v1/realtime/translations";
    const read = list || metadata || isVideoGet || translationRead;
    const geminiAction = path.length <= 560 ? GEMINI_INFERENCE.exec(path)?.[1] : undefined;
    const interaction = path === INTERACTIONS;
    const responses = path === "/v1/responses" || path === "/v1/responses/compact";
    const chatView = list && url.search === "?view=chat";
    const searchAllowed =
      chatView ||
      codexModelQuery ||
      ((interaction || geminiAction === "streamGenerateContent") && url.search === "?alt=sse") ||
      (video?.content && url.search === "?variant=video") ||
      (museConfig && /^\?channel=[A-Za-z0-9_.-]{1,64}$/.test(url.search));
    if (
      (!list &&
        !metadata &&
        !registryProtocol &&
        !CPA_INFERENCE.has(path) &&
        !geminiAction &&
        !interaction &&
        !video &&
        !realtime) ||
      (url.search && !searchAllowed)
    )
      return fail(404, "未知的模型接口。");
    if (req.method !== (read ? "GET" : "POST")) return fail(405, "不支持的操作。");
    if (!catalog) return fail(503, "管理员尚未配置模型服务。");
    if (!list && !metadata && req.headers.origin !== origin && !explicitSession)
      return fail(403, "来源不匹配。");
    // 旧版原生接口只可发往部署绑定且允许相应协议的 CPA。标准路径始终由公开模型 ID 解析。
    const native = !list && (!registryProtocol || rawPath !== path);
    let nativeProtocol = registryProtocol ?? CPA_INFERENCE.get(path);
    if (realtime) nativeProtocol = "responses";
    else if (nativeModelAgent === "grok-shell") nativeProtocol = "chat-completions";
    else if (codexModelQuery) nativeProtocol = "responses";
    else if (anthropicVersion || nativeModelAgent === "claude-cli") nativeProtocol = "messages";
    const cpaEndpoint = native ? catalog.permittedCpaEndpoint?.(nativeProtocol) : undefined;
    if (native && !cpaEndpoint) return fail(503, "管理员尚未启用此 CPA 模型接口。");
    let realtimeHandle, realtimeAuthorization;
    if (realtime?.create && req.headers.authorization) {
      realtimeHandle = /^Bearer (\S+)$/i.exec(req.headers.authorization)?.[1];
      realtimeAuthorization = secrets?.authorization(realtimeHandle, sessionToken);
      if (!realtimeAuthorization) return fail(401, "实时会话凭据无效。");
    }
    const requestType = req.headers["content-type"];
    if (realtime && (!resourceOwners || (realtime.issue && !secrets)))
      return fail(503, "实时模型服务尚未配置。");
    if (video && !resourceOwners) return fail(503, "视频服务尚未配置。");
    const nativeResourceError = () => {
      if (realtime?.id && !resourceOwners.owns("realtime", realtime.id, staff.employeeId))
        return "实时呼叫不存在。";
      if (isVideoGet && !resourceOwners.owns(video.family, video.id, staff.employeeId))
        return "视频任务不存在。";
    };
    const missing = nativeResourceError();
    if (missing) return fail(404, missing);
    const multipart =
      (path === "/v1/images/edits" || realtime?.create) && IMAGE_MULTIPART.test(requestType);
    const sdp =
      realtime?.create && ["application/sdp", "text/plain"].includes(mediaType(requestType));
    if (
      !read &&
      !realtime?.id &&
      !realtime?.capability &&
      !sdp &&
      !multipart &&
      mediaType(requestType) !== "application/json"
    ) {
      return fail(
        415,
        path === "/v1/images/edits"
          ? "图像编辑需要 JSON 或 multipart 请求。"
          : "模型请求必须使用 JSON。",
      );
    }
    if (
      (read || realtime?.hangup) &&
      (Number(req.headers["content-length"]) > 0 || req.headers["transfer-encoding"])
    )
      return fail(400, "模型查询不接受请求体。");
    const employee = staff.employeeId;
    let usageRecord;
    let upstreamTransport;
    let upstreamStreamFailed = false;
    let clientClosed = false;
    let reservedBytes = 0;
    const releaseBuffer = () => {
      buffered -= reservedBytes;
      reservedBytes = 0;
    };
    // Hangup must be able to free a call even if its sideband uses the last model slot.
    const releaseAdmission = list
      ? undefined
      : realtime?.hangup
        ? admitHangup(employee)
        : admit(employee, cpaEndpoint);
    let releaseEndpoint;
    if (!list && !releaseAdmission) {
      res.setHeader("Connection", "close");
      res.setHeader("Retry-After", "1");
      return fail(429, "模型请求过多，请稍后再试。");
    }
    try {
      if (list) {
        const directory = await catalog.entries(chatView ? "chat" : undefined);
        if (res.destroyed) return;
        if (!admitted()) return fail(401, "请重新登录公司网关。");
        const data = directory.models.map((m) => ({ ...m, object: "model" }));
        // 客户端未指定模型时取首个生图条目。仅调整员工目录，保留显式请求的模型 ID。
        const preferred = !chatView && toolSettings?.().imageModel;
        if (preferred) {
          const selected = data.findIndex((m) => m.protocol === "images" && m.id === preferred);
          if (selected > 0) {
            const first = data.findIndex((m) => m.protocol === "images");
            if (selected !== first) data.splice(first, 0, ...data.splice(selected, 1));
          }
        }
        return json(200, {
          object: "list",
          data,
          default: directory.default,
          status: directory.unavailable ? "degraded" : "ready",
        });
      }
      const maxBody = realtime?.issue ? 64 * 1024 : MAX_BODY_BYTES;
      if (Number(req.headers["content-length"]) > maxBody) return fail(413, "模型请求过大。");
      const chunks = [];
      let bytes = 0;
      // Leave the socket writable long enough to return a 413 for an oversized chunked request.
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        bytes += chunk.byteLength;
        if (bytes > maxBody) {
          res.setHeader("Connection", "close");
          return fail(413, "模型请求过大。");
        }
        if (buffered + chunk.byteLength > bufferedBytes) {
          res.setHeader("Connection", "close");
          res.setHeader("Retry-After", "1");
          return fail(429, "模型请求接收繁忙，请稍后再试。");
        }
        reservedBytes += chunk.byteLength;
        buffered += chunk.byteLength;
        chunks.push(chunk);
      }
      if (!admitted()) return fail(401, "请重新登录公司网关。");
      if (res.destroyed) return;
      const client = new AbortController();
      const onClose = () => {
        // 上游流失败也会被 pipeline 关闭响应，不能把这次 close 当成客户端主动断开。
        if (!res.writableFinished && !upstreamStreamFailed) clientClosed = true;
        client.abort();
      };
      res.once("close", onClose);
      try {
        const headers = {
          ...(anthropicVersion && { "anthropic-version": anthropicVersion }),
          ...(nativeModelAgent && { "user-agent": nativeModelAgent }),
          "content-type": multipart || sdp ? requestType : "application/json",
          accept: metadata
            ? "application/json"
            : (req.headers.accept ??
              (SPEECH.has(path)
                ? "audio/*, application/json"
                : "application/json, text/event-stream")),
        };
        const buffer = Buffer.concat(chunks, bytes);
        chunks.length = 0;
        let route;
        let publicModelId;
        let endpoint = cpaEndpoint;
        let body = read || realtime?.hangup ? undefined : buffer;
        let ownedInput;
        let responsesPayload;
        if (registryProtocol || responses) {
          let payload;
          try {
            payload = JSON.parse(buffer.toString("utf8"));
          } catch {
            return fail(400, "模型请求体不是有效 JSON。");
          }
          if (responses) {
            ownedInput = responsesRequest(payload, path === "/v1/responses");
            if (!ownedInput) return fail(400, "模型请求格式无效或包含不支持的引用。");
          }
          const model = typeof payload?.model === "string" ? payload.model.trim() : "";
          if (registryProtocol || model) {
            if (!model || model.length > 512) return fail(400, "请求缺少模型。");
            route = await catalog.resolveRoute(model, registryProtocol ?? nativeProtocol);
            if (res.destroyed) return;
            if (!admitted()) return fail(401, "请重新登录公司网关。");
            if (!route || (native && route.endpoint !== cpaEndpoint)) {
              if (ownedInput?.previous) return fail(404, "上一条模型响应不存在。");
              return fail(400, "该模型在此协议下不可用。");
            }
            endpoint = route.endpoint;
            // 聚合使用客户端已获准的公开模型 ID，不能把上游 ID 或端点地址写入账本。
            publicModelId = model;
            payload.model = route.rawId;
            if (ownedInput) ownedInput.family = `responses:${route.rawId}`;
          }
          if (path === "/v1/responses") responsesPayload = payload;
          body = Buffer.from(JSON.stringify(payload));
        } else if (interaction) {
          ownedInput = interactionRequest(buffer);
          if (!ownedInput) return fail(400, "模型请求格式无效或包含不支持的引用。");
          body = ownedInput.body;
          // CPA 可能为工具结果推断续接，每次请求都使用独立的上游会话。
          headers["x-http-session-id"] = randomUUID();
        } else if (video?.method === "POST") {
          body = videoCreationRequest(buffer, video);
          if (!body) return fail(400, "视频请求格式无效。");
        }
        if ((ownedInput?.store || ownedInput?.previous) && !resourceOwners)
          return fail(503, "模型续接服务尚未配置。");
        // 读取请求体、目录或密钥期间会话及资源归属都可能失效，实际发送前再次验证。
        const authorize = () => {
          if (!admitted()) throw new ModelAccessError(401, "请重新登录公司网关。");
          const missing = nativeResourceError();
          if (missing) throw new ModelAccessError(404, missing);
          if (
            realtimeHandle &&
            secrets.authorization(realtimeHandle, sessionToken) !== realtimeAuthorization
          ) {
            throw new ModelAccessError(401, "实时会话凭据无效。");
          }
          if (
            ownedInput?.previous &&
            !resourceOwners.owns(ownedInput.family, ownedInput.previous, employee, endpoint)
          )
            throw new ModelAccessError(404, "上一条模型响应不存在。");
        };
        authorize();
        if (!native) {
          releaseEndpoint = reserveEndpoint(endpoint);
          if (!releaseEndpoint) {
            res.setHeader("Retry-After", "1");
            return fail(429, "该模型端点请求过多，请稍后再试。");
          }
        }
        // 上游出首包前原会话可能到期，先记录已获准的推理活动再发出请求。
        if (!read) renewActivity?.();
        const init = {
          method: read ? "GET" : "POST",
          headers,
          body,
          signal: AbortSignal.any([
            client.signal,
            AbortSignal.timeout(
              metadata || realtime?.id || realtime?.issue || realtime?.capability
                ? 5000
                : 10 * 60 * 1000,
            ),
          ]),
        };
        // 在 catalog 读取完凭据并复验准入后才发起 fetch；此前拒绝的请求没有上游用量。
        let usageProtocol = USAGE_PROTOCOL_BY_PATH.get(path);
        if (geminiAction && geminiAction !== "countTokens") usageProtocol = "gemini";
        if (video?.method === "POST") usageProtocol = "video";
        const authorizeDispatch = () => {
          // 凭据读取期间连接可能已经关闭。最后一次检查在 fetch 前执行，避免给未转发的请求落账。
          init.signal.throwIfAborted();
          if (res.destroyed) throw new Error("Model client disconnected");
          authorize();
          if (modelUsage && usageProtocol && !usageRecord) {
            usageRecord = {
              employeeId: employee,
              modelId: publicModelId ?? "",
              protocol: usageProtocol,
              startedAt: Date.now(),
              outcome: "failure",
            };
          }
        };
        const transport = (value) => {
          upstreamTransport = value;
          res.setHeader("X-Valimart-Upstream-Transport", value);
        };
        if (path === "/v1/responses") transport("http");
        const upstream = native
          ? await catalog.forwardCpa(
              path +
                (codexModelQuery
                  ? `?client_version=${encodeURIComponent(clientVersion)}`
                  : url.search),
              init,
              nativeProtocol,
              realtimeAuthorization,
              authorizeDispatch,
            )
          : await catalog.forward(route, path, init, authorizeDispatch, {
              session: sessionToken && [sessionToken, req.headers["x-opencode-session-id"] ?? req.headers["x-opencode-session"]],
              transport,
              ...(responsesPayload && { payload: responsesPayload }),
            });
        releaseBuffer();
        if (res.destroyed || !admitted()) {
          await upstream.body?.cancel();
          if (!res.destroyed) return fail(401, "请重新登录公司网关。");
          return;
        }
        if (!upstream.ok) {
          await upstream.body?.cancel();
          if (upstream.status === 501 && (realtime?.capability || realtime?.id)) {
            return json(501, {
              error: {
                code: "realtime_capability_not_supported",
                message: "实时服务不支持该操作。",
              },
            });
          }
          const status = upstream.status === 429 ? 429 : upstream.status >= 500 ? 503 : 502;
          // 旧版本把上游限流一律改成 1 秒，可能让请求在上游恢复前重复撞限。
          const retryAfter = upstream.headers.get("retry-after");
          if (status === 429 && validRetryAfter(retryAfter)) {
            res.setHeader("Retry-After", retryAfter);
          }
          return fail(status, "模型服务暂不可用。");
        }
        const contentType = mediaType(upstream.headers.get("content-type"));
        const sdpAnswer = realtime?.create && contentType === "application/sdp";
        if (realtime?.hangup) {
          resourceOwners.revoke("realtime", realtime.id, employee);
          await upstream.body?.cancel();
          return send(204);
        }
        if (realtime?.issue) {
          if (contentType !== "application/json") {
            await upstream.body?.cancel();
            return fail(502, "实时服务返回了无法识别的凭据。");
          }
          const result = await secrets.issue(upstream, sessionToken, realtime.legacy, admitted);
          if (res.destroyed) return;
          if (!admitted()) return fail(401, "请重新登录公司网关。");
          if (!result) return fail(503, "实时会话凭据暂不可用。");
          return json(upstream.status, result);
        }
        const audio = SPEECH.has(path) && AUDIO_TYPES.has(contentType);
        const videoContent =
          video?.content &&
          (contentType?.startsWith("video/") || contentType === "application/octet-stream");
        if (
          !upstream.body ||
          (metadata && contentType !== "application/json") ||
          (!MEDIA_TYPES.has(contentType) && !audio && !videoContent && !sdpAnswer)
        ) {
          await upstream.body?.cancel();
          return fail(502, "模型服务返回了无法识别的响应。");
        }
        async function finishJsonUsage(bytes) {
          if (!usageRecord) return;
          // end() 只提交写入，发生背压时仍可能在 finish 前断开。
          await finished(res, { cleanup: true });
          usageRecord.outcome = "success";
          usageRecord.usage = usageFromModelJson(bytes, usageProtocol);
        }
        if (video?.method === "POST") {
          if (contentType !== "application/json") {
            await upstream.body.cancel();
            return fail(502, "视频服务返回了无法识别的响应。");
          }
          const result = await readVideoCreation(upstream, video.family);
          if (res.destroyed) return;
          if (!admitted()) return fail(401, "请重新登录公司网关。");
          if (!result || !resourceOwners.record(video.family, result.id, employee))
            return fail(502, "视频任务暂不可用。");
          attachRenewalCookie?.();
          res.writeHead(upstream.status, {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          });
          res.end(result.body);
          return await finishJsonUsage(result.body);
        }
        const storeResult = ownedInput?.store;
        const recordResult = (id) =>
          admitted() && resourceOwners.record(ownedInput.family, id, employee, endpoint);
        if (storeResult && contentType === "application/json") {
          const result = await readOwnedModelResult(
            upstream.body,
            interaction ? completedInteractionId : completedResponseId,
          );
          if (res.destroyed) return;
          if (!admitted()) return fail(401, "请重新登录公司网关。");
          if (!result || !recordResult(result.id)) return fail(502, "模型续接暂不可用。");
          send(upstream.status, result.bytes, "application/json; charset=utf-8");
          return await finishJsonUsage(result.bytes);
        }
        let location;
        if (realtime?.create) {
          const id = callIdFromLocation(upstream.headers.get("location"));
          if (!id || !resourceOwners.record("realtime", id, employee)) {
            await upstream.body.cancel();
            return fail(502, "实时呼叫暂不可用。");
          }
          location = `${PREFIX}/v1/realtime/calls/${id}`;
        }
        attachRenewalCookie?.();
        res.writeHead(upstream.status, {
          ...(location && { Location: location }),
          "Content-Type": videoContent || audio ? contentType : `${contentType}; charset=utf-8`,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "X-Accel-Buffering": "no",
        });
        // 统计和续接观察器可能正等待静默 SSE 的下一块。仅关闭 pipeline 末端无法唤醒
        // 挂起的读取，网关满载时会一直占用配额。让同一取消信号直接关闭上游 reader。
        const responseStream = Readable.fromWeb(upstream.body, { signal: init.signal });
        const source = storeResult
          ? observeOwnedModelResult(
              responseStream,
              interaction ? completedInteractionEventId : completedResponseEventId,
              recordResult,
            )
          : responseStream;
        const observation = usageRecord && observeModelResponse(source, usageProtocol, contentType);
        const output = observation
          ? Readable.from(observation.body, { objectMode: false })
          : source;
        // 在 pipeline 收到源错误并销毁下游之前标记失败，包括续接 ID 验证异常。
        if (observation)
          output.once("error", () => {
            upstreamStreamFailed = true;
          });
        await pipeline(output, res);
        if (usageRecord) {
          usageRecord.outcome = observation.getOutcome() ?? "success";
          usageRecord.usage = observation.getUsage();
        }
      } finally {
        res.off("close", onClose);
        // destroy() 同步设置 destroyed，close 事件稍后才派发。首块发送前若已结束处理，
        // 移除监听后会漏记取消，沿用同一判定区分下游断开与上游流异常。
        if (res.destroyed && !client.signal.aborted) onClose();
      }
    } catch (error) {
      if (res.destroyed) return;
      if (res.headersSent) return res.destroy();
      if (error instanceof ModelAccessError) return fail(error.status, error.message);
      return fail(503, "模型服务暂不可用。");
    } finally {
      releaseBuffer();
      releaseEndpoint?.();
      releaseAdmission?.();
      if (usageRecord) {
        // 客户端断开和上游流异常都可能触发响应 close；以已记录的生命周期事实
        // 统一确定唯一终态，避免取消路径沿用初始化的 failure 或被重复结算。
        if (clientClosed) usageRecord.outcome = "cancelled";
        else if (upstreamStreamFailed) usageRecord.outcome = "failure";
        try {
          await modelUsage.record({
            ...usageRecord,
            ...(upstreamTransport && { transport: upstreamTransport }),
            durationMs: Math.max(0, Date.now() - usageRecord.startedAt),
          });
        } catch {
          console.warn("Gateway could not record model usage");
        }
      }
    }
  }
  return { serveModelApi, admit, reserveEndpoint, drainModelRequests: () => Promise.allSettled(activeRequests) };
}
