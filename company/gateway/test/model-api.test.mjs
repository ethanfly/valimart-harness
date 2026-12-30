import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { employeeDirectory } from "../employees.mjs";
import { modelRegistry } from "../models.mjs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { gatewayFixture } from "./fixture.mjs";
import { verifyNativeModelMetadata } from "./model-native-metadata.mjs";

const prefix = "/desk/model-api/v1";

// 注册新端点现在明确保持 []；通过实际选择操作发布模型，不能依赖旧自动发现副作用。
async function registerSelectedModel(gateway, endpoint, protocol, selectedModel, save) {
  const fields = { mode: "model", endpoint, [`protocol-${protocol}`]: "on" };
  const created = await save({ ...fields, action: "save-endpoint" });
  assert.equal(created.status, 303);
  await created.body.cancel();
  const { root, staff } = gateway;
  const directory = employeeDirectory(join(root, "employees.sqlite"), staff.tenantId);
  let revision;
  try {
    const snapshot = modelRegistry(directory.db, staff.tenantId).getEndpointSnapshot(endpoint);
    assert.deepEqual(snapshot.entry.models, []);
    revision = snapshot.revision;
  } finally {
    directory.close();
  }
  const selected = await save({
    mode: "model",
    action: "add-selected-models",
    endpoint,
    selectedModel,
    revision,
  });
  assert.equal(selected.status, 303);
  await selected.body.cancel();
}

