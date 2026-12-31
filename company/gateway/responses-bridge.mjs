import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import WebSocket from "ws";

const maxFrame = 32 * 1024 * 1024;
const idleMs = 120_000;
const maxIdle = 128;
const fastDelta = /^\{"type":"(response\.(?:output_text|reasoning_summary_text|reasoning_text|function_call_arguments|audio|audio_transcript)\.delta)",/;

// Only a finished exchange may enter the idle pool. Concurrent calls always own separate sockets.
export function responsesBridge(current) {
  const idle = new Map();
  const active = new Set();

  function discard(connection) {
    clearTimeout(connection.timer);
    active.delete(connection);
    if (idle.get(connection.key) === connection) idle.delete(connection.key);
    connection.socket.terminate();
  }

  function release(connection) {
    const { socket, key } = connection;
    if (!key || socket.readyState !== WebSocket.OPEN || !current(connection)) return discard(connection);
    if (idle.has(key)) discard(idle.get(key));
    if (idle.size >= maxIdle) discard(idle.values().next().value);
    socket.resume();
    idle.set(key, connection);
    connection.timer = setTimeout(() => discard(connection), idleMs);
    connection.timer.unref();
  }

  async function forward(target, dial, payload, signal, authorize, context) {
    const { stream, stream_options, background, ...request } = payload;
    const wire = JSON.stringify({ ...request, type: "response.create" });
    // Include the effective credentials so a rotated key file cannot reuse its old connection.
    const key = context?.session && createHash("sha256")
      .update(JSON.stringify([context.session, target.revision, dial.url, dial.headers, request.model]))
      .digest("hex");
    signal.throwIfAborted();
    const saved = idle.get(key);
    const reuse = saved?.socket.readyState === WebSocket.OPEN;
    const socket = reuse ? saved.socket : new WebSocket(dial.url, {
      headers: { ...dial.headers, "x-client-request-id": randomUUID() },
      followRedirects: false, perMessageDeflate: false, handshakeTimeout: 5000, maxPayload: maxFrame,
    });
    const connection = reuse ? saved : { ...target, socket, key };
    if (reuse) {
      clearTimeout(saved.timer);
      idle.delete(key);
    } else {
      active.add(connection);
      socket.on("error", () => discard(connection));
      socket.once("close", () => discard(connection));
      socket.on("message", () => {
        if (idle.get(key) === connection) discard(connection);
      });
      // Only a failed handshake permits HTTP fallback. A sent create may already be billable.
      try {
        await once(socket, "open", { signal });
      } catch {
        discard(connection);
        signal.throwIfAborted();
        if (!current(connection)) throw new Error("Model endpoint changed");
        return;
      }
    }
    try {
      signal.throwIfAborted();
      if (!current(connection)) throw new Error("Model endpoint changed");
      authorize?.();
      context?.transport("websocket");
    } catch (error) {
      discard(connection);
      throw error;
    }

    const result = stream ? undefined : Promise.withResolvers();
    let finished = false;
    let controller;
    const body = stream && new ReadableStream({
      start(value) { controller = value; },
      pull() { socket.resume(); },
      cancel() { fail(); },
    }, new ByteLengthQueuingStrategy({ highWaterMark: 256 * 1024 }));
    function detach() {
      finished = true;
      signal.removeEventListener("abort", fail);
      socket.off("close", fail);
      socket.off("message", receive);
    }
    function fail() {
      // A downstream reader can cancel queued SSE bytes after the socket was reused.
      if (finished) return;
      detach();
      discard(connection);
      const error = new Error("Responses WebSocket interrupted");
      controller?.error(error);
      result?.reject(error);
    }
    function receive(data, binary) {
      if (binary || !current(connection)) return fail();
      try {
        const raw = data.toString("utf8");
        const match = fastDelta.exec(raw);
        if (
          match &&
          raw.endsWith("}") &&
          !raw.includes("\n") &&
          !raw.includes("\r") &&
          !raw.includes('"response"') &&
          !raw.includes('"model"')
        ) {
          if (stream) {
            controller.enqueue(Buffer.from(`event: ${match[1]}\ndata: ${raw}\n\n`));
            if (controller.desiredSize <= 0) socket.pause();
          }
          return;
        }
        const event = JSON.parse(raw);
        if (typeof event?.type !== "string" || !/^[\w.-]+$/.test(event.type)) return fail();
        const failed = event.type === "error" || event.type === "response.failed" || event.type === "response.cancelled";
        const done = event.type === "response.completed" || event.type === "response.incomplete";
        if (done && (!event.response || typeof event.response !== "object")) return fail();
        if (event.response?.model) event.response.model = target.id;
        if (stream) {
          if (failed) {
            controller.enqueue(Buffer.from('event: error\ndata: {"type":"error","error":{"message":"模型服务暂不可用。"}}\n\n'));
          } else {
            controller.enqueue(Buffer.from(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`));
          }
          if (controller.desiredSize <= 0 && !done && !failed) socket.pause();
        }
        if (!done && !failed) return;
        detach();
        if (stream) controller.close();
        else result.resolve(failed ? new Response(null, { status: event.status === 429 ? 429 : 502 }) : Response.json(event.response));
        if (failed) discard(connection);
        else release(connection);
      } catch {
        fail();
      }
    }
    socket.once("close", fail);
    socket.on("message", receive);
    signal.addEventListener("abort", fail, { once: true });
    socket.send(wire);
    if (stream) return new Response(body, { headers: { "content-type": "text/event-stream" } });
    return result.promise;
  }

  return {
    forward,
    invalidate() {
      for (const connection of active) if (!current(connection)) discard(connection);
    },
    close() {
      for (const connection of active) discard(connection);
    },
  };
}
