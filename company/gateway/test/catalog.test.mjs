import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { modelRegistryCatalog } from "../catalog.mjs";
import { defaultModelStore } from "../default-model.mjs";
import { endpointRoot, modelRegistry } from "../models.mjs";

test("model endpoints accept a versioned API base and retain its deployment prefix", () => {
  assert.equal(
    endpointRoot("https://models.example.invalid/team/v1/"),
    "https://models.example.invalid/team",
  );
  assert.equal(endpointRoot("https://models.example.invalid/v1"), "https://models.example.invalid");
  assert.throws(() => endpointRoot("wss://models.example.invalid/team/v1/responses"));
  assert.throws(() => endpointRoot("ws://models.example.invalid:8080/v1"));
  assert.equal(
    endpointRoot("http://models.example.invalid:8081/team/v1/images/generations/"),
    "http://models.example.invalid:8081/team",
  );
  assert.throws(() => endpointRoot("https://models.example.invalid/v1?key=invalid"));
});

async function fixture(t, respond) {
  const server = createServer(respond);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}`;
}

test("WebSocket uses the HTTPS base and a migrated CPA can be explicitly switched off", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const endpoint = "https://models.invalid:8443/team";
  db.exec(`CREATE TABLE model_endpoints (tenant TEXT, endpoint TEXT, protocols TEXT, enabled INTEGER, PRIMARY KEY (tenant,endpoint));
    INSERT INTO model_endpoints VALUES ('test', '${endpoint}', '["responses"]', 1);`);
  const registry = modelRegistry(db, "test");
  registry.importCpaEndpoint(endpoint);
  assert.equal(registry.getEndpoint(endpoint).supportsWebSocket, true);
  const catalog = modelRegistryCatalog({ registry, defaultModelStore: defaultModelStore(db, "test") });
  const dial = await catalog.modelSocketConfig({ kind: "responses" }, undefined, endpoint);
  assert.equal(dial.url.href, "wss://models.invalid:8443/team/v1/responses");
  registry.putEndpoint({ ...registry.getEndpoint(endpoint), supportsWebSocket: false });
  const reopened = modelRegistry(db, "test");
  reopened.importCpaEndpoint(endpoint);
  assert.ok(!reopened.getEndpoint(endpoint).supportsWebSocket);
  await assert.rejects(catalog.modelSocketConfig({ kind: "responses" }, undefined, endpoint));
});

test("catalog requests share one refresh and failed probes do not publish stale models", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const registry = modelRegistry(db, "tenant");
  const defaults = defaultModelStore(db, "tenant");
  let requests = 0;
  let status = 200;
  let clock = 0;
  const endpoint = await fixture(t, (req, res) => {
    requests++;
    assert.equal(req.url, "/v1/models");
    res.writeHead(status, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        data: [{ id: "b", privateProviderConfig: "hidden" }, { id: "a" }, { id: "b" }],
      }),
    );
  });
  registry.putEndpoint({ endpoint, protocols: ["chat-completions", "messages"] });
  const catalog = modelRegistryCatalog({
    registry,
    defaultModelStore: defaults,
    ttl: 100,
    clock: () => clock,
  });
  const results = await Promise.all(Array.from({ length: 32 }, () => catalog.entries()));
  assert.equal(requests, 1);
  assert.deepEqual(
    results[0].models.map((m) => m.id),
    ["a", "b"],
  );
  assert.doesNotMatch(JSON.stringify(results[0]), /hidden|127\.0\.0\.1/);
  defaults.set("a");
  assert.equal((await catalog.entries()).default, "a");
  clock = 101;
  status = 503;
  assert.deepEqual(await catalog.entries(), { models: [], default: null, unavailable: 1 });
  await catalog.entries();
  assert.equal(requests, 2);
  clock = 1102;
  status = 200;
  assert.equal((await catalog.entries()).default, "a");
  assert.equal(requests, 3);
});

test("an invalidated inflight catalog cannot restore a disabled endpoint", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const registry = modelRegistry(db, "tenant");
  let arrived;
  const pending = new Promise((resolve) => {
    arrived = resolve;
  });
  const endpoint = await fixture(t, (_req, res) => arrived(res));
  registry.putEndpoint({ endpoint, protocols: ["chat-completions"] });
  const catalog = modelRegistryCatalog({
    registry,
    defaultModelStore: defaultModelStore(db, "tenant"),
  });
  const reading = catalog.entries();
  const response = await pending;
  registry.setEndpointEnabled(endpoint, false);
  catalog.invalidate();
  response.end('{"data":[{"id":"stale"}]}');
  assert.deepEqual(await reading, { models: [], default: null, unavailable: 0 });
});

test("tenant migration and stable model IDs retain routing ownership after disabling an endpoint", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const endpoint = "https://model.example";
  const other = "https://other.example";
  db.exec(`CREATE TABLE model_endpoints(tenant TEXT NOT NULL, endpoint TEXT PRIMARY KEY, label TEXT,
    protocols TEXT NOT NULL, key_file TEXT, enabled INTEGER NOT NULL);
    INSERT INTO model_endpoints VALUES ('first', '${endpoint}', '', '["messages"]', 'legacy-secret-path', 0);`);
  const first = modelRegistry(db, "first");
  const second = modelRegistry(db, "second");
  assert.deepEqual(first.listEndpoints(), [{ endpoint, protocols: ["messages"], enabled: false, apiKey: "", headers: {}, models: null }]);
  second.putEndpoint({ endpoint, protocols: ["images"] });
  assert.deepEqual(second.listEndpoints(), [{ endpoint, protocols: ["images"], enabled: true, apiKey: "", headers: {}, models: null }]);
  first.importCpaEndpoint(endpoint);
  assert.equal(first.getEndpoint(endpoint).enabled, false);
  first.removeEndpoint(endpoint);
  first.importCpaEndpoint(endpoint);
  assert.equal(first.getEndpoint(endpoint), undefined);
  assert.equal(second.getEndpoint(endpoint).enabled, true);
  assert.equal(first.modelId(endpoint, "shared"), "shared");
  const alias = first.modelId(other, "shared");
  assert.match(alias, /^vm-[a-f\d]{64}$/);
  assert.equal(modelRegistry(db, "first").modelId(other, "shared"), alias);
  assert.equal(second.modelId(other, "shared"), "shared");
});

test("chat visibility applies only to the configured CPA and preserves registry model identities", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const root = await mkdtemp(join(tmpdir(), "huilima-catalog-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const key = join(root, "key");
  await writeFile(key, "company-test");
  const registry = modelRegistry(db, "tenant");
  const defaults = defaultModelStore(db, "tenant");
  let visibilityReads = 0;
  let failure = false;
  let clock = 0;
  const cpa = await fixture(t, (req, res) => {
    assert.equal(req.headers.authorization, "Bearer company-test");
    assert.equal(req.headers["anthropic-version"], undefined);
    if (req.url === "/v1/models?client_version=0.133.0") {
      visibilityReads++;
      res.writeHead(failure ? 503 : 200);
      return res.end(
        JSON.stringify({
          models: [
            { slug: "shared", visibility: "list" },
            { slug: "image", visibility: "hide" },
          ],
        }),
      );
    }
    assert.equal(req.url, "/v1/models");
    res.end(
      JSON.stringify({
        data: [{ id: "shared", display_name: "CPA", context_window: 32000 }, { id: "image" }],
      }),
    );
  });
  const messages = await fixture(t, (req, res) => {
    assert.equal(req.url, "/v1/models");
    assert.equal(req.headers["anthropic-version"], "2023-06-01");
    assert.equal(req.headers["x-api-key"], "company-test");
    res.end(
      JSON.stringify({
        data: [{ id: "shared", display_name: "Messages", max_output_tokens: 2000 }],
      }),
    );
  });
  const catalog = modelRegistryCatalog({
    registry,
    defaultModelStore: defaults,
    keyFiles: new Map([[messages, key]]),
    cpaOrigin: cpa,
    cpaKeyFile: key,
    ttl: 100,
    clock: () => clock,
  });
  assert.equal(await catalog.ready(), undefined);
  registry.importCpaEndpoint(cpa);
  registry.putEndpoint({ endpoint: messages, protocols: ["messages"] });
  catalog.invalidate();
  const bare = registry.modelId(messages, "shared");
  const alias = registry.modelId(cpa, "shared");
  defaults.set(alias);
  const full = await catalog.entries();
  assert.equal(full.models.length, 3);
  assert.equal(await catalog.ready(), true);
  const chats = await Promise.all(Array.from({ length: 32 }, () => catalog.entries("chat")));
  assert.equal(visibilityReads, 1);
  assert.equal(chats[0].default, alias);
  assert.deepEqual(
    chats[0].models,
    full.models.filter((m) => m.id !== "image"),
  );
  assert.equal(chats[0].models.find((m) => m.id === alias).contextWindow, 32000);
  assert.equal(chats[0].models.find((m) => m.id === bare).maxOutputTokens, 2000);
  clock = 101;
  failure = true;
  const degraded = await catalog.entries("chat");
  assert.equal(degraded.unavailable, 1);
  assert.equal(degraded.default, null);
  assert.deepEqual(
    degraded.models.map((m) => m.id),
    [bare],
  );
  assert.equal((await catalog.entries()).models.length, 3);
  failure = false;
  clock += 1001;
  assert.equal((await catalog.entries("chat")).models.length, 2);
  registry.setEndpointEnabled(cpa, false);
  catalog.invalidate();
  assert.deepEqual(
    (await catalog.entries("chat")).models.map((m) => m.id),
    [bare],
  );
  assert.equal(visibilityReads, 3);
});

test("resolveRoute uses stale-while-revalidate across TTL expiry and picks up rotated key files", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const root = await mkdtemp(join(tmpdir(), "huilima-catalog-swr-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const key = join(root, "key");
  await writeFile(key, "key-v1\n");
  const registry = modelRegistry(db, "tenant");
  const defaults = defaultModelStore(db, "tenant");
  let clock = 0;
  let listCalls = 0;
  let releaseSecondList;
  const secondListStarted = new Promise((resolve) => {
    releaseSecondList = resolve;
  });
  let finishSecondList;
  const holdSecondList = new Promise((resolve) => {
    finishSecondList = resolve;
  });
  const seenAuth = [];
  const endpoint = await fixture(t, async (req, res) => {
    seenAuth.push(req.headers.authorization);
    if (req.url === "/v1/models") {
      listCalls++;
      if (listCalls === 2) {
        releaseSecondList();
        await holdSecondList;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "m1" }] }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
  registry.putEndpoint({ endpoint, protocols: ["chat-completions"] });
  const catalog = modelRegistryCatalog({
    registry,
    defaultModelStore: defaults,
    keyFiles: new Map([[endpoint, key]]),
    ttl: 100,
    clock: () => clock,
  });

  const first = await catalog.resolveRoute("m1", "chat-completions");
  assert.equal(first?.rawId, "m1");
  assert.equal(listCalls, 1);

  clock = 101;
  // TTL 过期后路由解析立即返回旧目录并在后台刷新，不阻塞推理请求。
  const stale = await catalog.resolveRoute("m1", "chat-completions");
  assert.equal(stale?.rawId, "m1");
  await secondListStarted;
  assert.equal(listCalls, 2);

  await writeFile(key, "key-v2-rotated\n");
  const resp = await catalog.forward(stale, "/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "m1" }),
  });
  assert.equal(resp.status, 200);
  await resp.text();
  assert.equal(seenAuth.at(-1), "Bearer key-v2-rotated");

  finishSecondList();
  await catalog.entries();
});