// 服务端模型目录的唯一所有者是网关注册表：目录现场拉取、协议准入、密钥与上游都留在服务端。
test(
  "employee model API filters upstream metadata, enforces login and origin, and streams inference",
  { timeout: 45000 },
  async () => {
    const tmp = await mkdtemp(join(tmpdir(), "huilima-model-api-"));
    let gateway;
    const pendingStreams = new Set();
    const seen = [];
    const upstream = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      seen.push({ path: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() });
      if (req.url === "/secondary/v1/models")
        return res.end(JSON.stringify({ data: [{ id: "second-model" }] }));
      if (req.method === "GET" && req.url.startsWith("/v1/models")) {
        const format =
          req.headers["user-agent"] === "grok-shell"
            ? "grok"
            : req.url.includes("?client_version=")
              ? "codex"
              : req.headers["anthropic-version"] || req.headers["user-agent"] === "claude-cli"
                ? "anthropic"
                : undefined;
        if (format) {
          res.writeHead(200, { "Content-Type": "application/json", "Set-Cookie": "hidden=1" });
          return res.end(JSON.stringify({ format }));
        }
      }
      if (req.url === "/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ data: [{ id: "fixture-model", private: "hidden" }] }));
      }
      if (
        req.method === "GET" &&
        /^(\/v1\/models\/fixture-model|\/v1beta\/models(?:\/fixture-model)?)$/.test(req.url)
      ) {
        res.writeHead(200, { "Content-Type": "application/json", "Set-Cookie": "hidden=1" });
        return res.end(
          JSON.stringify({ name: req.url, supportedGenerationMethods: ["generateContent"] }),
        );
      }
      if (req.url.startsWith("/v1beta/interactions") && JSON.parse(seen.at(-1).body).store) {
        const input = JSON.parse(seen.at(-1).body);
        const interaction = {
          object: "interaction",
          status: "completed",
          id: `interaction_${seen.length}`,
        };
        if (input.stream) {
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.write(`event: interaction.completed\r\ndata: ${JSON.stringify({ interaction })}\r`);
          return res.end("\n\r\n");
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify(interaction));
      }
      if (
        [
          "/v1/realtime/translations",
          "/v1/realtime/translations/client_secrets",
          "/v1/realtime/transcription_sessions",
        ].includes(req.url)
      ) {
        res.writeHead(501, { "Content-Type": "application/json" });
        return res.end('{"error":{"code":"realtime_capability_not_supported"}}');
      }
      if (req.url.startsWith("/muse-code/")) {
        res.writeHead(200, { "Content-Type": "application/json", "Set-Cookie": "private=hidden" });
        return res.end(JSON.stringify({ url: req.url, method: req.method }));
      }
      if (req.url === "/v1beta/interactions") {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end('{"status":"completed"}');
      }
      if (req.url === "/v1beta/interactions?alt=sse") {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        return res.end('event: interaction.completed\ndata: {"status":"completed"}\n\n');
      }
      if (req.url === "/v1/images/edits" || req.url === "/v1/alpha/search") {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end('{"ok":true}');
      }
      if (req.url === "/v1/audio/speech" || req.url === "/v1/tts") {
        res.writeHead(200, {
          "Content-Type": req.url.endsWith("speech") ? "audio/wav" : "audio/mpeg",
          "Set-Cookie": "unexpected=1",
        });
        return res.end(Buffer.from([0x01, 0x02, 0x03]));
      }
      if (req.url === "/v1/responses" && JSON.parse(seen.at(-1).body).store === true) {
        const response = { id: `resp_${seen.length}`, object: "response", status: "completed" };
        if (JSON.parse(seen.at(-1).body).stream) {
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          return res.end(`data: ${JSON.stringify({ type: "response.completed", response })}\n\n`);
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify(response));
      }
      if (req.url === "/v1/responses") {
        res.writeHead(429, {
          "Content-Type": "application/json",
          "Set-Cookie": "unexpected=1",
        });
        return res.end(JSON.stringify({ error: { message: "quota" } }));
      }
      res.writeHead(200, { "Content-Type": "text/event-stream", "Set-Cookie": "unexpected=1" });
      res.write("data: first\n\n");
      pendingStreams.add(res);
      res.once("close", () => pendingStreams.delete(res));
    });
    upstream.on("upgrade", (_, socket) => socket.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\n\r\n"));
    try {
      await new Promise((ok) => upstream.listen(0, "127.0.0.1", ok));
      const cpaKeyFile = join(tmp, "cpa.key");
      await writeFile(cpaKeyFile, "fixture-service-key");
      gateway = await gatewayFixture({
        cpaOrigin: `http://127.0.0.1:${upstream.address().port}`,
        cpaKeyFile,
      });
      const request = (path, init) =>
        fetch(`${gateway.origin}${path}`, { signal: AbortSignal.timeout(10000), ...init });
      const listPath = `${prefix}/models`;
      const response = await request(listPath);
      assert.equal(response.status, 401);
      assert.equal(typeof (await response.json()).error.message, "string");
      const login = async (staff) => {
        const response = await request("/desk/login", {
          method: "POST",
          redirect: "manual",
          headers: { origin: gateway.origin },
          body: new URLSearchParams({ account: staff.employeeId, password: staff.password }),
        });
        assert.equal(response.status, 303);
        await response.body.cancel();
        return response.headers.get("set-cookie").split(";", 1)[0];
      };
      const cookie = await login(gateway.staff);
      const get = (path) => request(path, { headers: { cookie } });
      const send = (path, headers = {}, signal, model = "fixture-model") =>
        request(path, {
          method: "POST",
          ...(signal && { signal }),
          headers: {
            cookie,
            origin: gateway.origin,
            "content-type": "application/json",
            ...headers,
          },
          body: JSON.stringify({ model, stream: true }),
        });
      const initialDirectory = await (await get(listPath)).json();
      assert.deepEqual(initialDirectory, {
        object: "list",
        data: [
          {
            id: "fixture-model",
            object: "model", supportsImage: false,
            name: "fixture-model",
            protocol: "chat-completions",
            protocols: ["chat-completions", "images", "messages", "responses"],
          },
        ],
        default: null,
        status: "ready",
      });
      assert.equal((await get(`${prefix}/management`)).status, 404);
      assert.equal(
        (await send(`${prefix}/chat/completions`, { origin: "https://invalid.example" })).status,
        403,
      );
      assert.equal(
        (await send(`${prefix}/chat/completions`, { "content-type": "text/plain" })).status,
        415,
      );
      assert.equal(seen.length, 1);
      const stream = await send(`${prefix}/chat/completions`, {
        authorization: "Bearer untrusted",
        "x-api-key": "untrusted",
      });
      assert.equal(stream.status, 200);
      assert.equal(stream.headers.get("set-cookie"), null);
      const reader = stream.body.getReader();
      const decode = (chunk) => Buffer.from(chunk).toString();
      assert.equal(decode((await reader.read()).value), "data: first\n\n");
      [...pendingStreams][0].end("data: [DONE]\n\n");
      assert.equal(decode((await reader.read()).value), "data: [DONE]\n\n");
      assert.equal((await reader.read()).done, true);
      const openStreams = await Promise.all(
        Array.from({ length: 4 }, () => send(`${prefix}/chat/completions`)),
      );
      assert.ok(openStreams.every(({ status }) => status === 200));
      const limited = await send(`${prefix}/chat/completions`);
      assert.equal(limited.status, 429);
      assert.equal(limited.headers.get("retry-after"), "1");
      await limited.text();
      assert.equal((await request("/healthz")).status, 200);
      assert.equal((await get(listPath)).status, 200);
      for (const response of pendingStreams) response.end("data: [DONE]\n\n");
      await Promise.all(openStreams.map((response) => response.text()));
      const rateLimit = await send(`${prefix}/responses`);
      assert.equal(rateLimit.status, 429);
      assert.equal(rateLimit.headers.get("set-cookie"), null);
      assert.equal((await rateLimit.json()).error.message, "模型服务暂不可用。");
      assert.deepEqual(
        seen.map((r) => r.path),
        ["/v1/models", ...Array(5).fill("/v1/chat/completions"), "/v1/responses"],
      );
      for (const req of seen) {
        assert.equal(req.headers.authorization, "Bearer fixture-service-key");
        assert.equal(req.headers.cookie, undefined);
        assert.equal(
          req.headers["x-api-key"],
          req.path === "/v1/models" ? "fixture-service-key" : undefined,
        );
      }
      assert.deepEqual(JSON.parse(seen[1].body), { model: "fixture-model", stream: true });

      const imageEdit = `${prefix}/images/edits`;
      const upload = new FormData();
      upload.set("image", new Blob(["fixture pixels"], { type: "image/png" }), "fixture.png");
      upload.set("prompt", "make it blue");
      const uploaded = await request(imageEdit, {
        method: "POST",
        headers: { cookie, origin: gateway.origin },
        body: upload,
      });
      assert.equal(uploaded.status, 200);
      assert.deepEqual(await uploaded.json(), { ok: true });
      assert.equal(seen.at(-1).path, "/v1/images/edits");
      assert.match(seen.at(-1).headers["content-type"], /^multipart\/form-data; boundary=/);
      assert.match(seen.at(-1).body, /fixture pixels/);
      assert.equal(seen.at(-1).headers.cookie, undefined);
      for (const [path, type] of [
        ["/audio/speech", "audio/wav"],
        ["/tts", "audio/mpeg"],
      ]) {
        const speech = await send(prefix + path);
        assert.equal(speech.status, 200);
        assert.equal(speech.headers.get("content-type"), type);
        assert.equal(speech.headers.get("set-cookie"), null);
        assert.deepEqual(Buffer.from(await speech.arrayBuffer()), Buffer.from([1, 2, 3]));
      }
      assert.deepEqual(await (await send(`${prefix}/alpha/search`)).json(), { ok: true });

      const api = "/desk/model-api";
      await verifyNativeModelMetadata({ request, send, cookie, seen, initialDirectory });
      const codex = await send(`${api}/backend-api/codex/alpha/search`);
      assert.deepEqual(await codex.json(), { ok: true });
      assert.equal(seen.at(-1).path, "/v1/alpha/search");

      const muse = `${api}/muse-code`;
      for (const subpath of ["models", "config?channel=public", "search", "browser_open"]) {
        const method = subpath === "search" || subpath === "browser_open" ? "POST" : "GET";
        const result = await (method === "POST" ? send : get)(`${muse}/${subpath}`);
        assert.equal(result.status, 200);
        assert.equal(result.headers.get("set-cookie"), null);
        assert.deepEqual(await result.json(), { url: `/muse-code/${subpath}`, method });
      }
      assert.equal((await get(`${muse}/config?channel=public&key=private`)).status, 404);

      for (const [method, path] of [
        ["GET", "/realtime/translations"],
        ["POST", "/realtime/translations"],
        ["POST", "/realtime/translations/client_secrets"],
        ["POST", "/realtime/transcription_sessions"],
      ]) {
        const capability = await request(`${prefix}${path}`, {
          method,
          headers: {
            cookie,
            origin: gateway.origin,
            ...(method === "POST" && { "content-type": "application/json" }),
          },
          ...(method === "POST" && { body: "{}" }),
        });
        assert.equal(capability.status, 501, `${method} ${path}`);
        assert.equal((await capability.json()).error.code, "realtime_capability_not_supported");
        assert.equal(seen.at(-1).headers.cookie, undefined);
        assert.equal(seen.at(-1).headers.authorization, "Bearer fixture-service-key");
      }

      const interaction = "/desk/model-api/v1beta/interactions";
      const interact = (body, path = interaction, account = cookie) =>
        request(path, {
          method: "POST",
          headers: {
            cookie: account,
            origin: gateway.origin,
            "content-type": "application/json",
            "x-http-session-id": "untrusted-session",
          },
          body,
        });
      const input = { model: "fixture-model", input: "hello" };
      const beforeInteractions = seen.length;
      for (const extra of [
        { previous_interaction_id: "foreign-interaction" },
        { environment_id: "foreign-environment" },
        { session_id: "foreign-session" },
        { agent: "background-agent" },
        { background: true },
      ]) {
        const denied = await interact(JSON.stringify({ ...input, ...extra }));
        assert.equal(denied.status, 400);
        await denied.body.cancel();
      }
      const rejectedQuery = await interact(JSON.stringify(input), `${interaction}?key=ignored`);
      assert.equal(rejectedQuery.status, 404);
      await rejectedQuery.body.cancel();
      assert.equal(seen.length, beforeInteractions);
      const single = await interact(JSON.stringify(input));
      assert.deepEqual(await single.json(), { status: "completed" });
      const streamed = await interact(
        JSON.stringify({ ...input, stream: true, store: false }),
        `${interaction}?alt=sse`,
      );
      assert.equal(streamed.status, 200);
      assert.match(await streamed.text(), /event: interaction\.completed/);
      const [plainRequest, sseRequest] = seen.slice(beforeInteractions);
      assert.deepEqual(JSON.parse(plainRequest.body), { ...input, store: false });
      assert.deepEqual(JSON.parse(sseRequest.body), { ...input, stream: true, store: false });
      for (const { headers } of [plainRequest, sseRequest]) {
        assert.match(headers["x-http-session-id"], /^[a-f0-9-]{36}$/);
        assert.equal(headers.authorization, "Bearer fixture-service-key");
        assert.equal(headers.cookie, undefined);
      }
      assert.notEqual(
        plainRequest.headers["x-http-session-id"],
        sseRequest.headers["x-http-session-id"],
      );

      const directory = employeeDirectory(
        join(gateway.root, "employees.sqlite"),
        gateway.staff.tenantId,
      );
      const others = Array.from({ length: 4 }, (_, index) => ({
        ...gateway.staff,
        employeeId: `test.concurrent-${index}`,
        password: randomBytes(20).toString("hex"),
      }));
      try {
        for (const employee of others) await directory.provision(employee);
      } finally {
        directory.close();
      }
      const [second, third, fourth, waiting] = await Promise.all(others.map(login));
      const stored = await interact(JSON.stringify({ ...input, store: true }));
      assert.equal(stored.status, 200);
      const prior = (await stored.json()).id;
      const continuedInput = { ...input, store: true, previous_interaction_id: prior };
      const peer = second;
      const beforeForeign = seen.length;
      assert.equal((await interact(JSON.stringify(continuedInput), interaction, peer)).status, 404);
      assert.equal(
        (await interact(JSON.stringify({ ...continuedInput, model: "other" }))).status,
        404,
      );
      assert.equal(seen.length, beforeForeign);
      const continued = await interact(
        JSON.stringify({ ...continuedInput, stream: true }),
        `${interaction}?alt=sse`,
      );
      assert.equal(continued.status, 200);
      const sseId = /"id":"(interaction_\d+)"/.exec(await continued.text())?.[1];
      assert.ok(sseId);
      assert.equal(JSON.parse(seen.at(-1).body).previous_interaction_id, prior);
      const next = await interact(
        JSON.stringify({ ...continuedInput, previous_interaction_id: sseId }),
      );
      assert.equal(next.status, 200);
      await next.body.cancel();

      const responsesPath = `${prefix}/responses`;
      const respond = (input, account = cookie, path = responsesPath) =>
        request(path, {
          method: "POST",
          headers: { cookie: account, origin: gateway.origin, "content-type": "application/json" },
          body: JSON.stringify({ model: "fixture-model", store: true, ...input }),
        });
      const firstResponse = await respond({ input: "hello" });
      assert.equal(firstResponse.status, 200);
      const previousResponseId = (await firstResponse.json()).id;
      const previous = { previous_response_id: previousResponseId };
      const beforeResponses = seen.length;
      assert.equal((await respond(previous, second)).status, 404);
      assert.equal(
        (await respond(previous, second, `${api}/backend-api/codex/responses/compact`)).status,
        404,
      );
      assert.equal((await respond({ ...previous, model: "other" })).status, 404);
      assert.equal(
        (await respond({ input: [{ type: "item_reference", id: "foreign" }] })).status,
        400,
      );
      assert.equal((await respond({ conversation: "unbound" })).status, 400);
      assert.equal(seen.length, beforeResponses);
      const continuation = await respond({ ...previous, stream: true });
      assert.equal(continuation.status, 200);
      const continuationId = /"id":"(resp_\d+)"/.exec(await continuation.text())?.[1];
      assert.ok(continuationId);
      assert.equal(JSON.parse(seen.at(-1).body).previous_response_id, previousResponseId);
      const finalResponse = await respond({ previous_response_id: continuationId });
      assert.equal(finalResponse.status, 200);
      await finalResponse.body.cancel();

      // 单端点并发上限为 8，跨两个登记端点才能验证网关 16 个名额。
      await registerSelectedModel(
        gateway,
        `http://127.0.0.1:${upstream.address().port}/secondary`,
        "chat-completions",
        "second-model",
        (fields) =>
          request("/desk/settings", {
            method: "POST",
            redirect: "manual",
            headers: { cookie, origin: gateway.origin },
            body: new URLSearchParams(fields),
          }),
      );
      const chat = `${prefix}/chat/completions`;
      const cancel = new AbortController();
      const first = await send(
        chat,
        {},
        AbortSignal.any([cancel.signal, AbortSignal.timeout(10000)]),
      );
      assert.equal(first.status, 200);
      const [upstreamToCancel] = pendingStreams;
      const active = await Promise.all(
        [cookie, second].flatMap((cookie, index) =>
          Array.from({ length: index === 0 ? 3 : 4 }, () => send(chat, { cookie })),
        ),
      );
      assert.equal(pendingStreams.size, 8);
      const endpointLimited = await send(chat, { cookie: third });
      assert.equal(endpointLimited.status, 429);
      assert.equal(endpointLimited.headers.get("retry-after"), "1");
      await endpointLimited.body.cancel();
      active.push(
        ...(await Promise.all(
          [third, fourth].flatMap((cookie) =>
            Array.from({ length: 4 }, () => send(chat, { cookie }, undefined, "second-model")),
          ),
        )),
      );
      assert.ok(active.every(({ status }) => status === 200));
      assert.equal(pendingStreams.size, 16);
      const globallyLimited = await send(chat, { cookie: waiting });
      assert.equal(globallyLimited.status, 429);
      assert.equal(globallyLimited.headers.get("retry-after"), "1");
      await globallyLimited.body.cancel();
      assert.equal(pendingStreams.size, 16);
      const [catalogAtCapacity, healthAtCapacity, memoryAtCapacity] = await Promise.all([
        request(listPath, { headers: { cookie: waiting } }),
        request("/healthz"),
        request("/desk/recall", {
          method: "POST",
          headers: { cookie, origin: gateway.origin },
          body: new URLSearchParams({ scope: "role", text: "Seal the day from the log file" }),
        }),
      ]);
      assert.equal(catalogAtCapacity.status, 200);
      assert.equal((await catalogAtCapacity.json()).data[0]?.id, "fixture-model");
      assert.equal(healthAtCapacity.status, 200);
      assert.equal(await healthAtCapacity.text(), "ok");
      assert.equal(memoryAtCapacity.status, 200);
      assert.match(await memoryAtCapacity.text(), /Seal the day from the log file/);
      assert.equal(pendingStreams.size, 16);
      const upstreamClosed = once(upstreamToCancel, "close", { signal: AbortSignal.timeout(5000) });
      cancel.abort();
      await upstreamClosed;
      const admitted = await send(chat, { cookie: waiting });
      assert.equal(admitted.status, 200);
      assert.equal(pendingStreams.size, 16);
      for (const response of pendingStreams) response.end("data: [DONE]\n\n");
      await Promise.all([...active, admitted].map((response) => response.text()));
      assert.equal(
        (
          await request("/desk/logout", {
            method: "POST",
            redirect: "manual",
            headers: { origin: gateway.origin, cookie },
          })
        ).status,
        303,
      );
      assert.equal((await get(listPath)).status, 401);
    } finally {
      for (const response of pendingStreams) response.end();
      await gateway?.close();
      await new Promise((ok) => upstream.close(ok));
      await rm(tmp, { recursive: true, force: true });
    }
  },
);

