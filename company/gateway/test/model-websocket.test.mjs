import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import WebSocket, { WebSocketServer } from "ws";
import { employeeDirectory } from "../employees.mjs";
import { startGateway } from "../server.mjs";

const path = "/desk/model-api/v1/responses";
const realtime = "/desk/model-api/v1/realtime";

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
    const configure = async (protocol) => {
      const response = await fetch(gateway.origin + "/desk/settings", {
        method: "POST",
        redirect: "manual",
        headers: { cookie: audioCookie, origin: gateway.origin },
        body: new URLSearchParams({
          mode: "model",
          action: "save-endpoint",
          endpoint: cpaOrigin,
          [`protocol-${protocol}`]: "on",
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
