import { randomUUID } from "node:crypto";
import { STATUS_CODES } from "node:http";
import WebSocket, { WebSocketServer } from "ws";
import { realtimeSideband } from "./model-realtime.mjs";
import { usageFromModelJson } from "./model-usage-response.mjs";

const responsesPath = "/desk/model-api/v1/responses";
const realtimePath = "/desk/model-api/v1/realtime";

function socketRoute(raw) {
  if (raw === responsesPath) return { kind: "responses", standard: true };
  if (raw.startsWith(`${responsesPath}?model=`) && !/[&#]/.test(raw)) {
    const modelId = new URLSearchParams(raw.slice(responsesPath.length)).get("model");
    if (modelId && modelId.length <= 512) return { kind: "responses", standard: true, modelId };
  }
  if (raw === "/desk/model-api/backend-api/codex/responses") return { kind: "responses" };
  if (raw === realtimePath) return { kind: "realtime" };
  const match = /^\/desk\/model-api\/v1\/realtime\?model=([A-Za-z0-9_.-]{1,128})$/.exec(raw);
  if (match) return { kind: "realtime", model: match[1] };
  return realtimeSideband(raw);
}
const maxMessage = 32 * 1024 * 1024;
const maxDuration = 60 * 60 * 1000;
const fastDelta = /^\{"type":"response\.(?:output_text|reasoning_summary_text|reasoning_text|function_call_arguments|audio|audio_transcript)\.delta",/;

function reject(socket, status) {
  if (!socket.destroyed)
    socket.end(
      `HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
    );
}

function validHandshake(req) {
  return (
    req.method === "GET" &&
    req.headers.upgrade?.toLowerCase() === "websocket" &&
    req.headers["sec-websocket-version"] === "13" &&
    /^[A-Za-z0-9+/]{21}[AQgw]==$/.test(req.headers["sec-websocket-key"] ?? "") &&
    (req.headers["content-length"] === undefined || req.headers["content-length"] === "0") &&
    !req.headers["transfer-encoding"]
  );
}

function checkedFrame(data, binary, route, responseIds) {
  if (binary) return undefined;
  try {
    const value = JSON.parse(data.toString("utf8"));
    if (!value || typeof value.type !== "string") return undefined;
    if (route.kind !== "responses") return value;
    if ("conversation" in value || "response" in value) return undefined;
    if (value.previous_response_id && !responseIds.has(value.previous_response_id))
      return undefined;
    if (Array.isArray(value.input) && value.input.some((item) => item?.type === "item_reference"))
      return undefined;
    return value;
  } catch {
    return undefined;
  }
}

export function createModelSockets({
  origin,
  principal,
  sessionToken,
  hasExplicitEmployeeSession,
  secrets,
  catalog,
  admit,
  reserveEndpoint,
  modelUsage,
  resourceOwners,
}) {
  const gateway = new URL(origin);
  const sockets = new WebSocketServer({
    noServer: true,
    clientTracking: false,
    maxPayload: maxMessage,
    perMessageDeflate: false,
    handleProtocols: (protocols) => protocols.has("realtime") && "realtime",
  });
  const active = new Set();
  let timer;
  function ensureTimer() {
    if (timer || closed) return;
    timer = setInterval(() => {
      if (!active.size) {
        clearInterval(timer);
        timer = undefined;
        return;
      }
      // 同一轮巡检内按会话令牌复用鉴权结果，避免同一员工多条连接重复查询 SQLite。
      const sessions = new Map();
      for (const connection of active) {
        if (!connection.authorized(true, sessions)) connection.stop(401);
      }
    }, 1000);
    timer.unref();
  }
  let closed = false;

  async function upgrade(req, socket, head) {
    const route = socketRoute(req.url);
    if (!route) return reject(socket, 404);
    if (req.headers.host !== gateway.host || !validHandshake(req)) return reject(socket, 400);
    const native = req.headers.origin === undefined && hasExplicitEmployeeSession(req);
    if (!native && req.headers.origin !== gateway.origin) return reject(socket, 403);
    const token = sessionToken(req);
    const employee = principal(token)?.employeeId;
    if (!employee) return reject(socket, 401);
    if (route.standard && req.headers["x-valimart-model"] !== undefined) {
      try {
        const model = decodeURIComponent(req.headers["x-valimart-model"]);
        if (!model || model.length > 512 || (route.modelId && route.modelId !== model)) return reject(socket, 400);
        route.modelId = model;
      } catch {
        return reject(socket, 400);
      }
    }
    if (!catalog || closed) return reject(socket, 503);
    const protocol = req.headers["sec-websocket-protocol"];
    let authorization;
    if (protocol) {
      const handle = /^realtime,\s*openai-insecure-api-key\.(desk_rt_[A-Za-z0-9_-]{43})$/.exec(
        protocol,
      )?.[1];
      if (route.kind !== "realtime" || (protocol !== "realtime" && !handle))
        return reject(socket, 400);
      if (handle) {
        authorization = secrets.authorization(handle, token);
        if (!authorization) return reject(socket, 401);
      }
    }
    const ownsCall = () => !route.id || resourceOwners?.owns("realtime", route.id, employee);
    if (!ownsCall()) return reject(socket, 404);
    const release = admit(employee);
    if (!release) return reject(socket, 429);
    let upstream,
      client,
      routes,
      target,
      modelId = route.modelId,
      releaseEndpoint,
      firstMessage,
      startedAt,
      finished = false;
    const responseIds = new Set();
    const abort = new AbortController();
    const lifetime = setTimeout(() => stop(), maxDuration);
    lifetime.unref();
    let lastAuthCheck = Date.now();
    function authorized(fresh = true, sessions) {
      if (finished) return false;
      if (target) {
        const current = target.revision
          ? catalog.socketEndpointCurrent(target)
          : catalog.cpaSocketEndpoint() === target.endpoint;
        if (!current) return false;
      }
      const now = Date.now();
      if (!fresh && now - lastAuthCheck < 1000) return true;
      lastAuthCheck = now;
      const session = sessions?.has(token) ? sessions.get(token) : principal(token);
      if (sessions && !sessions.has(token)) sessions.set(token, session);
      return session?.employeeId === employee && ownsCall();
    }
    const connection = { authorized, stop };
    active.add(connection);
    ensureTimer();
    socket.on("error", stop);
    socket.once("close", stop);
    function settle(outcome, data) {
      if (startedAt === undefined) return;
      const start = startedAt;
      startedAt = undefined;
      void modelUsage?.record({
        employeeId: employee, modelId, protocol: "responses", startedAt: start,
        durationMs: Math.max(0, Date.now() - start), outcome,
        transport: "websocket",
        usage: data && usageFromModelJson(data, "responses"),
      }).catch(() => console.warn("Gateway could not record WebSocket usage"));
    }
    function stop(status) {
      if (finished) return;
      finished = true;
      settle(status === 502 ? "failure" : "cancelled");
      active.delete(connection);
      clearTimeout(lifetime);
      clearTimeout(firstMessage);
      abort.abort();
      releaseEndpoint?.();
      release();
      upstream?.terminate();
      if (!client) return Number.isInteger(status) ? reject(socket, status) : socket.destroy();
      if (!Number.isInteger(status) || client.readyState !== WebSocket.OPEN) return client.terminate();
      client.close(status === 429 ? 1013 : status === 502 ? 1011 : 1008);
    }
    try {
      if (route.standard) routes = await catalog.responsesSocketRoutes(modelId);
      if (finished) return;
      if (!routes) {
        const endpoint = catalog.cpaSocketEndpoint();
        if (!endpoint) return stop(503);
        target = { endpoint };
      } else {
        if (!routes.size) return stop(modelId ? 400 : 503);
        const first = routes.values().next().value;
        // Responses 客户端通常到首帧才给出模型。只有一个候选端点时先验证上游握手。
        if (routes.values().some((entry) => entry.endpoint !== first.endpoint)) {
          if (!authorized()) return stop(401);
          firstMessage = setTimeout(() => stop(408), 10_000);
          firstMessage.unref();
          return accept();
        }
        target = first;
      }
      await connect();
    } catch {
      stop(502);
    }

    async function connect(initial) {
      if (!authorized()) return stop(401);
      releaseEndpoint = reserveEndpoint(target.endpoint);
      if (!releaseEndpoint) return stop(429);
      const dial = await catalog.modelSocketConfig(route, abort.signal, target.endpoint);
      if (!authorized()) return stop(401);
      upstream = new WebSocket(dial.url, {
        headers: {
          ...dial.headers,
          ...(authorization && { authorization }),
          "x-client-request-id": randomUUID(),
        },
        followRedirects: false,
        perMessageDeflate: false,
        handshakeTimeout: 5000,
        maxPayload: maxMessage,
      });
      upstream.on("error", () => stop(502));
      upstream.once("close", (code) => {
        if (client && code === 1000) client.close(1000);
        else stop(502);
      });
      upstream.once("open", () => {
        if (!authorized()) return stop(401);
        upstream.on("message", receive);
        if (!client) return accept();
        startedAt = Date.now();
        upstream.send(initial);
      });
    }

    function accept() {
      sockets.handleUpgrade(req, socket, head, (connected) => {
        client = connected;
        client.on("error", stop);
        client.once("close", () => stop());
        client.on("message", send);
      });
    }

    function invalid() {
      if (client.bufferedAmount > maxMessage) return stop();
      client.send(
        JSON.stringify({
          type: "error",
          error: {
            code: "invalid_request",
            message: "该请求引用的模型或状态不属于当前连接，或请求格式无效。",
          },
        }),
      );
    }

    function send(data, binary) {
      if (!authorized()) return stop();
      const frame = checkedFrame(data, binary, route, responseIds);
      if (!frame) return invalid();
      if (routes || target?.revision) {
        if (frame.type !== "response.create" || startedAt !== undefined) return invalid();
        const id = frame.model ?? modelId;
        const selected = routes ? routes.get(id) : target;
        if (!selected || (modelId && id !== modelId)) return invalid();
        modelId = id;
        target = selected;
        routes = undefined;
        frame.model = selected.rawId;
      }
      let wire;
      try {
        wire = JSON.stringify(frame);
      } catch {
        return invalid();
      }
      if ((upstream?.bufferedAmount ?? 0) + Buffer.byteLength(wire) > maxMessage) return stop();
      if (firstMessage) {
        clearTimeout(firstMessage);
        firstMessage = undefined;
        void connect(wire).catch(() => stop(502));
        return;
      }
      if (upstream?.readyState !== WebSocket.OPEN) return invalid();
      if (target.revision) startedAt = Date.now();
      upstream.send(wire);
    }

    function receive(data, binary) {
      if (!authorized(false) || client.readyState !== WebSocket.OPEN || client.bufferedAmount + data.length > maxMessage)
        return stop();
      if (!binary && route.kind === "responses") {
        const text = data.toString("utf8");
        const skipParse =
          fastDelta.test(text) &&
          text.endsWith("}") &&
          !(target.revision && text.includes('"model"'));
        if (!skipParse) {
          try {
            const frame = JSON.parse(text);
            if (frame.type === "response.completed" || frame.type === "response.incomplete") settle("success", data);
            if (frame.type === "response.failed" || frame.type === "error") settle("failure");
            if (frame.type === "response.cancelled") settle("cancelled");
            const id = frame.response?.id;
            if (frame.type === "response.completed" && typeof id === "string" && id.length <= 512) {
              if (responseIds.size >= 256) responseIds.delete(responseIds.values().next().value);
              responseIds.add(id);
            }
            if (target.revision && frame.response?.model && modelId) {
              frame.response.model = modelId;
              return client.send(JSON.stringify(frame));
            }
          } catch {
            return stop();
          }
        }
      }
      client.send(data, { binary });
    }
  }
  return {
    upgrade,
    close() {
      closed = true;
      clearInterval(timer);
      timer = undefined;
      for (const connection of active) connection.stop();
      sockets.close();
    },
  };
}