test(
  "gateway admits inference only for the protocol the endpoint is registered for",
  { timeout: 30000 },
  async () => {
    const tmp = await mkdtemp(join(tmpdir(), "huilima-model-proto-"));
    let gateway;
    const hits = [];
    const upstream = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      hits.push({ path: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() });
      if (req.url === "/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ object: "response", model: "fixture-model" }));
    });
    upstream.on("upgrade", (_, socket) => socket.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\n\r\n"));
    try {
      await new Promise((ok) => upstream.listen(0, "127.0.0.1", ok));
      const cpaKeyFile = join(tmp, "cpa.key");
      await writeFile(cpaKeyFile, "fixture-service-key");
      gateway = await gatewayFixture({
        cpaOrigin: `http://127.0.0.1:${upstream.address().port}`,
        cpaKeyFile,
      });
      const request = (path, init) =>
        fetch(`${gateway.origin}${path}`, { ...init, signal: AbortSignal.timeout(8000) });
      const login = await request("/desk/login", {
        method: "POST",
        redirect: "manual",
        headers: { origin: gateway.origin },
        body: new URLSearchParams({
          account: gateway.staff.employeeId,
          password: gateway.staff.password,
        }),
      });
      const cookie = login.headers.get("set-cookie").split(";", 1)[0];
      const post = (path, model = "fixture-model") =>
        request(path, {
          method: "POST",
          headers: {
            cookie,
            origin: gateway.origin,
            "content-type": "application/json",
          },
          body: JSON.stringify({ model, stream: false }),
        });
      for (const path of ["/responses", "/messages"]) {
        const response = await post(prefix + path);
        assert.equal(response.status, 200);
        assert.equal((await response.json()).model, "fixture-model");
      }
      const messageHeaders = hits.at(-1).headers;
      assert.equal(messageHeaders["anthropic-version"], "2023-06-01");
      assert.equal(messageHeaders["x-api-key"], "fixture-service-key");
      assert.equal(messageHeaders.authorization, "Bearer fixture-service-key");
      const missing = await request(`${prefix}/chat/completions`, {
        method: "POST",
        headers: { cookie, origin: gateway.origin, "content-type": "application/json" },
        body: JSON.stringify({ model: "unregistered-model", stream: false }),
      });
      assert.equal(missing.status, 400);
      assert.ok((await missing.json()).error.message.length > 0);
      // chat-completions 路径可到达上游，并保留请求体。
      const ok = await post(`${prefix}/chat/completions`);
      assert.equal(ok.status, 200);
      assert.deepEqual(
        hits.filter((h) => h.path !== "/v1/models").map((h) => h.path),
        ["/v1/responses", "/v1/messages", "/v1/chat/completions"],
      );
      assert.deepEqual(JSON.parse(hits.at(-1).body), { model: "fixture-model", stream: false });
      const endpoint = `http://127.0.0.1:${upstream.address().port}`;
      const configure = async (fields) => {
        const response = await request("/desk/settings", {
          method: "POST",
          redirect: "manual",
          headers: { cookie, origin: gateway.origin },
          body: new URLSearchParams({ mode: "model", endpoint, ...fields }),
        });
        assert.equal(response.status, 303);
        await response.body.cancel();
      };
      await configure({ action: "save-endpoint", "protocol-messages": "on" });
      const calls = () => hits.filter((h) => h.path !== "/v1/models").length;
      const before = calls();
      for (const path of [
        "/v1/responses",
        "/v1/responses/compact",
        "/backend-api/codex/responses",
        "/v1/images/edits",
        "/v1/realtime/translations",
        "/v1beta/interactions",
        "/v1/videos",
      ]) {
        const response = await post("/desk/model-api" + path);
        assert.equal(response.status, path === "/v1/responses" ? 400 : 503, path);
        await response.body.cancel();
      }
      assert.equal(calls(), before);
      const count = await post(prefix + "/messages/count_tokens");
      assert.equal(count.status, 200);
      await count.body.cancel();
      const after = calls();
      for (const action of ["toggle-endpoint", "delete-endpoint"]) {
        await configure({ action, enabled: "0" });
        for (const path of [
          "/messages/count_tokens",
          "/audio/speech",
          "/videos",
          "/realtime/client_secrets",
        ]) {
          const denied = await post(prefix + path);
          assert.equal(denied.status, 503, path);
          await denied.body.cancel();
        }
        const metadata = await request(prefix + "/models/fixture-model", { headers: { cookie } });
        assert.equal(metadata.status, 503);
        await metadata.body.cancel();
        assert.equal(calls(), after);
      }
    } finally {
      await gateway?.close();
      await new Promise((ok) => upstream.close(ok));
      await rm(tmp, { recursive: true, force: true });
    }
  },
);

