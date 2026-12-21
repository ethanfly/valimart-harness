import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { modelRegistry } from "../models.mjs";
import { modelRegistryCatalog } from "../catalog.mjs";
import { defaultModelStore } from "../default-model.mjs";
import { MODEL_REASONING_LEVELS_BY_PROTOCOL, parseModelOptions } from "../model-options.mjs";

const options = {
  "opaque-model": {
    contextWindow: 131072,
    maxOutputTokens: 8192,
    reasoningLevels: ["default", "low", "high"],
    defaultReasoningLevel: "low",
    supportsImage: true,
  },
};

test("model option parser accepts empty text, normalizes levels, and preserves raw IDs", () => {
  assert.deepEqual(parseModelOptions("  "), {});
  assert.deepEqual(parseModelOptions(JSON.stringify(options)), options);
  assert.deepEqual(parseModelOptions('{"vendor/model":{"reasoningLevels":["high","high"]}}'), {
    "vendor/model": { reasoningLevels: ["default", "high"] },
  });
  assert.deepEqual(parseModelOptions('{"vendor/model":{"supportsImage":false}}'), {
    "vendor/model": { supportsImage: false },
  });
  assert.deepEqual(
    parseModelOptions('{"__proto__":{"contextWindow":9000}}'),
    JSON.parse('{"__proto__":{"contextWindow":9000}}'),
  );
  assert.equal({}.contextWindow, undefined);
  assert.ok(MODEL_REASONING_LEVELS_BY_PROTOCOL.responses.includes("max"));
});

test("model option parser rejects malformed/unknown/unbounded values without echoing input", () => {
  for (const value of [
    null,
    [],
    { "": {} },
    { " padded ": {} },
    { ["a".repeat(513)]: {} },
    { a: null },
    { a: [] },
    { a: { secret: "fixture-private" } },
    { a: { contextWindow: -1 } },
    { a: { contextWindow: 1.5 } },
    { a: { maxOutputTokens: Number.MAX_SAFE_INTEGER + 1 } },
    { a: { contextWindow: 1024, maxOutputTokens: 2048 } },
    { a: { supportsImage: "true" } },
    { a: { supportsImage: 0 } },
    { a: { supportsImage: null } },
    { a: { reasoningLevels: "high" } },
    { a: { reasoningLevels: ["enabled"] } },
    { a: { reasoningLevels: ["high"], defaultReasoningLevel: "low" } },
  ]) {
    assert.throws(() => parseModelOptions(JSON.stringify(value)), /模型选项无效/);
  }
  assert.throws(
    () => parseModelOptions("fixture-private bad JSON"),
    (error) => /模型选项无效/.test(error.message) && !error.message.includes("fixture-private"),
  );
  assert.throws(() => parseModelOptions(" ".repeat(1024 * 1024 + 1)));
});

test("registry migration adds model options without losing old endpoint metadata; updates preserve omitted options", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE model_endpoints (
    tenant TEXT NOT NULL, endpoint TEXT NOT NULL, protocols TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
    api_key TEXT NOT NULL DEFAULT '', headers TEXT NOT NULL DEFAULT '{}', models TEXT NOT NULL DEFAULT 'null',
    PRIMARY KEY (tenant,endpoint));`);
  db.prepare("INSERT INTO model_endpoints VALUES (?,?,?,?,?,?,?)").run(
    "a",
    "https://models.invalid",
    '["responses"]',
    1,
    "fixture-private",
    '{"X-Test":"fixture"}',
    '["opaque-model"]',
  );
  const registry = modelRegistry(db, "a");
  const existing = registry.getEndpoint("https://models.invalid");
  assert.equal(existing.modelOptions, undefined);
  assert.equal(db.prepare("SELECT model_options FROM model_endpoints").get().model_options, "{}");
  registry.putEndpoint({ ...existing, modelOptions: options });
  registry.putEndpoint({
    endpoint: existing.endpoint,
    protocols: ["responses"],
    apiKey: existing.apiKey,
    headers: existing.headers,
    models: existing.models,
  });
  const reopened = modelRegistry(db, "a"); // second startup migration is idempotent
  assert.deepEqual(reopened.getEndpoint(existing.endpoint), { ...existing, modelOptions: options });
  assert.deepEqual(
    JSON.parse(db.prepare("SELECT model_options FROM model_endpoints").get().model_options),
    options,
  );
  assert.deepEqual(modelRegistry(db, "b").listEndpoints(), []);
  reopened.putEndpoint({ ...existing, modelOptions: {} });
  assert.equal(reopened.getEndpoint(existing.endpoint).modelOptions, undefined);
});

test("key-file legacy registry migration gains an empty model options column", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE model_endpoints (tenant TEXT, endpoint TEXT, protocols TEXT, enabled INTEGER, key_file TEXT);
    INSERT INTO model_endpoints VALUES ('a','https://models.invalid','["messages"]',1,'not-read');`);
  assert.equal(
    modelRegistry(db, "a").getEndpoint("https://models.invalid").modelOptions,
    undefined,
  );
  assert.equal(db.prepare("SELECT model_options FROM model_endpoints").get().model_options, "{}");
});

