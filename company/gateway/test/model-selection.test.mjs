import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { employeeDirectory } from "../employees.mjs";
import { modelRegistry } from "../models.mjs";
import { defaultModelStore } from "../default-model.mjs";
import { startGateway } from "../server.mjs";

async function fixture(t) {
  const upstream = createServer((req, res) => {
    assert.equal(req.url, "/v1/models");
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        data: ["existing", "alpha", "beta"].map((id) => ({
          id,
          context_window: 131072,
          max_output_tokens: 8192,
        })),
      }),
    );
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const endpoint = `http://127.0.0.1:${upstream.address().port}`;
  const home = await mkdtemp(join(tmpdir(), "model-selection-"));
  const directory = employeeDirectory(join(home, "employees.sqlite"), "selection");
  const password = randomBytes(20).toString("hex");
  await directory.provision({
    employeeId: "admin",
    roleId: "test",
    displayName: "管理员",
    password,
  });
  directory.setSetupStep("complete");
  const registry = modelRegistry(directory.db, "selection");
  const defaults = defaultModelStore(directory.db, "selection");
  registry.putEndpoint({
    endpoint,
    protocols: ["responses"],
    apiKey: "fixture-private-key",
    models: ["existing"],
    modelOptions: { existing: { contextWindow: 262144 } },
  });
  const gateway = await startGateway({
    home,
    tenantId: "selection",
    settingsAdmin: "admin",
    port: 0,
  });
  const request = (path, fields, cookie = "", origin = gateway.origin) =>
    fetch(gateway.origin + path, {
      method: fields ? "POST" : "GET",
      redirect: "manual",
      headers: { cookie, origin },
      ...(fields
        ? { body: fields instanceof URLSearchParams ? fields : new URLSearchParams(fields) }
        : {}),
    });
  const login = await request("/admin/login", { account: "admin", password });
  const cookie = login.headers.get("set-cookie").split(";", 1)[0];
  const post = (fields, path = "/admin/settings/endpoints") =>
    request(path, { mode: "model", ...fields }, cookie);
  const discover = () => post({ endpoint }, "/admin/settings/endpoints/discover");
  t.after(async () => {
    await gateway.close();
    directory.close();
    upstream.closeAllConnections();
    await new Promise((resolve) => upstream.close(resolve));
    await rm(home, { recursive: true, force: true, maxRetries: 3 });
  });
  return { registry, defaults, endpoint, post, discover, request, cookie };
}

test("discovery previews every upstream model without saving or exposing credentials", async (t) => {
  const f = await fixture(t);
  const before = f.registry.getEndpointSnapshot(f.endpoint);
  const response = await f.discover();
  assert.equal(response.status, 200);
  const raw = await response.text();
  assert.ok(!raw.includes("fixture-private-key"));
  const data = JSON.parse(raw);
  assert.deepEqual(
    data.models.map((m) => m.id),
    ["existing", "alpha", "beta"],
  );
  assert.equal(data.revision, before.revision);
  assert.equal(data.endpoint, f.endpoint);
  assert.deepEqual(f.registry.getEndpointSnapshot(f.endpoint), before);
  // 未提交即取消等价于无写；旧 pull action 也只预览，不再批量加入。
  const legacy = await f.post({ action: "pull-models", endpoint: f.endpoint });
  assert.equal(legacy.status, 200);
  assert.deepEqual(f.registry.getEndpointSnapshot(f.endpoint), before);
});

test("confirmation adds only selected models, preserves options/key, and rejects stale confirmation", async (t) => {
  const f = await fixture(t);
  const preview = await (await f.discover()).json();
  const original = f.registry.getEndpoint(f.endpoint);
  assert.equal(
    (
      await f.post({
        action: "add-selected-models",
        endpoint: f.endpoint,
        revision: preview.revision,
        selectedModel: "beta",
      })
    ).status,
    303,
  );
  assert.deepEqual(f.registry.getEndpoint(f.endpoint), {
    ...original,
    models: ["existing", "beta"],
  });
  assert.equal(
    (
      await f.post({
        action: "add-selected-models",
        endpoint: f.endpoint,
        revision: preview.revision,
        selectedModel: "alpha",
      })
    ).status,
    409,
  );
  assert.deepEqual(f.registry.getEndpoint(f.endpoint).models, ["existing", "beta"]);
});

