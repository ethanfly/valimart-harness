import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { employeeDirectory } from "../employees.mjs";
import { modelRegistry } from "../models.mjs";
import { saveGatewaySettings, saveSetupServices } from "../settings-actions.mjs";

const endpoint = "https://models.invalid";
async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), "settings-concurrency-"));
  const path = join(home, "employees.sqlite");
  const directory = employeeDirectory(path, "test");
  const registry = modelRegistry(directory.db, "test");
  registry.putEndpoint({
    endpoint,
    protocols: ["responses"],
    apiKey: "fixture-key",
    models: ["original"],
    modelOptions: { original: { contextWindow: 32768 } },
  });
  let invalidations = 0;
  const settings = {
    directory,
    modelRegistry: registry,
    defaultModel: {},
    secure: false,
    admitted: () => true,
    catalog: { invalidate: () => invalidations++ },
    wizardEndpoint: directory.setupEndpointStore(),
  };
  t.after(async () => {
    directory.close();
    await rm(home, { recursive: true, force: true, maxRetries: 3 });
  });
  return { settings, registry, path, invalidations: () => invalidations };
}

for (const [label, fields, expected] of [
  ["blank preserves source", { apiKey: "" }, "fixture-key"],
  ["new key replaces source", { apiKey: "replacement-key" }, "replacement-key"],
  ["explicit clear wins", { apiKey: "replacement-key", clearApiKey: "on" }, ""],
]) {
  test(`wizard address replacement: ${label}`, async (t) => {
    const { settings, registry } = await fixture(t);
    settings.wizardEndpoint.set(endpoint, endpoint + "/v1");
    registry.setEndpointEnabled(endpoint, false);
    const target = "https://replacement.invalid";
    saveSetupServices(
      new URLSearchParams({
        intent: "continue",
        endpoint: target,
        "protocol-responses": "on",
        ...fields,
      }),
      settings,
    );
    assert.equal(registry.getEndpoint(endpoint), undefined);
    assert.equal(registry.getEndpoint(target).apiKey, expected);
    assert.equal(registry.getEndpoint(target).enabled, false);
    assert.equal(settings.wizardEndpoint.get().endpoint, target);
  });
}

test("failed wizard replacement rolls back the source and its ownership", async (t) => {
  const { settings, registry } = await fixture(t);
  settings.wizardEndpoint.set(endpoint, endpoint);
  const original = registry.getEndpoint(endpoint);
  assert.throws(
    () =>
      saveSetupServices(
        new URLSearchParams({
          intent: "continue",
          endpoint: "https://replacement.invalid",
          apiKey: "",
        }),
        settings,
      ),
    { status: 400 },
  );
  assert.deepEqual(registry.getEndpoint(endpoint), original);
  assert.equal(registry.getEndpoint("https://replacement.invalid"), undefined);
  assert.equal(settings.wizardEndpoint.get().endpoint, endpoint);
  assert.equal(settings.directory.setupStep(), "services");
});

async function pendingPull(settings) {
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  settings.catalog.fetchModels = () => {
    started.resolve();
    return response.promise;
  };
  const pending = saveGatewaySettings(
    new URLSearchParams({ mode: "model", action: "pull-models", endpoint: endpoint + "/v1" }),
    settings,
  );
  await started.promise;
  return { pending, finish: () => response.resolve({ models: ["stale-discovery"] }) };
}

for (const [field, change] of [
  ["models", { models: ["admin-edited"] }],
  ["key", { apiKey: "new-key" }],
  ["options", { modelOptions: { original: { contextWindow: 65536 } } }],
  ["protocols", { protocols: ["chat-completions"] }],
]) {
  test(`deferred pull rejects concurrent ${field} edit without overwriting it`, async (t) => {
    const { settings, registry, invalidations } = await fixture(t);
    const pull = await pendingPull(settings);
    registry.putEndpoint({ ...registry.getEndpoint(endpoint), ...change });
    const expected = registry.getEndpoint(endpoint);
    const rejected = assert.rejects(pull.pending, { status: 409 });
    pull.finish();
    await rejected;
    assert.deepEqual(registry.getEndpoint(endpoint), expected);
    assert.equal(invalidations(), 0);
  });
}

for (const crossConnection of [false, true]) {
  test(`deferred pull rejects identical delete/recreate ABA via ${crossConnection ? "another connection" : "another registry"}`, async (t) => {
    const { settings, registry, path } = await fixture(t);
    const db = crossConnection ? new DatabaseSync(path) : settings.directory.db;
    try {
      const other = modelRegistry(db, "test");
      const original = registry.getEndpoint(endpoint);
      const pull = await pendingPull(settings);
      other.removeEndpoint(endpoint);
      other.putEndpoint(original);
      assert.deepEqual(registry.getEndpoint(endpoint), original);
      const rejected = assert.rejects(pull.pending, { status: 409 });
      pull.finish();
      await rejected;
      assert.deepEqual(registry.getEndpoint(endpoint), original);
    } finally {
      if (crossConnection) db.close();
    }
  });
}

