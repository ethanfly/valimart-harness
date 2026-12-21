import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cpaManagement } from "../../models/management.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { createModelSubscriptions } from "../model-subscriptions.mjs";

const context = { admit() {}, signal: new AbortController().signal };
const act = (subscriptions, session, fields) =>
  subscriptions.act(session, new URLSearchParams(fields), context);
const plugin = (identifier) => ({
  registered: true,
  effective_enabled: true,
  supports_oauth: true,
  oauth_provider_entries: [{ identifier, name: "Custom provider" }],
});

test("subscription devices and registered plugins project only supported options; cancelled bindings cannot be reopened", async () => {
  const launches = [];
  const cancelled = [];
  const subscriptions = createModelSubscriptions({
    plugins: async () => ({
      plugins_enabled: true,
      plugins: [
        plugin("example-plugin"),
        { ...plugin("disabled"), effective_enabled: false },
        plugin("bad/provider"),
      ],
    }),
    start: async (provider) => {
      launches.push(provider);
      return {
        status: "ok",
        url: "https://device.example.invalid/verify",
        state: "device-state",
        flow: "device",
        user_code: "ABCD-EFGH",
        expires_in: 900,
        device_code: "must-not-project",
      };
    },
    status: async () => ({ status: "ok", auth_index: "must-not-project" }),
    cancel: async (state) => {
      cancelled.push(state);
      return { status: "ok", cancelled: true };
    },
  });
  const options = new Map((await subscriptions.view("admin-a", context)).providers);
  assert.equal(options.get("example-plugin"), "Custom provider");
  assert.equal(options.has("disabled"), false);
  assert.equal(options.has("bad/provider"), false);
  await assert.rejects(act(subscriptions, "admin-a", { action: "start", provider: "disabled" }), {
    status: 400,
  });
  await act(subscriptions, "admin-a", { action: "start", provider: "xai" });
  const { current } = await subscriptions.view("admin-a", context);
  assert.deepEqual(current, {
    id: current.id,
    label: "xAI",
    phase: "wait",
    code: "ABCD-EFGH",
    canOpen: true,
    canPaste: false,
  });
  assert.throws(() => subscriptions.open("admin-b", current.id), { status: 404 });
  assert.equal(subscriptions.open("admin-a", current.id), "https://device.example.invalid/verify");
  await assert.rejects(
    act(subscriptions, "admin-a", {
      action: "callback",
      id: current.id,
      callback: "https://device.example.invalid/verify",
    }),
    { status: 400 },
  );
  await act(subscriptions, "admin-a", { action: "status", id: current.id });
  assert.equal((await subscriptions.view("admin-a", context)).current.phase, "ok");
  assert.deepEqual(launches, ["xai"]);
  await act(subscriptions, "admin-a", { action: "start", provider: "example-plugin" });
  const next = (await subscriptions.view("admin-a", context)).current;
  await assert.rejects(act(subscriptions, "admin-a", { action: "cancel", id: current.id }), {
    status: 404,
  });
  await act(subscriptions, "admin-a", { action: "cancel", id: next.id });
  assert.deepEqual(cancelled, ["device-state"]);
  assert.equal((await subscriptions.view("admin-a", context)).current.phase, "cancelled");
  assert.throws(() => subscriptions.open("admin-a", next.id), { status: 404 });
});

test("a lost OAuth callback response does not replay the authorization code", async () => {
  let now = 1;
  const callbacks = [];
  const redirect = "http://localhost:1455/auth/callback";
  const subscriptions = createModelSubscriptions(
    {
      plugins: async () => ({ plugins: [] }),
      start: async () => ({
        status: "ok",
        state: "callback-state",
        url: `https://auth.example.invalid/?${new URLSearchParams({ redirect_uri: redirect })}`,
      }),
      status: async () => ({ status: "ok" }),
      callback: async (payload) => {
        callbacks.push(payload);
        throw new Error("response lost");
      },
    },
    () => now,
  );
  await act(subscriptions, "admin", { action: "start", provider: "codex" });
  const { id } = (await subscriptions.view("admin", context)).current;
  const callback = `${redirect}?code=fixture-code&state=callback-state`;
  await assert.rejects(
    act(subscriptions, "admin", { action: "callback", id, callback }),
    /response lost/,
  );
  await assert.rejects(act(subscriptions, "admin", { action: "callback", id, callback }), {
    status: 409,
  });
  assert.deepEqual(callbacks, [{ code: "fixture-code", state: "callback-state" }]);
  await act(subscriptions, "admin", { action: "status", id });
  assert.equal((await subscriptions.view("admin", context)).current.phase, "ok");
  now += 30 * 60_000;
  assert.equal((await subscriptions.view("admin", context)).current, undefined);
  assert.throws(() => subscriptions.open("admin", id), { status: 404 });
});

