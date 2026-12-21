import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { defaultModelStore } from "../default-model.mjs";
import { modelRegistry } from "../models.mjs";
import { modelRegistryCatalog } from "../catalog.mjs";
import * as options from "../model-options.mjs";

function database(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  return db;
}

async function upstream(t, data) {
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ data }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}`;
}

async function fixture(t, data, defaults) {
  const db = database(t);
  const registry = modelRegistry(db, "a");
  const endpoint = await upstream(t, data);
  registry.putEndpoint({ endpoint, protocols: ["responses"] });
  const store = defaultModelStore(db, "a");
  if (defaults) store.setLimits(defaults);
  const catalog = modelRegistryCatalog({ registry, defaultModelStore: store });
  return { registry, endpoint, store, catalog };
}

const capacities = (models) =>
  models.map(({ id, contextWindow, maxOutputTokens }) => ({ id, contextWindow, maxOutputTokens }));

test("capacity defaults normalize zero/undefined and reject invalid fields, numbers and conflicts", () => {
  const normalize = options.normalizeModelCapacityDefaults;
  assert.equal(typeof normalize, "function");
  assert.deepEqual(normalize({}), {});
  assert.deepEqual(normalize({ contextWindow: 0, maxOutputTokens: undefined }), {});
  assert.deepEqual(normalize({ contextWindow: undefined, maxOutputTokens: 128 }), {
    maxOutputTokens: 128,
  });
  assert.deepEqual(normalize({ contextWindow: 128, maxOutputTokens: 128 }), {
    contextWindow: 128,
    maxOutputTokens: 128,
  });
  for (const value of [null, [], "128", { other: 1 }, { contextWindow: 10, maxOutputTokens: 11 }])
    assert.throws(() => normalize(value));
  for (const value of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "0", null]) {
    assert.throws(() => normalize({ contextWindow: value }));
    assert.throws(() => normalize({ maxOutputTokens: value }));
  }
});

test("capacity store is tenant scoped, replaces limits and never changes the default model ID", (t) => {
  const db = database(t);
  const a = defaultModelStore(db, "a");
  const b = defaultModelStore(db, "b");
  assert.deepEqual(a.getLimits(), {});
  a.set("model-a");
  b.set("model-b");
  a.setLimits({ contextWindow: 64000, maxOutputTokens: 8000 });
  assert.deepEqual(b.getLimits(), {});
  a.set(null);
  assert.deepEqual(a.getLimits(), { contextWindow: 64000, maxOutputTokens: 8000 });
  a.set("model-a");
  a.setLimits({ contextWindow: 0, maxOutputTokens: 16000 });
  assert.deepEqual(a.getLimits(), { maxOutputTokens: 16000 });
  assert.equal(a.get(), "model-a");
  a.setLimits({ contextWindow: 32000, maxOutputTokens: undefined });
  assert.deepEqual(a.getLimits(), { contextWindow: 32000 });
  assert.throws(() => a.setLimits({ contextWindow: 4, maxOutputTokens: 5 }));
  assert.deepEqual(a.getLimits(), { contextWindow: 32000 });
  a.setLimits({});
  assert.deepEqual(a.getLimits(), {});
  assert.equal(a.get(), "model-a");
  assert.equal(b.get(), "model-b");
  const copy = b.getLimits();
  copy.contextWindow = 1;
  assert.deepEqual(b.getLimits(), {});
});

test("legacy model-default DB migrates idempotently and capacities survive close/reopen", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "company-model-default-limits-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "defaults.sqlite");
  let db = new DatabaseSync(path);
  try {
    db.exec("CREATE TABLE model_defaults (tenant TEXT PRIMARY KEY, model TEXT NOT NULL)");
    db.prepare("INSERT INTO model_defaults VALUES (?, ?)").run("a", "legacy");
    let store = defaultModelStore(db, "a");
    assert.equal(store.get(), "legacy");
    assert.deepEqual(store.getLimits(), {});
    store.setLimits({ contextWindow: 128000, maxOutputTokens: 16000 });
    store = defaultModelStore(db, "a");
    assert.equal(store.get(), "legacy");
    db.close();
    db = new DatabaseSync(path);
    store = defaultModelStore(db, "a");
    assert.equal(store.get(), "legacy");
    assert.deepEqual(store.getLimits(), { contextWindow: 128000, maxOutputTokens: 16000 });
    store.set("replacement");
    assert.deepEqual(store.getLimits(), { contextWindow: 128000, maxOutputTokens: 16000 });
  } finally {
    db.close();
  }
});

test("global defaults span models and endpoints; per-model limits win and admin routing stays private", async (t) => {
  const { registry, endpoint, store, catalog } = await fixture(
    t,
    [
      { id: "base", context_window: 32000, max_output_tokens: 2000 },
      { id: "override", context_window: 48000, max_output_tokens: 3000 },
    ],
    { contextWindow: 96000, maxOutputTokens: 12000 },
  );
  registry.putEndpoint({
    ...registry.getEndpoint(endpoint),
    modelOptions: { override: { contextWindow: 128000, maxOutputTokens: 16000 } },
  });
  const other = await upstream(t, [{ id: "other", context_window: 64000 }]);
  registry.putEndpoint({ endpoint: other, protocols: ["responses"] });
  store.set("base");
  const listed = await catalog.entries();
  assert.equal(listed.default, "base");
  assert.deepEqual(capacities(listed.models), [
    { id: "base", contextWindow: 96000, maxOutputTokens: 12000 },
    { id: "other", contextWindow: 96000, maxOutputTokens: 12000 },
    { id: "override", contextWindow: 128000, maxOutputTokens: 16000 },
  ]);
  assert.ok(listed.models.every((model) => !("endpoint" in model) && !("rawId" in model)));
  assert.ok(
    (await catalog.entries("admin")).models.every((model) => model.endpoint && model.rawId),
  );
  store.setLimits({ contextWindow: 0, maxOutputTokens: undefined });
  catalog.invalidate();
  assert.deepEqual(capacities((await catalog.entries()).models), [
    { id: "base", contextWindow: 32000, maxOutputTokens: 2000 },
    { id: "other", contextWindow: 64000, maxOutputTokens: undefined },
    { id: "override", contextWindow: 128000, maxOutputTokens: 16000 },
  ]);
  assert.equal(store.get(), "base");
});

test("each capacity inherits independently and output is bounded by the known effective window", async (t) => {
  const { registry, endpoint, store, catalog } = await fixture(t, [
    { id: "small", context_window: 2000, max_output_tokens: 8000 },
    { id: "large", context_window: 64000, max_output_tokens: 16000 },
  ]);
  store.setLimits({ maxOutputTokens: 4000 });
  registry.putEndpoint({
    ...registry.getEndpoint(endpoint),
    modelOptions: { large: { contextWindow: 1000 } },
  });
  assert.deepEqual(capacities((await catalog.entries()).models), [
    { id: "large", contextWindow: 1000, maxOutputTokens: 1000 },
    { id: "small", contextWindow: 2000, maxOutputTokens: 2000 },
  ]);
  store.setLimits({ contextWindow: 5000 });
  catalog.invalidate();
  assert.deepEqual(capacities((await catalog.entries()).models), [
    { id: "large", contextWindow: 1000, maxOutputTokens: 1000 },
    { id: "small", contextWindow: 5000, maxOutputTokens: 5000 },
  ]);
});

test("per-model zero clears only that capacity override, rejects negatives and preserves reasoning", async (t) => {
  assert.deepEqual(
    options.normalizeModelOptions({ a: { contextWindow: 0, maxOutputTokens: 64 } }),
    { a: { maxOutputTokens: 64 } },
  );
  assert.deepEqual(options.parseModelOptions('{"a":{"contextWindow":128,"maxOutputTokens":0}}'), {
    a: { contextWindow: 128 },
  });
  assert.throws(() => options.normalizeModelOptions({ a: { contextWindow: -1 } }));
  assert.throws(() => options.normalizeModelOptions({ a: { maxOutputTokens: -1 } }));
  const { registry, endpoint, catalog } = await fixture(t, [
    { id: "a", context_window: 32000, max_output_tokens: 4000 },
  ]);
  registry.putEndpoint({
    ...registry.getEndpoint(endpoint),
    modelOptions: {
      a: {
        contextWindow: 0,
        maxOutputTokens: 0,
        reasoningLevels: ["low"],
        defaultReasoningLevel: "low",
      },
    },
  });
  assert.deepEqual(registry.getEndpoint(endpoint).modelOptions.a, {
    reasoningLevels: ["default", "low"],
    defaultReasoningLevel: "low",
  });
  const model = (await catalog.entries()).models[0];
  assert.equal(model.contextWindow, 32000);
  assert.equal(model.maxOutputTokens, 4000);
  assert.equal(model.defaultReasoningLevel, "low");
});

test("explicit empty selection never publishes upstream; null retains automatic discovery", async (t) => {
  const { registry, endpoint, catalog } = await fixture(t, [{ id: "a" }, { id: "b" }]);
  registry.putEndpoint({ ...registry.getEndpoint(endpoint), models: [] });
  assert.equal((await catalog.entries()).models.length, 0);
  assert.equal((await catalog.entries("chat")).models.length, 0);
  assert.equal(await catalog.ready(), true);
  registry.putEndpoint({ ...registry.getEndpoint(endpoint), models: null });
  catalog.invalidate();
  assert.deepEqual(
    (await catalog.entries()).models.map((model) => model.id),
    ["a", "b"],
  );
});

test("missing getLimits test doubles retain metadata fallback and absent metadata remains unspecified", async (t) => {
  const { registry } = await fixture(t, [
    { id: "known", context_window: 64000, max_output_tokens: 4000 },
    { id: "unknown", context_window: 0, max_output_tokens: -1 },
  ]);
  const catalog = modelRegistryCatalog({ registry, defaultModelStore: { get: () => null } });
  assert.deepEqual(capacities((await catalog.entries()).models), [
    { id: "known", contextWindow: 64000, maxOutputTokens: 4000 },
    { id: "unknown", contextWindow: undefined, maxOutputTokens: undefined },
  ]);
});