test("deferred pull rejects deletion without reviving the endpoint", async (t) => {
  const { settings, registry } = await fixture(t);
  const pull = await pendingPull(settings);
  registry.removeEndpoint(endpoint);
  const rejected = assert.rejects(pull.pending, { status: 409 });
  pull.finish();
  await rejected;
  assert.equal(registry.getEndpoint(endpoint), undefined);
});

test("uncontended pull preserves credentials and options and ignores unrelated endpoint writes", async (t) => {
  const { settings, registry, invalidations } = await fixture(t);
  const original = registry.getEndpoint(endpoint);
  const pull = await pendingPull(settings);
  registry.putEndpoint({ endpoint: "https://other.invalid", protocols: ["responses"] });
  pull.finish();
  const preview = await pull.pending;
  assert.deepEqual(preview.models, [{ id: "stale-discovery" }]);
  assert.equal(preview.endpoint, endpoint);
  assert.equal(preview.revision, registry.getEndpointSnapshot(endpoint).revision);
  assert.deepEqual(registry.getEndpoint(endpoint), original);
  assert.equal(invalidations(), 0);
});

test("database revisions stay opaque, rotate on SQL edits and toggles, and conditionally write exactly once", async (t) => {
  const { settings, registry, path } = await fixture(t);
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA recursive_triggers=ON");
    const other = modelRegistry(db, "test");
    const first = registry.getEndpointSnapshot(endpoint);
    assert.ok(first.revision);
    assert.deepEqual(first.entry, registry.getEndpoint(endpoint));
    assert.equal(Object.hasOwn(first.entry, "revision"), false);
    assert.equal(Object.hasOwn(registry.listEndpoints()[0], "revision"), false);
    other.setEndpointEnabled(endpoint, false);
    assert.notEqual(registry.getEndpointSnapshot(endpoint).revision, first.revision);
    assert.equal(registry.setEndpointModelsIfRevision(endpoint, first.revision, ["stale"]), false);
    const second = registry.getEndpointSnapshot(endpoint);
    db.prepare("UPDATE model_endpoints SET api_key=? WHERE tenant=? AND endpoint=?").run(
      "sql-edit",
      "test",
      endpoint,
    );
    assert.notEqual(registry.getEndpointSnapshot(endpoint).revision, second.revision);
    assert.equal(registry.setEndpointModelsIfRevision(endpoint, second.revision, ["stale"]), false);
    const third = registry.getEndpointSnapshot(endpoint);
    assert.equal(other.setEndpointModelsIfRevision(endpoint, third.revision, ["accepted"]), true);
    assert.equal(registry.setEndpointModelsIfRevision(endpoint, third.revision, ["late"]), false);
    assert.equal(registry.getEndpoint(endpoint).apiKey, "sql-edit");
    assert.deepEqual(registry.getEndpoint(endpoint).models, ["accepted"]);
    assert.equal(settings.directory.setupStep(), "services");
  } finally {
    db.close();
  }
});