test("account authorization uses the same session boundary and requires an issued SIWC client ID", async () => {
  const ref = "a".repeat(64);
  const callbacks = [];
  const starts = [];
  const redirect = "http://127.0.0.1:1455/auth/callback";
  const startUrl = new URL("https://auth.example.invalid/authorize");
  startUrl.searchParams.set("redirect_uri", redirect);
  startUrl.searchParams.set("dynamic_agent_client", "authorization-client");
  const subscriptions = createModelSubscriptions({
    plugins: async () => ({}),
    async startForAccount(action, account) {
      starts.push([action, account]);
      return {
        provider: "codex",
        fingerprint: "0987654321",
        result: {
          status: "ok",
          url: startUrl.href,
          state: "siwc-state",
          flow: action === "bind-siwc" ? "siwc_bind" : undefined,
          expires_in: 300,
        },
      };
    },
    async callback(body) {
      callbacks.push(body);
      return { status: "ok" };
    },
    status: async () => ({ status: "ok" }),
  });
  await act(subscriptions, "admin", { action: "bind-siwc", account: ref });
  const { current } = await subscriptions.view("admin", context);
  assert.match(current.label, /Codex.*0987654321/);
  assert.equal(current.canPaste, true);
  assert.equal((await subscriptions.view("other", context)).current, undefined);
  assert.throws(() => subscriptions.open("other", current.id), { status: 404 });
  await assert.rejects(act(subscriptions, "admin", { action: "recover", account: ref }), {
    status: 409,
  });
  const query = "?state=siwc-state&code=fixture-code";
  const send = (callback) =>
    act(subscriptions, "admin", { action: "callback", id: current.id, callback });
  for (const invalidCallback of [
    `${redirect}${query}`,
    `${redirect}${query}&client_id=dynamic_agent_client`,
    `${redirect}${query}&client_id=issued&client_id=changed`,
    `http://127.0.0.1:1456/auth/callback${query}&client_id=issued`,
  ]) {
    await assert.rejects(send(invalidCallback), { status: 400 });
  }
  assert.deepEqual(callbacks, []);
  await send(`${redirect}${query}&client_id=issued`);
  assert.deepEqual(callbacks, [{ state: "siwc-state", code: "fixture-code", client_id: "issued" }]);
  await act(subscriptions, "admin", { action: "recover", account: ref });
  const recovered = (await subscriptions.view("admin", context)).current;
  assert.match(recovered.label, /Codex.*0987654321/);
  assert.notEqual(recovered.id, current.id);
  assert.deepEqual(starts, [
    ["bind-siwc", ref],
    ["recover", ref],
  ]);
});

function credential(provider, name, overrides = {}) {
  const path = `/private/${name}`;
  return {
    provider,
    id: name,
    name,
    path,
    auth_index: createHash("sha256").update(`${provider}:${path}`).digest("hex").slice(0, 16),
    account_type: "oauth",
    source: "file",
    runtime_only: false,
    disabled: false,
    created_at: "2026-11-26T00:00:00Z",
    ...overrides,
  };
}

