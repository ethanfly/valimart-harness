import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import WebSocket, { WebSocketServer } from "ws";
import { employeeDirectory } from "../employees.mjs";
import { modelRegistry } from "../models.mjs";
import { startGateway } from "../server.mjs";
import { waitForUsage } from "./usage-fixture.mjs";

const path = "/desk/model-api/v1/responses";
const realtime = "/desk/model-api/v1/realtime";

test("HTTP Responses use authenticated pooled sockets, with fallback only before sending", { timeout: 15000 }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "valimart-ws-bridge-"));
  const tenantId = "bridge";
  const directory = employeeDirectory(join(home, "employees.sqlite"), tenantId);
  const registry = modelRegistry(directory.db, tenantId);
  const handshakes = [];
  const posts = [];
  const frames = [];
  const sockets = new WebSocketServer({ noServer: true });
  const upstream = createServer(async (req, res) => {
    if (req.url === "/team/v1/models") return res.end(JSON.stringify({ data: [{ id: "demo" }] }));
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    posts.push({ body: JSON.parse(Buffer.concat(chunks)), authorization: req.headers.authorization });
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"id":"via_http"}');
  });
  let gateway;
  t.after(async () => {
    await gateway?.close();
    for (const peer of sockets.clients) peer.terminate();
    sockets.close();
    await new Promise((done) => upstream.close(done));
    directory.close();
    await rm(home, { recursive: true, force: true });
  });
  const delta = Promise.withResolvers();
  let reject = false;
  upstream.on("upgrade", (req, socket, head) => {
    handshakes.push({ path: req.url, headers: req.headers });
    if (reject) return socket.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\n\r\n");
    sockets.handleUpgrade(req, socket, head, (peer) => {
      peer.on("message", async (data) => {
        const frame = JSON.parse(data);
        frames.push(frame);
        if (frame.input === "drop") return peer.terminate();
        if (frame.input === "failed") return peer.send('{"type":"error","error":{"message":"private"}}');
        if (frame.input === "hold") {
          peer.send('{"type":"response.output_text.delta","delta":"你好"}');
          await delta.promise;
        }
        if (frame.input === "cancel") return peer.send('{"type":"response.created"}');
        const response = { id: "resp_1", model: frame.model, status: "completed", object: "response", usage: { input_tokens: 3, output_tokens: 2 } };
        peer.send(JSON.stringify({ type: "response.completed", response }));
      });
    });
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${upstream.address().port}`;
  const endpoint = origin + "/team";
  const config = { endpoint, protocols: ["responses"], supportsWebSocket: true, apiKey: "service-key", headers: { "X-Team": "demo" } };
  registry.putEndpoint(config);
  registry.modelId(origin + "/other", "demo");
  const model = registry.modelId(endpoint, "demo");
  assert.notEqual(model, "demo");
  const password = "test-only-bridge-password";
  for (const id of ["alice", "bob"]) await directory.provision({ employeeId: id, roleId: "test", displayName: id, password });
  const alice = await directory.login("alice", password);
  const bob = await directory.login("bob", password);
  gateway = await startGateway({ home, tenantId, port: 0, krouterOrigin: origin, settingsAdmin: "alice" });
  const request = (input, options = {}, token = alice, signal, session = "one") => fetch(gateway.origin + path, {
    method: "POST", signal,
    headers: { "content-type": "application/json", "x-valimart-session": token, "x-opencode-session-id": session, authorization: "Bearer client-key", cookie: "private=value" },
    body: JSON.stringify({ model, input, ...options }),
  });
  const catalog = await fetch(gateway.origin + "/desk/model-api/v1/models", { headers: { "x-valimart-session": alice } });
  const entry = (await catalog.json()).data[0];
  assert.equal(entry.supportsWebSocket, true);
  assert.equal(entry.endpoint, undefined);
  const response = await request("hold", { stream: true, stream_options: { include_usage: true }, store: true });
  const transport = (r) => r.headers.get("x-valimart-upstream-transport");
  assert.equal(transport(response), "websocket");
  assert.match(response.headers.get("content-type"), /^text\/event-stream/);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  assert.match((await reader.read()).value, /event: response.output_text.delta\ndata: .*你好/);
  assert.equal(handshakes[0].path, "/team/v1/responses");
  assert.equal(handshakes[0].headers.authorization, "Bearer service-key");
  assert.equal(handshakes[0].headers["x-team"], "demo");
  assert.equal(handshakes[0].headers["x-valimart-session"], undefined);
  assert.equal(handshakes[0].headers.cookie, undefined);
  assert.deepEqual(frames[0], { type: "response.create", input: "hold", model: "demo", store: true });
  delta.resolve();
  assert.match((await reader.read()).value, /event: response.completed/);
  assert.equal((await reader.read()).done, true);
  const next = await request("next", { previous_response_id: "resp_1" });
  assert.equal((await next.json()).model, model);
  assert.equal(frames[1].previous_response_id, "resp_1");
  assert.equal(handshakes.length, 1);
  const usage = await waitForUsage(home, tenantId, (s) => s.totals.successCount === 2);
  assert.equal(usage.totals.inputTokens, 6);
  assert.equal(usage.totals.outputTokens, 4);
  assert.equal((await request("next", { previous_response_id: "resp_1" }, bob)).status, 404);
  const failed = await request("failed", {}, bob);
  assert.equal(failed.status, 503);
  assert.doesNotMatch(await failed.text(), /private/);
  assert.equal(handshakes.length, 2);
  assert.equal((await request("other session", {}, alice, undefined, "two")).status, 200);
  assert.equal(handshakes.length, 3);
  const dropped = await request("drop");
  assert.equal(dropped.status, 503);
  assert.equal(transport(dropped), "websocket");
  assert.equal(handshakes.length, 3);
  assert.equal(posts.length, 0);
  const abort = new AbortController();
  const stream = await request("cancel", { stream: true }, alice, abort.signal);
  const peer = [...sockets.clients].at(-1);
  const closed = once(peer, "close");
  abort.abort();
  await stream.body.cancel().catch(() => {});
  await closed;
  reject = true;
  const fallback = await request("fallback");
  assert.equal(transport(fallback), "http-fallback");
  assert.equal((await fallback.json()).id, "via_http");
  assert.deepEqual(posts, [{ body: { model: "demo", input: "fallback" }, authorization: "Bearer service-key" }]);
  const attempts = handshakes.length;
  registry.putEndpoint({ ...config, supportsWebSocket: false });
  assert.equal(transport(await request("http")), "http");
  assert.equal(handshakes.length, attempts);
});

test("Responses upgrades use registered endpoints, employee sessions and public model IDs", { timeout: 12000 }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "valimart-endpoint-ws-"));
  const tenantId = "custom-ws";
  const directory = employeeDirectory(join(home, "employees.sqlite"), tenantId);
  const registry = modelRegistry(directory.db, tenantId);
  const server = createServer((req, res) => {
    if (req.url === "/first/v1/responses" && req.method === "POST") {
      assert.equal(req.headers.authorization, "Bearer first-key");
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ id: "http-response", model: "shared" }));
    }
    assert.ok(req.url.endsWith("/v1/models"));
    res.end(JSON.stringify({ data: [{ id: "shared" }] }));
  });
  const sockets = new WebSocketServer({ noServer: true });
  const attempts = [];
  const frames = [];
  const clients = new Set();
  let gateway;
  t.after(async () => {
    for (const client of clients) client.terminate();
    await gateway?.close();
    for (const peer of sockets.clients) peer.terminate();
    sockets.close();
    await new Promise((done) => server.close(done));
    directory.close();
    await rm(home, { recursive: true, force: true });
  });
  server.on("upgrade", (req, socket, head) => {
    attempts.push({ path: req.url, headers: req.headers });
    if (req.url === "/reject/v1/responses")
      return socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\nprivate upstream detail");
    sockets.handleUpgrade(req, socket, head, (peer) => {
      peer.on("message", (wire) => {
        const frame = JSON.parse(wire.toString());
        frames.push(frame);
        peer.send(JSON.stringify({ type: "response.completed", response: {
          id: "resp_test", model: frame.model, usage: { input_tokens: 5, output_tokens: 2 },
        } }));
      });
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const first = origin + "/first";
  const second = origin + "/second";
  registry.putEndpoint({ endpoint: first, protocols: ["responses"], apiKey: "first-key", supportsWebSocket: true });
  registry.putEndpoint({
    endpoint: second + "/v1",
    protocols: ["responses"],
    supportsWebSocket: true,
    apiKey: "overridden-key",
    headers: { "X-Workspace": "second" },
  });
  registry.putEndpoint({ endpoint: origin + "/chat", protocols: ["chat-completions"], models: ["chat"] });
  registry.putEndpoint({ endpoint: origin + "/reject", protocols: ["responses"], models: ["reject"], supportsWebSocket: true });
  registry.putEndpoint({ endpoint: origin + "/http", protocols: ["responses"], models: ["http-only"] });
  registry.modelId(first, "shared");
  const alias = registry.modelId(second, "shared");
  assert.notEqual(alias, "shared");
  const key = join(home, "second.key");
  await writeFile(key, "second-key");
  const password = "test-only-custom-password";
  await directory.provision({ employeeId: "owner", roleId: "test", displayName: "Owner", password });
  const token = await directory.login("owner", password);
  gateway = await startGateway({
    home,
    tenantId,
    port: 0,
    krouterOrigin: origin,
    settingsAdmin: "owner",
    modelKeyFiles: { [second]: key },
    modelCapacity: { concurrent: 2, perEndpoint: 1 },
  });
  const session = { "x-valimart-session": token };
  function connect(query = "", headers = session) {
    const client = new WebSocket(gateway.origin.replace("http:", "ws:") + path + query, { headers });
    client.on("error", () => {});
    clients.add(client);
    client.once("close", () => clients.delete(client));
    return client;
  }
  async function denied(status, query, headers) {
    const client = connect(query, headers);
    const [, response] = await once(client, "unexpected-response");
    assert.equal(response.statusCode, status);
    assert.equal(response.headers["content-length"], "0");
    response.resume();
    client.terminate();
  }
  async function exchange(client, input) {
    const reply = once(client, "message");
    client.send(JSON.stringify({ type: "response.create", ...input }));
    return JSON.parse((await reply)[0].toString());
  }
  await denied(403, "", { cookie: `huilima_local=${token}` });
  await denied(403, "", { cookie: `huilima_local=${token}`, "x-valimart-session": "invalid" });
  await denied(403, "", { ...session, origin: "https://elsewhere.invalid" });
  await denied(401, "", { "x-valimart-session": "0".repeat(64) });
  await denied(400, "", { ...session, "content-length": "1" });
  await denied(404, "?model=shared&model=chat");
  await denied(400, "?model=chat");
  await denied(400, "?model=http-only");
  assert.equal(attempts.length, 0);

  const client = connect("", {
    ...session,
    "content-length": "0",
    authorization: "Bearer unrelated",
    cookie: "other=value",
  });
  const [upgrade] = await once(client, "upgrade");
  assert.equal(upgrade.statusCode, 101);
  assert.equal((await exchange(client, { model: "chat" })).type, "error");
  assert.equal((await exchange(client, { model: "http-only" })).type, "error");
  assert.equal(attempts.length, 0);
  assert.equal((await exchange(client, { model: alias })).response.model, alias);
  assert.equal(attempts[0].path, "/second/v1/responses");
  const headers = attempts[0].headers;
  assert.equal(headers.authorization, "Bearer second-key");
  assert.equal(headers["x-workspace"], "second");
  assert.equal(headers["openai-beta"], "responses_websockets=2026-02-06");
  assert.equal(headers["x-valimart-session"], undefined);
  assert.equal(headers.cookie, undefined);
  assert.equal(frames[0].model, "shared");
  assert.equal((await exchange(client, { model: "shared" })).type, "error");
  assert.equal((await exchange(client, { previous_response_id: "resp_test" })).response.model, alias);
  assert.equal(frames.length, 2);
  const direct = await waitForUsage(home, tenantId, (s) => s.totals.successCount === 2);
  assert.equal(direct.byModel[0].model, alias);
  assert.equal(direct.totals.inputTokens, 10);
  assert.equal(direct.totals.outputTokens, 4);
  await denied(429, `?model=${alias}`);
  const busy = await fetch(gateway.origin + path, {
    method: "POST",
    headers: { ...session, "content-type": "application/json" },
    body: JSON.stringify({ model: alias }),
  });
  assert.equal(busy.status, 429);
  await busy.body.cancel();
  for (const [model, status] of [[alias, 1013], ["reject", 1011]]) {
    const deferred = connect();
    await once(deferred, "open");
    const closing = once(deferred, "close");
    deferred.send(JSON.stringify({ type: "response.create", model }));
    assert.equal((await closing)[0], status);
  }
  await denied(502, "?model=reject");
  const pinned = connect("", { ...session, "x-valimart-model": "shared" });
  await once(pinned, "open");
  assert.equal(attempts.at(-1).path, "/first/v1/responses");
  assert.equal(attempts.at(-1).headers.authorization, "Bearer first-key");
  assert.equal((await exchange(pinned, { model: alias })).type, "error");
  assert.equal((await exchange(pinned, {})).response.model, "shared");
  const closed = once(client, "close");
  registry.putEndpoint({ ...registry.getEndpoint(second), supportsWebSocket: false });
  client.send(JSON.stringify({ type: "response.create", model: alias }));
  await closed;
  assert.equal(frames.length, 3);
  registry.setEndpointEnabled(origin + "/reject", false);
  const release = once(pinned, "close");
  pinned.close();
  await release;
  const only = connect();
  await once(only, "open");
  assert.equal(attempts.at(-1).path, "/first/v1/responses");
  assert.equal((await exchange(only, { model: alias })).type, "error");
  assert.equal((await exchange(only, { model: "shared" })).response.model, "shared");
  const retired = once(only, "close");
  registry.putEndpoint({ ...registry.getEndpoint(first), supportsWebSocket: false });
  only.send(JSON.stringify({ type: "response.create", model: "shared" }));
  await retired;
  const previous = attempts.length;
  await denied(503, "");
  assert.equal(attempts.length, previous);
  const http = await fetch(gateway.origin + path, {
    method: "POST",
    headers: { ...session, "content-type": "application/json" },
    body: JSON.stringify({ model: "shared", input: "hello" }),
  });
  assert.equal(http.status, 200);
  assert.equal((await http.json()).id, "http-response");
});

test(
  "Responses and Realtime sockets isolate employee connections and share capacity",
  { timeout: 12000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "huilima-responses-ws-"));
    const httpRequests = [];
    const upstreamSecret = "ek_fixture-test-only-token";
    const cpa = createServer(async (req, res) => {
      const chunks = [];
      for await (const part of req) chunks.push(part);
      httpRequests.push({
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString(),
      });
      if (req.url === "/v1/realtime/client_secrets") {
        const auth = { value: upstreamSecret, expires_at: Math.floor(Date.now() / 1000) + 3600 };
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ ...auth, session: { type: "realtime" } }));
      }
      if (req.url === "/v1/realtime/calls/fixture_call/hangup") {
        res.writeHead(204);
        return res.end();
      }
      if (/^\/v1\/realtime\/calls\/fixture_call\/(accept|reject|refer)$/.test(req.url)) {
        res.writeHead(501, { "Content-Type": "application/json" });
        return res.end('{"error":{"code":"realtime_capability_not_supported"}}');
      }
      assert.equal(req.url, "/v1/realtime/calls");
      res.writeHead(201, {
        "Content-Type": "application/sdp",
        Location: "https://upstream.invalid/v1/realtime/calls/fixture_call",
        "Set-Cookie": "upstream-secret=hidden",
      });
      return res.end("v=0\r\ns=fixture-answer\r\n");
    });
    const endpoint = new WebSocketServer({ noServer: true });
    const seen = [];
    const frames = [];
    let pending;
    let gateway;
    const clients = new Set();
    t.after(async () => {
      for (const client of clients) client.terminate();
      pending?.socket.destroy();
      for (const peer of endpoint.clients) peer.terminate();
      endpoint.close();
      await gateway?.close();
      await new Promise((done) => cpa.close(done));
      await rm(root, { recursive: true, force: true });
    });
    cpa.on("upgrade", (req, socket, head) => {
      seen.push(req.headers);
      const isRealtime = req.url.startsWith("/v1/realtime");
      const sideband = req.url === "/v1/realtime/calls/fixture_call";
      if (!sideband)
        assert.equal(req.url, isRealtime ? "/v1/realtime?model=gpt-realtime" : "/v1/responses");
      const sequence = seen.length;
      const complete = () =>
        endpoint.handleUpgrade(req, socket, head, (client) => {
          client.on("message", (wire) => {
            const frame = JSON.parse(wire.toString());
            frames.push(frame);
            if (isRealtime) {
              client.send(
                JSON.stringify({ type: "response.output_audio.delta", delta: frame.audio }),
              );
              return;
            }
            client.send(
              JSON.stringify({
                type: "response.completed",
                response: { id: `response_${sequence}` },
              }),
            );
          });
        });
      if (sequence === 3) pending = { complete, socket };
      else complete();
    });
    await new Promise((done) => cpa.listen(0, "127.0.0.1", done));
    const cpaOrigin = `http://127.0.0.1:${cpa.address().port}`;
    const key = join(root, "cpa.key");
    await writeFile(key, "fixture-service-key");
    const tenantId = "test-ws";
    const password = "test-only-responses-password";
    const directory = employeeDirectory(join(root, "employees.sqlite"), tenantId);
    for (const employeeId of ["owner", "peer"]) {
      await directory.provision({
        employeeId,
        roleId: "engineering",
        displayName: employeeId,
        password,
      });
    }
    directory.close();
    gateway = await startGateway({
      home: root,
      tenantId,
      krouterOrigin: cpaOrigin,
      cpaOrigin,
      cpaKeyFile: key,
      settingsAdmin: "owner",
      port: 0,
      modelCapacity: { concurrent: 2, perEmployee: 1 },
    });
    async function login(account) {
      const result = await fetch(gateway.origin + "/desk/login", {
        method: "POST",
        redirect: "manual",
        headers: { origin: gateway.origin },
        body: new URLSearchParams({ account, password }),
      });
      assert.equal(result.status, 303);
      await result.body.cancel();
      return result.headers.get("set-cookie").split(";")[0];
    }
    async function logout(cookie) {
      const result = await fetch(gateway.origin + "/desk/logout", {
        method: "POST",
        redirect: "manual",
        headers: { cookie, origin: gateway.origin },
      });
      assert.equal(result.status, 303);
      await result.body.cancel();
    }
    function connect(cookie, origin = gateway.origin, route = path, protocols = []) {
      const client = new WebSocket(gateway.origin.replace("http:", "ws:") + route, protocols, {
        headers: {
          ...(cookie && { cookie }),
          authorization: "Bearer untrusted",
          "x-client-request-id": "shared",
          "session-id": "untrusted-session",
        },
        origin,
      });
      client.on("error", () => {});
      clients.add(client);
      client.once("close", () => clients.delete(client));
      return client;
    }
    const ownerCookie = await login("owner");
    const peerCookie = await login("peer");
    for (const [client, status] of [
      [connect(), 401],
      [connect(ownerCookie, "https://elsewhere.invalid"), 403],
      [connect(ownerCookie, gateway.origin, "/desk/model-api/v1/tunnel"), 404],
      [connect(ownerCookie, gateway.origin, `${realtime}?call_id=foreign`), 404],
      [connect(ownerCookie, gateway.origin, `${realtime}?model=a&model=b`), 404],
      [connect(ownerCookie, gateway.origin, `${realtime}?model=a&call_id=foreign`), 404],
      [connect(undefined, gateway.origin, realtime), 401],
    ]) {
      const [, response] = await once(client, "unexpected-response");
      assert.equal(response.statusCode, status);
      response.resume();
      client.terminate();
    }
    assert.equal(seen.length, 0);
    const owner = connect(ownerCookie);
    await once(owner, "open");
    const sameAccount = connect(ownerCookie, gateway.origin, `${realtime}?model=gpt-realtime`);
    const [, full] = await once(sameAccount, "unexpected-response");
    assert.equal(full.statusCode, 429);
    full.resume();
    sameAccount.terminate();
    const peer = connect(peerCookie, gateway.origin, "/desk/model-api/backend-api/codex/responses");
    await once(peer, "open");
    assert.equal(seen.length, 2);
    assert.notEqual(seen[0]["x-client-request-id"], seen[1]["x-client-request-id"]);
    for (const headers of seen) {
      assert.equal(headers.authorization, "Bearer fixture-service-key");
      assert.equal(headers.cookie, undefined);
      assert.equal(headers["session-id"], undefined);
    }
    const exchange = async (client, fields) => {
      const message = once(client, "message");
      client.send(JSON.stringify({ type: "response.create", model: "fixture", ...fields }));
      return JSON.parse((await message)[0].toString());
    };
    assert.equal((await exchange(owner, {})).response.id, "response_1");
    assert.equal(
      (await exchange(owner, { previous_response_id: "response_1" })).response.id,
      "response_1",
    );
    assert.equal((await exchange(peer, { previous_response_id: "response_1" })).type, "error");
    assert.equal(
      (await exchange(peer, { input: [{ type: "item_reference", id: "foreign" }] })).type,
      "error",
    );
    assert.equal(frames.length, 2);
    const revoked = once(owner, "close");
    await logout(ownerCookie);
    await revoked;
    const retryCookie = await login("owner");
    const retry = connect(retryCookie);
    const [upstreamAttempt] = await once(cpa, "upgrade");
    assert.equal(upstreamAttempt.url, "/v1/responses");
    await logout(retryCookie);
    const deniedUpgrade = once(retry, "unexpected-response");
    pending.complete();
    const [, denied] = await deniedUpgrade;
    assert.equal(denied.statusCode, 401);
    denied.resume();
    retry.terminate();
    const audioCookie = await login("owner");
    const audioClient = connect(audioCookie, gateway.origin, `${realtime}?model=gpt-realtime`);
    await once(audioClient, "open");
    assert.equal(seen.at(-1).authorization, "Bearer fixture-service-key");
    assert.equal(seen.at(-1).cookie, undefined);
    assert.notEqual(seen.at(-1)["x-client-request-id"], seen[1]["x-client-request-id"]);
    const audio = "AAEC";
    const audioReply = once(audioClient, "message");
    audioClient.send(JSON.stringify({ type: "input_audio_buffer.append", audio }));
    assert.deepEqual(JSON.parse((await audioReply)[0].toString()), {
      type: "response.output_audio.delta",
      delta: audio,
    });
    const invalid = once(audioClient, "message");
    audioClient.send(Buffer.from([0, 1, 2]));
    assert.equal(JSON.parse((await invalid)[0].toString()).error.code, "invalid_request");
    assert.equal(frames.length, 3);
    const audioClose = once(audioClient, "close");
    audioClient.close();
    await audioClose;
    const post = (cookie, path, sdp) =>
      fetch(gateway.origin + path, {
        method: "POST",
        headers: {
          origin: gateway.origin,
          cookie,
          ...(sdp && { "content-type": "application/sdp" }),
        },
        body: sdp,
      });
    const sidebandPath = `${realtime}/calls/fixture_call`;
    const hangupPath = `${sidebandPath}/hangup`;
    assert.equal((await post(peerCookie, hangupPath)).status, 404);
    assert.equal(httpRequests.length, 0);
    const offer = "v=0\r\ns=fixture-offer\r\n";
    const creation = await post(audioCookie, `${realtime}/calls`, offer);
    assert.equal(creation.status, 201);
    assert.equal(creation.headers.get("location"), sidebandPath);
    assert.equal(creation.headers.get("set-cookie"), null);
    assert.equal(await creation.text(), "v=0\r\ns=fixture-answer\r\n");
    assert.equal(httpRequests[0].body, offer);
    assert.equal(httpRequests[0].headers.authorization, "Bearer fixture-service-key");
    assert.equal(httpRequests[0].headers.cookie, undefined);
    assert.equal((await post(peerCookie, hangupPath)).status, 404);
    for (const operation of ["accept", "reject", "refer"]) {
      const path = `${sidebandPath}/${operation}`;
      const denied = await post(peerCookie, path);
      assert.equal(denied.status, 404);
      const capability = await post(audioCookie, path);
      assert.equal(capability.status, 501);
      assert.equal((await capability.json()).error.code, "realtime_capability_not_supported");
      assert.equal(httpRequests.at(-1).url, `/v1/realtime/calls/fixture_call/${operation}`);
      assert.equal(httpRequests.at(-1).headers.authorization, "Bearer fixture-service-key");
      assert.equal(httpRequests.at(-1).headers.cookie, undefined);
    }
    async function handshakeDenied(cookie, route, status = 404) {
      const client = connect(cookie, gateway.origin, route);
      const [, response] = await once(client, "unexpected-response");
      assert.equal(response.statusCode, status);
      response.resume();
      client.terminate();
    }
    await handshakeDenied(peerCookie, sidebandPath);
    await handshakeDenied(peerCookie, `${realtime}?call_id=fixture_call`);
    assert.equal(seen.length, 4);
    const sideband = connect(audioCookie, gateway.origin, sidebandPath);
    await once(sideband, "open");
    const sidebandClose = once(sideband, "close");
    assert.equal((await post(audioCookie, hangupPath)).status, 204);
    await sidebandClose;
    await handshakeDenied(audioCookie, sidebandPath);
    assert.equal((await post(audioCookie, hangupPath)).status, 404);
    assert.equal(httpRequests.length, 5);
    const issue = await fetch(`${gateway.origin}${realtime}/client_secrets`, {
      method: "POST",
      headers: { cookie: audioCookie, origin: gateway.origin, "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(issue.status, 200);
    const credential = await issue.json();
    assert.match(credential.value, /^desk_rt_/);
    assert.ok(credential.expires_at <= Math.floor(Date.now() / 1000) + 600);
    assert.doesNotMatch(JSON.stringify(credential), /ek_fixture/);
    const protocols = ["realtime", `openai-insecure-api-key.${credential.value}`];
    const target = `${realtime}?model=gpt-realtime`;
    const foreign = connect(await login("owner"), gateway.origin, target, protocols);
    const [, deniedSecret] = await once(foreign, "unexpected-response");
    assert.equal(deniedSecret.statusCode, 401);
    deniedSecret.resume();
    foreign.terminate();
    const session = connect(audioCookie, gateway.origin, target, protocols);
    await once(session, "open");
    assert.equal(session.protocol, "realtime");
    assert.equal(seen.at(-1).authorization, `Bearer ${upstreamSecret}`);
    assert.equal(seen.at(-1)["sec-websocket-protocol"], undefined);
    const configure = async (protocol, supportsWebSocket = false) => {
      const response = await fetch(gateway.origin + "/desk/settings", {
        method: "POST",
        redirect: "manual",
        headers: { cookie: audioCookie, origin: gateway.origin },
        body: new URLSearchParams({
          mode: "model",
          action: "save-endpoint",
          endpoint: cpaOrigin,
          [`protocol-${protocol}`]: "on",
          ...(supportsWebSocket && { supportsWebSocket: "on" }),
        }),
      });
      assert.equal(response.status, 303);
      await response.body.cancel();
    };
    const retired = Promise.all([once(peer, "close"), once(session, "close")]);
    await configure("messages");
    await retired;
    const beforeDenied = seen.length;
    await handshakeDenied(peerCookie, path, 503);
    await handshakeDenied(audioCookie, target, 503);
    assert.equal(seen.length, beforeDenied);
    await configure("responses");
    await handshakeDenied(peerCookie, path, 503);
    await handshakeDenied(audioCookie, target, 503);
    await configure("responses", true);
    const reopened = [connect(peerCookie), connect(audioCookie)];
    await Promise.all(reopened.map((client) => once(client, "open")));
    const shutdown = Promise.all(reopened.map((client) => once(client, "close")));
    const upstreamShutdown = Promise.all(
      [...endpoint.clients].map((client) => once(client, "close")),
    );
    await gateway.close();
    await Promise.all([shutdown, upstreamShutdown]);
    assert.equal(endpoint.clients.size, 0);
  },
);