test("old registry migration backfills stable persisted revisions without changing the public shape", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TABLE model_endpoints(tenant TEXT,endpoint TEXT,protocols TEXT,enabled INTEGER,api_key TEXT,headers TEXT,models TEXT,model_options TEXT,PRIMARY KEY(tenant,endpoint));
      INSERT INTO model_endpoints VALUES('test','https://models.invalid','["responses"]',1,'old-key','{}','["original"]','{}');`);
    const registry = modelRegistry(db, "test");
    const snapshot = registry.getEndpointSnapshot(endpoint);
    assert.match(snapshot.revision, /^[a-f0-9]{32}$/);
    assert.deepEqual(snapshot.entry, {
      endpoint,
      protocols: ["responses"],
      enabled: true,
      apiKey: "old-key",
      headers: {},
      models: ["original"],
    });
    const reopened = modelRegistry(db, "test");
    assert.equal(reopened.getEndpointSnapshot(endpoint).revision, snapshot.revision);
    const otherTenant = modelRegistry(db, "another");
    otherTenant.putEndpoint({ endpoint, protocols: ["responses"] });
    assert.equal(
      otherTenant.setEndpointModelsIfRevision(endpoint, snapshot.revision, ["wrong-tenant"]),
      false,
    );
    assert.equal(registry.getEndpointSnapshot(endpoint).revision, snapshot.revision);
  } finally {
    db.close();
  }
});

test("preview failures are fixed messages and never expose upstream errors", async (t) => {
  const { settings, registry, invalidations } = await fixture(t);
  const before = registry.getEndpointSnapshot(endpoint);
  const form = new URLSearchParams({ mode: "model", action: "pull-models", endpoint });
  for (const fails of [false, true]) {
    settings.catalog.fetchModels = async () => {
      if (fails) throw new Error("fixture-private-upstream-secret");
      return { error: "fixture-private-upstream-secret" };
    };
    await assert.rejects(saveGatewaySettings(form, settings), (error) => {
      assert.equal(error.status, 502);
      assert.ok(!error.message.includes("fixture-private-upstream-secret"));
      return true;
    });
    assert.deepEqual(registry.getEndpointSnapshot(endpoint), before);
  }
  assert.equal(invalidations(), 0);
});

test("preview rechecks the admin session after discovery without writes", async (t) => {
  const { settings, registry, invalidations } = await fixture(t);
  const before = registry.getEndpointSnapshot(endpoint);
  const pull = await pendingPull(settings);
  settings.admitted = () => false;
  const rejected = assert.rejects(pull.pending, { status: 401 });
  pull.finish();
  await rejected;
  assert.deepEqual(registry.getEndpointSnapshot(endpoint), before);
  assert.equal(invalidations(), 0);
});

test("legacy automatic-list removal freezes the discovered remainder", async (t) => {
  const { settings, registry } = await fixture(t);
  registry.putEndpoint({ ...registry.getEndpoint(endpoint), models: null });
  const before = registry.getEndpointSnapshot(endpoint);
  settings.catalog.fetchModels = async () => ({ models: ["original", "other"] });
  await saveGatewaySettings(
    new URLSearchParams({
      mode: "model",
      action: "remove-model",
      endpoint,
      revision: before.revision,
      rawId: "original",
    }),
    settings,
  );
  assert.deepEqual(registry.getEndpoint(endpoint), { ...before.entry, models: ["other"] });
});

test("confirmation rejects malformed IDs and bounds the list while deduplicating selections", async (t) => {
  const { settings, registry } = await fixture(t);
  const before = registry.getEndpointSnapshot(endpoint);
  for (const selected of [
    [" trimmed "],
    ["control\u0000"],
    ["x".repeat(513)],
    Array(4097).fill("same"),
  ]) {
    const form = new URLSearchParams({
      mode: "model",
      action: "add-selected-models",
      endpoint,
      revision: before.revision,
    });
    for (const id of selected) form.append("selectedModel", id);
    await assert.rejects(saveGatewaySettings(form, settings), { status: 400 });
    assert.deepEqual(registry.getEndpointSnapshot(endpoint), before);
  }
  const form = new URLSearchParams({
    mode: "model",
    action: "add-selected-models",
    endpoint,
    revision: before.revision,
  });
  for (const id of ["chosen", "original", "chosen"]) form.append("selectedModel", id);
  await saveGatewaySettings(form, settings);
  assert.deepEqual(registry.getEndpoint(endpoint).models, ["original", "chosen"]);
});

for (const change of ["options", "key", "models", "deleted", "aba"]) {
  test(`row options reject a stale revision after ${change} without clobbering current state`, async (t) => {
    const { settings, registry, invalidations, path } = await fixture(t);
    const before = registry.getEndpointSnapshot(endpoint);
    const db = new DatabaseSync(path);
    try {
      const other = modelRegistry(db, "test");
      if (change === "deleted" || change === "aba") {
        other.removeEndpoint(endpoint);
        if (change === "aba") other.putEndpoint(before.entry);
      } else {
        const patch =
          change === "options"
            ? { modelOptions: { original: { contextWindow: 65536 } } }
            : change === "key"
              ? { apiKey: "new-fixture-key" }
              : { models: ["other"] };
        other.putEndpoint({ ...before.entry, ...patch });
      }
      const current = registry.getEndpointSnapshot(endpoint);
      await assert.rejects(
        saveGatewaySettings(
          new URLSearchParams({
            mode: "model",
            action: "save-model-options",
            endpoint,
            revision: before.revision,
            rawId: "original",
            contextWindow: "131072",
          }),
          settings,
        ),
        { status: 409 },
      );
      assert.deepEqual(registry.getEndpointSnapshot(endpoint), current);
      assert.equal(invalidations(), 0);
    } finally {
      db.close();
    }
  });
}

test("row options require revision and preserve it on invalid current input", async (t) => {
  const { settings, registry, invalidations } = await fixture(t);
  const before = registry.getEndpointSnapshot(endpoint);
  const fields = {
    mode: "model",
    action: "save-model-options",
    endpoint,
    rawId: "original",
    contextWindow: "131072",
  };
  await assert.rejects(saveGatewaySettings(new URLSearchParams(fields), settings), { status: 409 });
  for (const invalid of [
    { contextWindow: "-1" },
    { contextWindow: "1.2" },
    { maxOutputTokens: "131073" },
    { defaultReasoningLevel: "high" },
  ]) {
    await assert.rejects(
      saveGatewaySettings(
        new URLSearchParams({ ...fields, revision: before.revision, ...invalid }),
        settings,
      ),
      { status: 400 },
    );
    assert.deepEqual(registry.getEndpointSnapshot(endpoint), before);
  }
  assert.equal(invalidations(), 0);
});

test("row snapshot and save exclude a competing SQLite writer in one immediate transaction", async (t) => {
  const { settings, registry, path } = await fixture(t);
  const before = registry.getEndpointSnapshot(endpoint);
  const db = new DatabaseSync(path);
  const snapshot = registry.getEndpointSnapshot.bind(registry);
  let guardedRead = false;
  registry.getEndpointSnapshot = (address) => {
    assert.throws(
      () =>
        db
          .prepare(
            "UPDATE model_endpoints SET api_key='competing' WHERE tenant='test' AND endpoint=?",
          )
          .run(endpoint),
      /locked/,
    );
    guardedRead = true;
    return snapshot(address);
  };
  try {
    await saveGatewaySettings(
      new URLSearchParams({
        mode: "model",
        action: "save-model-options",
        endpoint,
        revision: before.revision,
        rawId: "original",
        contextWindow: "131072",
      }),
      settings,
    );
    assert.equal(guardedRead, true);
    assert.equal(registry.getEndpoint(endpoint).apiKey, before.entry.apiKey);
    assert.equal(registry.getEndpoint(endpoint).modelOptions.original.contextWindow, 131072);
    db.prepare(
      "UPDATE model_endpoints SET api_key='after-commit' WHERE tenant='test' AND endpoint=?",
    ).run(endpoint);
  } finally {
    db.close();
  }
});

for (const wizard of [false, true]) {
  for (const [label, fields, expected] of [
    ["omitted preserves", {}, { "X-Fixture-Secret": "stored-secret" }],
    ["blank preserves", { headers: "  \n " }, { "X-Fixture-Secret": "stored-secret" }],
    [
      "nonblank replaces",
      { headers: "X-New-Fixture: replacement" },
      { "X-New-Fixture": "replacement" },
    ],
    ["clear takes precedence", { headers: "not even a header", clearHeaders: "on" }, {}],
  ]) {
    test(`${wizard ? "wizard replacement" : "endpoint edit"} headers: ${label}`, async (t) => {
      const { settings, registry } = await fixture(t);
      registry.putEndpoint({
        ...registry.getEndpoint(endpoint),
        headers: { "X-Fixture-Secret": "stored-secret" },
      });
      const target = wizard ? "https://replacement.invalid" : endpoint;
      if (wizard) settings.wizardEndpoint.set(endpoint, endpoint);
      const form = new URLSearchParams({
        mode: "model",
        action: "save-endpoint",
        intent: "continue",
        endpoint: target,
        "protocol-responses": "on",
        ...fields,
      });
      if (wizard) saveSetupServices(form, settings);
      else await saveGatewaySettings(form, settings);
      assert.deepEqual(registry.getEndpoint(target).headers, expected);
      assert.equal(registry.getEndpoint(target).apiKey, "fixture-key");
      if (wizard) assert.equal(registry.getEndpoint(endpoint), undefined);
    });
  }
}

test("invalid wizard header replacement restores the source, ownership and step", async (t) => {
  const { settings, registry } = await fixture(t);
  registry.putEndpoint({
    ...registry.getEndpoint(endpoint),
    headers: { "X-Fixture-Secret": "stored-secret" },
  });
  settings.wizardEndpoint.set(endpoint, endpoint);
  const before = registry.getEndpointSnapshot(endpoint);
  const owner = settings.wizardEndpoint.get();
  assert.throws(
    () =>
      saveSetupServices(
        new URLSearchParams({
          intent: "continue",
          endpoint: "https://replacement.invalid",
          "protocol-responses": "on",
          headers: "invalid",
        }),
        settings,
      ),
    { status: 400 },
  );
  assert.deepEqual(registry.getEndpointSnapshot(endpoint), before);
  assert.deepEqual(settings.wizardEndpoint.get(), owner);
  assert.equal(registry.getEndpoint("https://replacement.invalid"), undefined);
  assert.equal(settings.directory.setupStep(), "services");
});