test("registry validates level intersection for all supported protocols before changing existing rows", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const registry = modelRegistry(db, "a");
  const entry = {
    endpoint: "https://models.invalid",
    protocols: ["responses"],
    modelOptions: options,
  };
  registry.putEndpoint(entry);
  assert.throws(
    () =>
      registry.putEndpoint({
        ...entry,
        protocols: ["messages"],
        modelOptions: { a: { reasoningLevels: ["none"] } },
      }),
    /模型选项无效/,
  );
  assert.throws(
    () =>
      registry.putEndpoint({
        ...entry,
        protocols: ["responses", "messages"],
        modelOptions: { a: { reasoningLevels: ["minimal"] } },
      }),
    /模型选项无效/,
  );
  assert.throws(() =>
    registry.putEndpoint({ ...entry, protocols: ["images"], modelOptions: options }),
  );
  assert.deepEqual(registry.getEndpoint(entry.endpoint).modelOptions, options);
  for (const protocols of [
    ["responses"],
    ["chat-completions"],
    ["messages"],
    ["responses", "messages", "images"],
  ])
    registry.putEndpoint({
      ...entry,
      protocols,
      modelOptions: { a: { reasoningLevels: ["max"] } },
    });
});

async function fixture(t, data) {
  let status = 200;
  const server = createServer((_req, res) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify({ data }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return {
    endpoint: `http://127.0.0.1:${server.address().port}`,
    fail: () => {
      status = 503;
    },
  };
}

test("explicit models retain upstream token metadata, apply overrides and expose route metadata only for admin", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const upstream = await fixture(t, [
    {
      id: "original", display_name: "Original", context_window: 64000, max_output_tokens: 4000,
      supportsImage: true,
    },
    { id: "override", context_window: 32000, max_output_tokens: 2000 },
    { id: "unlisted" },
  ]);
  const registry = modelRegistry(db, "a");
  registry.putEndpoint({
    endpoint: upstream.endpoint,
    protocols: ["responses"],
    apiKey: "fixture-private",
    models: ["original", "override", "custom"],
    modelOptions: {
      override: {
        contextWindow: 128000,
        maxOutputTokens: 16000,
        reasoningLevels: ["low", "high"],
        defaultReasoningLevel: "low",
        supportsImage: true,
      },
      custom: { contextWindow: 100000 },
    },
  });
  const catalog = modelRegistryCatalog({ registry, defaultModelStore: defaultModelStore(db, "a") });
  const entries = await catalog.entries();
  assert.deepEqual(
    entries.models.map((model) => model.id),
    ["custom", "original", "override"],
  );
  assert.equal(entries.models.find((model) => model.id === "original").contextWindow, 64000);
  assert.equal(entries.models.find((model) => model.id === "original").maxOutputTokens, 4000);
  assert.equal(entries.models.find((model) => model.id === "original").supportsImage, false);
  assert.equal(entries.models.find((model) => model.id === "override").contextWindow, 128000);
  assert.equal(entries.models.find((model) => model.id === "override").maxOutputTokens, 16000);
  assert.equal(entries.models.find((model) => model.id === "override").supportsImage, true);
  assert.equal(
    entries.models.find((model) => model.id === "override").defaultReasoningLevel,
    "low",
  );
  for (const view of [undefined, "chat"]) {
    const visible = JSON.stringify(await catalog.entries(view));
    assert.doesNotMatch(visible, /fixture-private|endpoint|rawId|127\.0\.0\.1/);
  }
  assert.ok(
    (await catalog.entries("admin")).models.every(
      (model) => model.endpoint === upstream.endpoint && model.rawId === model.id,
    ),
  );
  assert.doesNotMatch(JSON.stringify(await catalog.entries("admin")), /fixture-private/);
  upstream.fail();
  catalog.invalidate();
  assert.equal((await catalog.entries()).unavailable, 1);
  assert.equal((await catalog.entries()).models.length, 0);
});

test("per-model overrides follow endpoint raw IDs even with public ID collisions", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const first = await fixture(t, [{ id: "same", context_window: 32000 }]);
  const second = await fixture(t, [{ id: "same", context_window: 64000 }]);
  const registry = modelRegistry(db, "a");
  registry.putEndpoint({ endpoint: first.endpoint, protocols: ["responses"] });
  registry.putEndpoint({
    endpoint: second.endpoint,
    protocols: ["responses"],
    modelOptions: { same: { contextWindow: 128000, supportsImage: true } },
  });
  const catalog = modelRegistryCatalog({ registry, defaultModelStore: defaultModelStore(db, "a") });
  const entries = (await catalog.entries("admin")).models;
  const a = entries.find((model) => model.endpoint === first.endpoint);
  const b = entries.find((model) => model.endpoint === second.endpoint);
  assert.notEqual(a.id, b.id);
  assert.equal(a.contextWindow, 32000);
  assert.equal(b.contextWindow, 128000);
  assert.equal(b.rawId, "same");
  const chats = (await catalog.entries("chat")).models;
  assert.equal(chats.find(({ id }) => id === a.id).supportsImage, false);
  assert.equal(chats.find(({ id }) => id === b.id).supportsImage, true);
});

