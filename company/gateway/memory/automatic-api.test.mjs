import test from "node:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import {
  createMemoryAdminFixture,
  waitForMemoryState,
} from "../test/automatic-memory-browser-smoke.mjs";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { employeeDirectory } from "../employees.mjs";
import { portalHandler } from "../handler.mjs";
import { createAutomaticMemory } from "./automatic.mjs";
import { JSDOM } from "jsdom";
async function fixture(t) {
  const directory = employeeDirectory(":memory:", "tenant");
  const alice = {
    employeeId: "alice",
    roleId: "ops",
    displayName: "Alice",
    password: "fixture-password-123",
  };
  await directory.provision(alice);
  await directory.provision({ ...alice, employeeId: "bob" });
  directory.setSetupStep("complete");
  const automation = createAutomaticMemory({
    file: ":memory:",
    tenantId: "tenant",
    memory: {
      recall: async (_p, scope) => ({
        scope,
        refused: false,
        page: "source.md",
        how: "先验证回滚",
        excerpt: "发布前必须验证回滚",
      }),
    },
    worker: { record: async () => {}, distill: async () => {}, maintain: async () => {} },
    vaultFor: async () => "/fixture",
    principalFor: (id) => directory.employee(id),
    distill: async () => ({ decisions: [], preferences: [], corrections: [], lessons: [] }),
  });
  let handler;
  const server = createServer((req, res) => void handler(req, res));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  handler = portalHandler({
    origin,
    directory,
    memory: {},
    automaticMemory: automation,
    settingsAdmin: "alice",
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await automation.close();
    directory.close();
  });
  const token = await directory.login("alice", alice.password);
  const peer = await directory.login("bob", alice.password);
  const request = (action, body, headers = {}) =>
    fetch(`${origin}/desk/memory/automatic/${action}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        cookie: `huilima_local=${token}`,
        origin,
        "content-type": "application/json",
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual",
    });
  return { directory, automation, origin, token, peer, request, password: alice.password };
}
const turn = {
  sessionID: "session",
  turnID: "turn",
  user: "发布验证回滚",
  assistant: "已完成验证",
  outcome: "completed",
};
test("real employee HTTP automatic memory enforces origin, identity, idempotency and logout", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.request("status", undefined, { cookie: "" })).status, 401);
  assert.equal((await f.request("turn", turn, { origin: "https://wrong.invalid" })).status, 403);
  assert.equal((await f.request("turn", { ...turn, employeeId: "bob" })).status, 400);
  assert.equal((await f.request("turn", turn)).status, 200);
  assert.equal((await (await f.request("turn", turn)).json()).duplicate, true);
  assert.equal((await f.request("turn", { ...turn, user: "different" })).status, 409);
  const own = await (await f.request("status")).json();
  assert.equal(own.turns, 1);
  const peer = await (
    await f.request("status", undefined, { cookie: `huilima_local=${f.peer}` })
  ).json();
  assert.equal(peer.turns, 0);
  const recall = await (
    await f.request("recall", { sessionID: "session", turnID: "next", query: "发布" })
  ).json();
  assert.equal(recall.memories.length, 3);
  assert.match(recall.memories[0].excerpt, /验证回滚/);
  f.directory.logout(f.token);
  assert.equal((await f.request("status")).status, 401);
});
test("admin has real automatic memory controls; saves persist and invalid intervals do not mutate", async (t) => {
  const f = await fixture(t);
  const admin = await f.directory.login("alice", f.password, "admin");
  const headers = { cookie: `valimart_admin_local=${admin}`, origin: f.origin };
  const page = await fetch(f.origin + "/admin/settings/memory", { headers });
  assert.equal(page.status, 200);
  const dom = new JSDOM(await page.text());
  assert.equal(
    dom.window.document.querySelectorAll("[data-automatic-memory] input[type=checkbox]").length,
    7,
  );
  assert.equal(dom.window.document.querySelector('[name="decision"]').checked, true);
  assert.equal(
    dom.window.document.querySelector('[name="decisionDisableThinking"]').checked,
    true,
  );
  assert.equal(
    dom.window.document.querySelector('[name="maintenanceDisableThinking"]').checked,
    false,
  );
  assert.match(dom.window.document.body.textContent, /立即提炼与整理/);
  dom.window.close();
  const post = (data) =>
    fetch(f.origin + "/admin/settings/memory", {
      method: "POST",
      headers,
      body: new URLSearchParams({ mode: "automatic-memory", action: "save", ...data }),
      redirect: "manual",
    });
  assert.equal((await post({ recall: "on", record: "on", intervalHours: "4" })).status, 303);
  assert.equal(f.automation.settings().distill, false);
  assert.equal(f.automation.settings().intervalHours, 4);
  assert.equal((await post({ intervalHours: "0" })).status, 400);
  assert.equal(f.automation.settings().intervalHours, 4);
});
test("maintenance model picker saves exact chat ids, preserves an unavailable choice and rejects others", async (t) => {
  const directory = employeeDirectory(":memory:", "tenant");
  const password = "fixture-password-123";
  await directory.provision({
    employeeId: "alice",
    roleId: "ops",
    displayName: "Alice",
    password,
  });
  directory.setSetupStep("complete");
  const automation = createAutomaticMemory({
    file: ":memory:",
    tenantId: "tenant",
    memory: { recall: async () => ({ refused: true }) },
    worker: { record: async () => {}, distill: async () => {}, maintain: async () => {} },
    vaultFor: async () => "/fixture",
    principalFor: (id) => directory.employee(id),
    distill: async () => ({ decisions: [], preferences: [], corrections: [], lessons: [] }),
  });
  const catalogModels = [
    { id: "chat-a", name: "聊天甲", protocol: "chat-completions" },
    { id: "named-only", displayName: "仅展示名", protocol: "responses" },
    { id: "bare", protocol: "messages" },
    { id: "picture", name: "生图", protocol: "images" },
  ];
  let catalogState = "ready";
  let resolveLookup = () => {};
  let lookupStarted;
  const catalog = {
    entries: (view) => {
      assert.equal(view, "chat");
      if (catalogState === "down") return Promise.reject(new Error("upstream catalog down"));
      if (catalogState === "pending")
        return new Promise((resolve) => {
          resolveLookup = () => resolve({ models: catalogModels });
          lookupStarted();
        });
      return Promise.resolve({ models: catalogModels, default: "chat-a" });
    },
  };
  let handler;
  const server = createServer((req, res) => void handler(req, res));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  handler = portalHandler({
    origin,
    directory,
    catalog,
    memory: {},
    automaticMemory: automation,
    settingsAdmin: "alice",
  });
  t.after(async () => {
    resolveLookup?.();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await automation.close();
    directory.close();
  });
  const admin = await directory.login("alice", password, "admin");
  const headers = { cookie: `valimart_admin_local=${admin}`, origin };
  const load = async (name = "maintenanceModel") => {
    const response = await fetch(origin + "/admin/settings/memory", { headers });
    assert.equal(response.status, 200);
    const dom = new JSDOM(await response.text());
    const select = dom.window.document.querySelector(
      `[data-automatic-memory] select[name="${name}"]`,
    );
    const options = [...select.options].map((option) => ({
      value: option.value,
      text: option.textContent,
      selected: option.selected,
    }));
    dom.window.close();
    return options;
  };
  const post = (data) =>
    fetch(origin + "/admin/settings/memory", {
      method: "POST",
      headers,
      body: new URLSearchParams({
        mode: "automatic-memory",
        action: "save",
        intervalHours: "24",
        ...data,
      }),
      redirect: "manual",
    });
  const initial = await load();
  assert.deepEqual(
    initial.map(({ text }) => text),
    ["跟随默认聊天模型", "聊天甲", "仅展示名", "bare"],
  );
  assert.deepEqual(
    initial.map(({ value }) => value),
    ["", "chat-a", "named-only", "bare"],
  );
  assert.equal(initial[0].selected, true);
  assert.equal(automation.settings().decision, true);
  assert.equal((await post({ decisionControl: "1" })).status, 303);
  assert.equal(automation.settings().decision, false);
  assert.equal((await post({ recall: "on", record: "on" })).status, 303);
  assert.equal(automation.settings().decision, false);
  assert.equal((await post({ decisionControl: "1", decision: "on" })).status, 303);
  assert.equal(automation.settings().decision, true);
  assert.equal(automation.settings().maintenanceModelId, null);
  assert.equal((await post({ maintenanceModel: "" })).status, 303);
  assert.equal(automation.settings().maintenanceModelId, null);
  assert.equal((await post({ maintenanceModel: "chat-a" })).status, 303);
  assert.equal(automation.settings().maintenanceModelId, "chat-a");
  assert.equal((await load()).find((option) => option.selected).value, "chat-a");
  assert.equal((await post({ maintenanceModel: "missing" })).status, 400);
  assert.equal(automation.settings().maintenanceModelId, "chat-a");
  assert.equal((await post({ maintenanceModel: "picture" })).status, 400);
  assert.equal(automation.settings().maintenanceModelId, "chat-a");
  assert.equal((await post({ maintenanceModel: " chat-a" })).status, 400);
  catalogState = "down";
  const degraded = await load();
  assert.deepEqual(
    degraded.map(({ text }) => text),
    ["跟随默认聊天模型", "chat-a（当前不可用）"],
  );
  assert.equal(degraded.find((option) => option.selected).value, "chat-a");
  assert.equal((await post({ maintenanceModel: "chat-a" })).status, 303);
  assert.equal(automation.settings().maintenanceModelId, "chat-a");
  assert.equal((await post({ maintenanceModel: "named-only" })).status, 400);
  assert.equal(automation.settings().maintenanceModelId, "chat-a");
  assert.equal((await post({ maintenanceModel: "" })).status, 303);
  assert.equal(automation.settings().maintenanceModelId, null);
  catalogState = "ready";
  assert.equal(automation.settings().decisionModelId, null);
  assert.equal(automation.settings().decisionDisableThinking, true);
  assert.equal(automation.settings().maintenanceDisableThinking, false);
  assert.deepEqual(
    (await load("decisionModel")).map(({ text }) => text),
    ["跟随记忆提炼与整理模型", "聊天甲", "仅展示名", "bare"],
  );
  assert.equal((await post({ decisionModel: "named-only" })).status, 303);
  assert.equal(automation.settings().decisionModelId, "named-only");
  assert.equal((await load("decisionModel")).find((option) => option.selected).value, "named-only");
  assert.equal((await post({ decisionModel: "missing" })).status, 400);
  assert.equal((await post({ decisionModel: "picture" })).status, 400);
  assert.equal(automation.settings().decisionModelId, "named-only");
  assert.equal((await post({ thinkingControl: "1", maintenanceDisableThinking: "on" })).status, 303);
  assert.equal(automation.settings().decisionDisableThinking, false);
  assert.equal(automation.settings().maintenanceDisableThinking, true);
  assert.equal((await post({ recall: "on", record: "on" })).status, 303);
  assert.equal(automation.settings().decisionDisableThinking, false);
  assert.equal(automation.settings().maintenanceDisableThinking, true);
  assert.equal(
    (await post({ thinkingControl: "1", decisionDisableThinking: "on" })).status,
    303,
  );
  assert.equal(automation.settings().decisionDisableThinking, true);
  assert.equal(automation.settings().maintenanceDisableThinking, false);
  assert.equal((await post({ decisionModel: "" })).status, 303);
  assert.equal(automation.settings().decisionModelId, null);
  catalogState = "pending";
  const lookupPending = new Promise((resolve) => {
    lookupStarted = resolve;
  });
  const pending = post({ maintenanceModel: "bare" });
  await lookupPending;
  directory.logout(admin, "admin");
  resolveLookup();
  assert.equal((await pending).status, 401);
  assert.equal(automation.settings().maintenanceModelId, null);
});

// 使用真实 HTTP、管理员会话及 Python extras owner，只替换昂贵的下载/推理模块。
test("extras admin admission rejects anonymous, employee cookies, non-admin and cross-origin mutations", async (t) => {
  const f = await createMemoryAdminFixture();
  t.after(() => f.close());
  assert.equal((await f.get({ cookie: "" })).status, 303);
  for (const cookie of [
    "",
    `huilima_local=${f.staffToken}`,
    `valimart_admin_local=${f.peerToken}`,
  ]) {
    assert.equal((await f.post("install", {}, { cookie })).status, 403);
    assert.equal((await f.extras.status()).running, null);
  }
  for (const origin of ["", "null", "https://wrong.invalid"]) {
    for (const action of ["install", "settings", "cancel"])
      assert.equal((await f.post(action, {}, { origin })).status, 403);
    assert.equal((await f.extras.status()).running, null);
  }
  assert.equal((await f.get()).status, 200);
  f.directory.logout(f.adminToken, "admin");
  assert.equal((await f.get()).status, 303);
  assert.equal((await f.post("install")).status, 403);
});

test("extras unavailable features return safe 409; either model can save independently and restart once", async (t) => {
  const f = await createMemoryAdminFixture();
  t.after(() => f.close());
  const initial = await (await f.get()).text();
  assert.match(initial, /未安装/);
  const rejected = await f.post("settings", { semantic: "on" });
  assert.equal(rejected.status, 409);
  assert.match(await rejected.text(), /检索增强尚未就绪，请先安装对应依赖和模型/);
  assert.equal(f.restarts(), 0);
  for (const kind of ["semantic", "rerank"]) {
    if (kind === "rerank")
      await rm(join(f.root, "cache", "krouter", "models", "jina-embeddings-v2-base-zh-fp16"), {
        recursive: true,
      });
    await f.ready(kind);
    const dom = new JSDOM(await (await f.get()).text());
    assert.equal(
      dom.window.document.querySelector("[data-memory-extras] button[value=settings]").disabled,
      false,
    );
    dom.window.close();
    assert.equal((await f.post("settings", { [kind]: "on" })).status, 303);
    assert.equal((await f.extras.status())[kind].enabled, true);
    assert.equal(
      (await f.extras.status())[kind === "semantic" ? "rerank" : "semantic"].ready,
      false,
    );
  }
  assert.equal(f.restarts(), 2);
});

test("extras install busy/configure cannot report success during a real running Python task; cancel and status are localized", async (t) => {
  const f = await createMemoryAdminFixture();
  t.after(() => f.close());
  await f.ready("semantic");
  await f.block();
  const started = await f.post("install");
  assert.equal(started.status, 303);
  assert.match(started.headers.get("location"), /started/);
  await waitForMemoryState(f.extras, (state) => state.running?.stage === "dependency");
  const busy = await f.post("install");
  assert.equal(busy.status, 409);
  assert.equal(busy.headers.has("location"), false);
  assert.match(await busy.text(), /已有检索增强任务正在运行/);
  assert.equal((await f.post("rebuild")).status, 409);
  assert.equal((await f.post("settings", { semantic: "on" })).status, 409);
  assert.equal(f.restarts(), 0);
  const dom = new JSDOM(await (await f.get()).text());
  const section = dom.window.document.querySelector("[data-memory-extras]");
  assert.match(section.textContent, /安装 Python 依赖/);
  assert.equal(section.querySelector("progress").value, 5);
  for (const input of section.querySelectorAll(
    "input[type=checkbox],button[value=settings],button[value=install],button[value=rebuild]",
  ))
    assert.equal(input.disabled, true);
  assert.equal(section.querySelector("button[value=cancel]").disabled, false);
  dom.window.close();
  const cancelled = await f.post("cancel");
  assert.equal(cancelled.status, 303);
  assert.match(cancelled.headers.get("location"), /cancelled/);
  await waitForMemoryState(f.extras, (state) => !state.running);
  const html = await (await f.get()).text();
  assert.match(html, /任务已取消/);
  assert.ok(!html.includes("private-secret-upstream-path"));
});

test("extras download failures show fixed Chinese messages and successful fixture install enables both features", async (t) => {
  const f = await createMemoryAdminFixture();
  t.after(() => f.close());
  await f.fail();
  assert.equal((await f.post("install")).status, 303);
  await waitForMemoryState(f.extras, (state) => !state.running);
  const failed = await (await f.get()).text();
  assert.match(failed, /依赖安装失败/);
  assert.ok(!failed.includes("private-secret-upstream-path"));
  await rm(join(f.root, "download-failed"));
  assert.equal((await f.post("install")).status, 303);
  const completed = await waitForMemoryState(f.extras, (state) => !state.running);
  assert.equal(completed.semantic.enabled, true);
  assert.equal(completed.rerank.enabled, true);
  assert.equal(completed.error, null);
  assert.equal((await f.post("rebuild")).status, 303);
  await waitForMemoryState(f.extras, (state) => !state.running);
  assert.equal((await f.get()).status, 200);
  assert.equal((await f.post("unknown")).status, 400);
});