test("subscription inventory is masked and only current, independently managed OAuth identities can change", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "huilima-account-mock-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const keyFile = join(root, "key");
  const key = "fixture-cpa-management-key";
  await writeFile(keyFile, key, { mode: 0o600 });
  const native = credential("codex", "private-account-filename.json", {
    email: "private@example.invalid",
    account: "private-account-token",
    id_token: { raw: "private-claim" },
    status_message: "private-diagnostic",
  });
  const plugin = credential("claude", "plugin-looks-native.json", {
    auth_index: "0123456789abcdff",
  });
  const sibling = credential("meta", "common.json");
  const unknown = credential("private-plugin-id", "unknown.json");
  const api = credential("codex", "api.json", {
    account_type: "api_key",
    account: "private-config-key",
  });
  const vertex = credential("vertex", "vertex.json");
  const runtime = credential("devin", "runtime.json", { runtime_only: true });
  const memory = credential("devin", "memory.json", { source: "memory" });
  const invisibleSibling = { ...sibling, id: "virtual-child", runtime_only: true };
  let files = [native, plugin, sibling, invisibleSibling, unknown, api, vertex, runtime, memory];
  let truncated = false;
  let patchStatus = 200;
  const patches = [];
  const inventory = "/v8/management/credentials";
  const server = createServer(async (req, res) => {
    const json = (status, value) =>
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (req.headers.authorization !== `Bearer ${key}`) return json(401, {});
    if (req.url === `${inventory}?page=1&page_size=201` && req.method === "GET")
      return json(200, { files, total: files.length + Number(truncated), has_more: truncated });
    if (req.url === `${inventory}/status` && req.method === "PATCH") {
      let request = "";
      for await (const chunk of req) request += chunk;
      const payload = JSON.parse(request);
      patches.push(payload);
      if (patchStatus !== 200) return json(patchStatus, { error: "private-native-error" });
      native.disabled = payload.disabled;
      return json(200, { status: "ok", disabled: native.disabled });
    }
    return json(404, {});
  });
  server.listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");
  const { subscriptions } = cpaManagement({
    origin: `http://127.0.0.1:${server.address().port}`,
    keyFile,
  });
  const command = (ref, disabled = "true") =>
    new URLSearchParams({ action: "set-disabled", account: ref, disabled });
  const list = await subscriptions.list(context);
  assert.deepEqual(
    list.map(({ label, ref }) => [label, Boolean(ref)]),
    [
      ["Codex", true],
      ["Claude", false],
      ["Meta", false],
      ["其他供应商", false],
    ],
  );
  for (const secret of [
    native.id,
    native.auth_index,
    native.path,
    native.account,
    native.email,
    native.id_token.raw,
    native.status_message,
    api.account,
    unknown.provider,
    key,
  ])
    assert.ok(!JSON.stringify(list).includes(secret), "inventory exposed a private field");
  const ref = list[0].ref;
  await assert.rejects(subscriptions.setDisabled(command(api.auth_index), context), {
    status: 400,
  });
  await assert.rejects(subscriptions.setDisabled(command(ref, "1"), context), { status: 400 });
  for (const substitute of [
    api,
    vertex,
    plugin,
    { ...native, auth_index: "0000000000000000" },
    { ...native, created_at: "new-registration" },
  ]) {
    files = [substitute];
    await assert.rejects(subscriptions.setDisabled(command(ref), context), { status: 409 });
  }
  files = [native];
  truncated = true;
  await assert.rejects(subscriptions.list(context), { status: 503 });
  await assert.rejects(subscriptions.setDisabled(command(ref), context), { status: 503 });
  assert.deepEqual(patches, []);
  truncated = false;
  await subscriptions.setDisabled(command(ref), context);
  assert.deepEqual(patches, [{ name: native.id, auth_index: native.auth_index, disabled: true }]);
  await assert.rejects(subscriptions.setDisabled(command(ref), context), { status: 409 });
  assert.equal(patches.length, 1);
  const current = (await subscriptions.list(context))[0];
  assert.equal(current.disabled, true);
  assert.equal(current.fingerprint, list[0].fingerprint);
  patchStatus = 500;
  await assert.rejects(
    subscriptions.setDisabled(command(current.ref, "false"), context),
    (error) => {
      assert.equal(error.status, 503);
      assert.doesNotMatch(error.message, /private-native-error/);
      return true;
    },
  );
  assert.equal(patches.length, 2, "ambiguous CPA response must not be retried");
});