test("image-only use hides image input capability while retaining the model option", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const upstream = await fixture(t, [{ id: "mixed" }, { id: "legacy" }]);
  const registry = modelRegistry(db, "a");
  const endpoint = {
    endpoint: upstream.endpoint,
    protocols: ["responses", "images"],
    modelOptions: { mixed: { imageOnly: true, supportsImage: true } },
  };
  registry.putEndpoint(endpoint);
  const catalog = modelRegistryCatalog({ registry, defaultModelStore: defaultModelStore(db, "a") });
  const entries = await catalog.entries();
  assert.equal(Object.hasOwn(entries.models.find(({ id }) => id === "mixed"), "supportsImage"), false);
  const chats = await catalog.entries("chat");
  assert.deepEqual(chats.models.map(({ id, supportsImage }) => ({ id, supportsImage })), [
    { id: "legacy", supportsImage: false },
  ]);
  registry.putEndpoint({ ...endpoint, modelOptions: { mixed: { supportsImage: true } } });
  catalog.invalidate();
  assert.equal((await catalog.entries("chat")).models.find(({ id }) => id === "mixed").supportsImage, true);
});

test("model options survive an actual SQLite close/reopen with stable public model identity", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "company-model-options-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "registry.sqlite");
  let db = new DatabaseSync(path);
  const endpoint = "https://models.invalid";
  const registry = modelRegistry(db, "a");
  registry.putEndpoint({ endpoint, protocols: ["responses"], modelOptions: options });
  const id = registry.modelId(endpoint, "opaque-model");
  db.close();
  db = new DatabaseSync(path);
  try {
    const reopened = modelRegistry(db, "a");
    assert.deepEqual(reopened.getEndpoint(endpoint).modelOptions, options);
    assert.equal(reopened.modelId(endpoint, "opaque-model"), id);
  } finally {
    db.close();
  }
});