test("empty confirmation does not write, removal reaches explicit empty list without rediscovery", async (t) => {
  const f = await fixture(t);
  const before = f.registry.getEndpointSnapshot(f.endpoint);
  assert.equal(
    (
      await f.post({
        action: "add-selected-models",
        endpoint: f.endpoint,
        revision: before.revision,
      })
    ).status,
    303,
  );
  assert.deepEqual(f.registry.getEndpointSnapshot(f.endpoint), before);
  assert.equal(
    (
      await f.post({
        action: "remove-model",
        endpoint: f.endpoint,
        revision: before.revision,
        rawId: "existing",
      })
    ).status,
    303,
  );
  assert.deepEqual(f.registry.getEndpoint(f.endpoint).models, []);
  const list = await f.request("/desk/models", undefined, f.cookie);
  assert.notEqual(list.status, 500);
  const html = await (await f.request("/admin/settings/endpoints", undefined, f.cookie)).text();
  assert.ok(!html.includes('name="rawId" value="existing"'));
});

test("discovery and selection enforce admin/origin, validate models and detect ABA revisions", async (t) => {
  const f = await fixture(t);
  assert.equal(
    (await f.request("/admin/settings/endpoints/discover", { endpoint: f.endpoint })).status,
    403,
  );
  assert.equal(
    (
      await f.request(
        "/admin/settings/endpoints/discover",
        { endpoint: f.endpoint },
        f.cookie,
        "https://other.invalid",
      )
    ).status,
    403,
  );
  assert.equal(
    (await f.post({ endpoint: "bad" }, "/admin/settings/endpoints/discover")).status,
    400,
  );
  const before = f.registry.getEndpointSnapshot(f.endpoint);
  assert.equal(
    (
      await f.post({
        action: "add-selected-models",
        endpoint: f.endpoint,
        revision: before.revision,
        selectedModel: "bad\nmodel",
      })
    ).status,
    400,
  );
  f.registry.removeEndpoint(f.endpoint);
  f.registry.putEndpoint(before.entry);
  assert.equal(
    (
      await f.post({
        action: "add-selected-models",
        endpoint: f.endpoint,
        revision: before.revision,
        selectedModel: "alpha",
      })
    ).status,
    409,
  );
  assert.deepEqual(f.registry.getEndpoint(f.endpoint).models, ["existing"]);
});

test("ordinary endpoint saves preserve selection; new management endpoints are explicitly empty", async (t) => {
  const f = await fixture(t);
  assert.equal(
    (
      await f.post({
        action: "save-endpoint",
        endpoint: f.endpoint,
        "protocol-responses": "on",
        headers: "",
      })
    ).status,
    303,
  );
  assert.deepEqual(f.registry.getEndpoint(f.endpoint).models, ["existing"]);
  assert.equal(
    (
      await f.post({
        action: "save-endpoint",
        endpoint: "https://new.invalid",
        "protocol-responses": "on",
        headers: "",
      })
    ).status,
    303,
  );
  assert.deepEqual(f.registry.getEndpoint("https://new.invalid").models, []);
});

test("global capacity defaults persist and blank/zero inherit model metadata; row zeros clear overrides", async (t) => {
  const f = await fixture(t);
  assert.equal(
    (
      await f.post({
        action: "save-model-defaults",
        contextWindow: "65536",
        maxOutputTokens: "4096",
      })
    ).status,
    303,
  );
  assert.deepEqual(f.defaults.getLimits(), { contextWindow: 65536, maxOutputTokens: 4096 });
  assert.equal(
    (await f.post({ action: "save-model-defaults", contextWindow: "0", maxOutputTokens: "" }))
      .status,
    303,
  );
  assert.deepEqual(f.defaults.getLimits(), {});
  assert.equal(
    (await f.post({ action: "save-model-defaults", contextWindow: "-1", maxOutputTokens: "4096" }))
      .status,
    400,
  );
  assert.deepEqual(f.defaults.getLimits(), {});
  assert.equal(
    (
      await f.post({
        action: "save-model-options",
        revision: f.registry.getEndpointSnapshot(f.endpoint).revision,
        endpoint: f.endpoint,
        rawId: "existing",
        contextWindow: "0",
        maxOutputTokens: "0",
      })
    ).status,
    303,
  );
  assert.equal(f.registry.getEndpoint(f.endpoint).modelOptions?.existing?.contextWindow, undefined);
});