test(
  "admin saves endpoints and a default model on the settings page without restarting the gateway",
  { timeout: 30000 },
  async () => {
    const tmp = await mkdtemp(join(tmpdir(), "huilima-model-settings-"));
    let gateway;
    const catalogs = [];
    const inferences = [];
    const upstream = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      if (req.url.endsWith("/v1/models")) {
        catalogs.push(req.headers.authorization);
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ data: [{ id: "catalog-model" }] }));
      }
      if (req.url.endsWith("/v1/responses")) {
        const input = JSON.parse(Buffer.concat(chunks).toString());
        inferences.push({ path: req.url, input });
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(
          JSON.stringify({ id: "same_upstream_id", object: "response", status: "completed" }),
        );
      }
      res.writeHead(404).end();
    });
    try {
      await new Promise((ok) => upstream.listen(0, "127.0.0.1", ok));
      const endpoint = `http://127.0.0.1:${upstream.address().port}`;
      gateway = await gatewayFixture();
      const base = gateway.origin;
      const login = async (account) => {
        const res = await fetch(`${base}/desk/login`, {
          method: "POST",
          redirect: "manual",
          headers: { origin: base, "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ account, password: gateway.staff.password }),
        });
        return res.headers.get("set-cookie").split(";", 1)[0];
      };
      const cookie = await login(gateway.staff.employeeId);
      // 管理页只对本租户管理员开放。fixture 把 settingsAdmin 设成该员工。
      const form = (fields) => new URLSearchParams(fields);
      const save = (fields) =>
        fetch(`${base}/desk/settings`, {
          method: "POST",
          redirect: "manual",
          headers: {
            cookie,
            origin: base,
            "content-type": "application/x-www-form-urlencoded",
          },
          body: form(fields),
        });
      // 初始默认模型为空。
      let list = await fetch(`${base}/desk/model-api/v1/models`, { headers: { cookie } });
      assert.equal((await list.json()).default, null);
      assert.equal(catalogs.length, 0);
      await registerSelectedModel(gateway, endpoint, "responses", "catalog-model", save);
      assert.equal(
        (await save({ mode: "model", action: "set-default", model: "unknown-model" })).status,
        400,
      );
      const settings = await (await fetch(`${base}/desk/settings`, { headers: { cookie } })).text();
      assert.doesNotMatch(settings, /name="keyFile"/);
      const unsupported = await fetch(`${base}/desk/model-api/v1/chat/completions`, {
        method: "POST",
        headers: { cookie, origin: base, "content-type": "application/json" },
        body: JSON.stringify({ model: "catalog-model", messages: [] }),
      });
      assert.equal(unsupported.status, 400);
      const noCpa = await fetch(`${base}${prefix}/responses/compact`, {
        method: "POST",
        headers: { cookie, origin: base, "content-type": "application/json" },
        body: JSON.stringify({ model: "catalog-model" }),
      });
      assert.equal(noCpa.status, 503);
      await noCpa.body.cancel();
      assert.equal(catalogs.length, 1);
      assert.equal(catalogs[0], undefined);
      const setDefault = await save({
        mode: "model",
        action: "set-default",
        model: "catalog-model",
      });
      assert.equal(setDefault.status, 303);
      list = await fetch(`${base}/desk/model-api/v1/models`, { headers: { cookie } });
      assert.equal((await list.json()).default, "catalog-model");
      const responses = (model, fields) =>
        fetch(`${base}${prefix}/responses`, {
          method: "POST",
          headers: { cookie, origin: base, "content-type": "application/json" },
          body: JSON.stringify({ model, ...fields }),
        });
      const created = await responses("catalog-model", { store: true });
      assert.equal(created.status, 200);
      const originalId = (await created.json()).id;
      const otherEndpoint = endpoint + "/other";
      await registerSelectedModel(gateway, otherEndpoint, "responses", "catalog-model", save);
      const published = await (
        await fetch(`${base}${prefix}/models`, { headers: { cookie } })
      ).json();
      const alias = published.data.find((m) => m.id !== "catalog-model").id;
      assert.match(alias, /^vm-[a-f0-9]{64}$/);
      const foreign = await responses(alias, { previous_response_id: originalId });
      assert.equal(foreign.status, 404);
      await foreign.body.cancel();
      assert.equal(inferences.length, 1);
      const second = await responses(alias, { store: true });
      assert.equal(second.status, 200);
      assert.equal((await second.json()).id, originalId);
      const continued = await responses(alias, { previous_response_id: originalId });
      assert.equal(continued.status, 200);
      await continued.body.cancel();
      assert.deepEqual(
        inferences.map((r) => r.path),
        ["/v1/responses", "/other/v1/responses", "/other/v1/responses"],
      );
      assert.ok(inferences.every((r) => r.input.model === "catalog-model"));
      assert.equal(
        (await save({ mode: "model", action: "delete-endpoint", endpoint: otherEndpoint })).status,
        303,
      );
      assert.equal(
        (await save({ mode: "model", action: "toggle-endpoint", endpoint, enabled: "0" })).status,
        303,
      );
      const disabled = await (
        await fetch(`${base}/desk/model-api/v1/models`, { headers: { cookie } })
      ).json();
      assert.deepEqual(disabled, { object: "list", data: [], default: null, status: "ready" });
      assert.equal((await save({ mode: "model", action: "clear-default" })).status, 303);
      // 退出登录后不得访问管理面。
      const logout = await fetch(`${base}/desk/logout`, {
        method: "POST",
        redirect: "manual",
        headers: { origin: base, cookie },
      });
      assert.equal(logout.status, 303);
      const denied = await fetch(`${base}/desk/settings`, {
        method: "POST",
        redirect: "manual",
        headers: { origin: base, "content-type": "application/x-www-form-urlencoded" },
        body: form({ mode: "model", action: "set-default", model: "catalog-model" }),
      });
      assert.equal(denied.status, 401);
    } finally {
      await gateway?.close();
      await new Promise((ok) => upstream.close(ok));
      await rm(tmp, { recursive: true, force: true });
    }
  },
);
