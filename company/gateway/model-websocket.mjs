import { randomUUID } from "node:crypto";
import { STATUS_CODES } from "node:http";
import WebSocket, { WebSocketServer } from "ws";
import { realtimeSideband } from "./model-realtime.mjs";

const responsesPath = "/desk/model-api/v1/responses";
const realtimePath = "/desk/model-api/v1/realtime";

function socketRoute(raw) {
  if (raw === responsesPath || raw === "/desk/model-api/backend-api/codex/responses")
    return { kind: "responses" };
  if (raw === realtimePath) return { kind: "realtime" };
  const match = /^\/desk\/model-api\/v1\/realtime\?model=([A-Za-z0-9_.-]{1,128})$/.exec(raw);
  if (match) return { kind: "realtime", model: match[1] };
  return realtimeSideband(raw);
}
const maxMessage = 8 * 1024 * 1024;
const maxDuration = 10 * 60 * 1000;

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
    !req.headers["content-length"] &&
    !req.headers["transfer-encoding"]
  );
}

function checkedFrame(data, binary, route, responseIds) {
  if (binary) return undefined;
  try {
    const value = JSON.parse(data.toString("utf8"));
    if (!value || typeof value.type !== "string") return undefined;
    if (route.kind !== "responses") return JSON.stringify(value);
    if ("conversation" in value || "response" in value) return undefined;
    if (value.previous_response_id && !responseIds.has(value.previous_response_id))
      return undefined;
    if (Array.isArray(value.input) && value.input.some((item) => item?.type === "item_reference"))
      return undefined;
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}

export function createModelSockets({
  origin,
  principal,
  sessionToken,
  secrets,
  catalog,
  admit,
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
  const timer = setInterval(() => {
    for (const connection of active) {
      if (!connection.authorized()) connection.stop(401);
    }
  }, 1000);
  timer.unref();
  let closed = false;

  async function upgrade(req, socket, head) {
    const route = socketRoute(req.url);
    if (!route) return reject(socket, 404);
    if (req.headers.host !== gateway.host || !validHandshake(req)) return reject(socket, 400);
    if (req.headers.origin !== gateway.origin) return reject(socket, 403);
    const token = sessionToken(req);
    const employee = principal(token)?.employeeId;
    if (!employee) return reject(socket, 401);
    const endpoint = catalog?.permittedCpaEndpoint?.("responses");
    if (!endpoint || closed) return reject(socket, 503);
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
    const release = admit(employee, endpoint);
    if (!release) return reject(socket, 429);
    let upstream,
      client,
      finished = false;
    const abort = new AbortController();
    const lifetime = setTimeout(() => stop(), maxDuration);
    lifetime.unref();
    const authorized = () =>
      principal(token)?.employeeId === employee &&
      ownsCall() &&
      catalog.permittedCpaEndpoint("responses") === endpoint;
    const connection = { authorized, stop };
    active.add(connection);
    socket.on("error", stop);
    socket.once("close", stop);
    function stop(status) {
      if (finished) return;
      finished = true;
      active.delete(connection);
      clearTimeout(lifetime);
      abort.abort();
      release();
      upstream?.terminate();
      if (client) client.terminate();
      else if (Number.isInteger(status)) reject(socket, status);
      else socket.destroy();
    }
    try {
      const dial = await catalog.modelSocketConfig(route, abort.signal);
      if (finished) return;
      if (!authorized()) return stop(401);
      upstream = new WebSocket(dial.url, {
        headers: {
          Authorization: authorization ?? dial.authorization,
          "X-Client-Request-Id": randomUUID(),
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
        if (finished) return;
        if (!authorized()) return stop(401);
        sockets.handleUpgrade(req, socket, head, (connected) => {
          client = connected;
          const responseIds = new Set();
          client.on("error", stop);
          client.once("close", () => stop());
          client.on("message", (data, binary) => {
            if (!authorized() || upstream.readyState !== WebSocket.OPEN) return stop();
            const frame = checkedFrame(data, binary, route, responseIds);
            if (frame === undefined) {
              if (client.bufferedAmount > maxMessage) return stop();
              client.send(
                JSON.stringify({
                  type: "error",
                  error: {
                    code: "invalid_request",
                    message: "该请求引用的状态不属于当前模型连接，或请求格式无效。",
                  },
                }),
              );
              return;
            }
            if (upstream.bufferedAmount + Buffer.byteLength(frame) > maxMessage) return stop();
            upstream.send(frame);
          });
          upstream.on("message", (data, binary) => {
            if (
              !authorized() ||
              client.readyState !== WebSocket.OPEN ||
              client.bufferedAmount + data.length > maxMessage
            )
              return stop();
            if (!binary && route.kind === "responses") {
              try {
                const frame = JSON.parse(data.toString("utf8"));
                const id = frame.response?.id;
                if (
                  frame.type === "response.completed" &&
                  typeof id === "string" &&
                  id.length <= 512
                ) {
                  if (responseIds.size >= 256)
                    responseIds.delete(responseIds.values().next().value);
                  responseIds.add(id);
                }
              } catch {
                return stop();
              }
            }
            client.send(data, { binary });
          });
        });
      });
    } catch {
      stop(502);
    }
  }
  return {
    upgrade,
    close() {
      closed = true;
      clearInterval(timer);
      for (const connection of active) connection.stop();
      sockets.close();
    },
  };
}
