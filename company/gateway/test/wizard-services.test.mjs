import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { JSDOM } from "jsdom";
import { defaultModelStore } from "../default-model.mjs";
import { employeeDirectory } from "../employees.mjs";
import { modelRegistry } from "../models.mjs";
import { startGateway } from "../server.mjs";

const services = "/admin/setup/services";
const review = "/admin/setup/review";
const finish = "/admin/setup/finish";
const deployed = "https://deployed.invalid";
const first = "https://first.invalid/api/v1";
const corrected = "https://corrected.invalid";
const settings = (endpoint, protocol) => ({
  intent: "continue",
  endpoint,
  [`protocol-${protocol}`]: "on",
});
const revisionOf = (doc) => {
  const revision = doc.querySelector(
    'form[action="/admin/setup/finish"] input[name="revision"]',
  ).value;
  assert.match(revision, /^[a-f\d]{64}$/);
  return revision;
};
async function page(response, status = 200) {
  assert.equal(response.status, status);
  return JSDOM.fragment(await response.text());
}

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), "gateway-wizard-"));
  const tenantId = "company",
    account = "manager",
    password = randomBytes(18).toString("hex");
  const directory = employeeDirectory(join(home, "employees.sqlite"), tenantId);
  let gateway;
  t.after(async () => {
    await gateway?.close();
    directory.close();
    await rm(home, { recursive: true, force: true, maxRetries: 3 });
  });
  await directory.provision({ employeeId: account, roleId: "ops", displayName: "运维", password });
  const registry = modelRegistry(directory.db, tenantId);
  const defaults = defaultModelStore(directory.db, tenantId);
  registry.importCpaEndpoint(deployed);
  registry.setEndpointEnabled(deployed, false);
  defaults.set("company-default");
  directory.setTaskChannel("zentao");
  directory.setSetupStep("review"); // 已有的向导进度没有记录原登记者。
  const restart = async () => {
    await gateway?.close();
    gateway = await startGateway({
      home,
      tenantId,
      settingsAdmin: account,
      port: 0,
      zentaoBase: "https://tasks.invalid/api.php/v1",
    });
  };
  await restart();
  const request = (path, data, cookie = "") =>
    fetch(gateway.origin + path, {
      method: data ? "POST" : "GET",
      redirect: "manual",
      headers: { origin: gateway.origin, cookie },
      body: data && new URLSearchParams(data),
    });
  const login = async (path) => {
    const response = await request(path, { account, password });
    assert.equal(response.status, 303);
    return response.headers.get("set-cookie").split(";", 1)[0];
  };
  const adminCookie = await login("/admin/login"),
    employeeCookie = await login("/desk/login");
  return {
    registry,
    defaults,
    directory,
    restart,
    admin: (path, data) => request(path, data, adminCookie),
    legacy: (data) => request("/desk/settings", data, employeeCookie),
  };
}

test("back, edit, clear and skip own exactly one newly registered endpoint across restart", async (t) => {
  const { registry, defaults, directory, restart, admin, legacy } = await fixture(t);
  const original = registry.getEndpoint(deployed);
  const editor = async () => {
    const document = await page(await admin(services));
    return document.querySelector('form[action="/admin/setup/services"]');
  };
  const save = async (data, status = 303) =>
    assert.equal((await admin(services, data)).status, status);
  assert.equal((await editor()).elements.endpoint.value, "");
  await save(settings(deployed, "images"), 409);
  assert.deepEqual(registry.getEndpoint(deployed), original);
  await save(settings(first, "messages"));
  await restart();
  const back = await editor();
  assert.equal(back.elements.endpoint.value, first);
  assert.ok(back.elements["protocol-messages"].checked);
  await save({ intent: "continue", endpoint: corrected, channel: "off" }, 400);
  assert.equal(directory.taskChannel(), "zentao");
  assert.equal((await editor()).elements.endpoint.value, first);
  assert.equal(registry.getEndpoint(corrected), undefined);
  await save({ ...settings(corrected, "responses"), supportsWebSocket: "on" });
  await restart();
  assert.equal((await editor()).elements.supportsWebSocket.checked, true);
  await save(settings(corrected, "responses"));
  assert.equal((await editor()).elements.supportsWebSocket.checked, false);
  assert.deepEqual(
    registry.listEndpoints().map((row) => row.endpoint),
    [corrected, deployed],
  );
  await save(settings(corrected, "messages"));
  assert.deepEqual(registry.getEndpoint(corrected).protocols, ["messages"]);
  await save({ intent: "continue", endpoint: "" });
  assert.deepEqual(registry.listEndpoints(), [original]);
  await save(settings(corrected, "responses"));
  await save({ intent: "skip", endpoint: deployed, channel: "off" });
  assert.deepEqual(registry.listEndpoints(), [original]);
  assert.equal(defaults.get(), "company-default");
  assert.equal(directory.taskChannel(), "zentao");
  await save(settings(corrected, "responses"));
  const legacyEndpoint = { mode: "model", endpoint: corrected };
  assert.equal((await legacy({ ...legacyEndpoint, action: "delete-endpoint" })).status, 303);
  assert.equal(
    (await legacy({ ...legacyEndpoint, action: "save-endpoint", "protocol-images": "on" })).status,
    303,
  );
  await restart();
  assert.equal((await editor()).elements.endpoint.value, "");
  await save({ intent: "skip" });
  assert.deepEqual(registry.getEndpoint(corrected).protocols, ["images"]);
  assert.deepEqual(registry.getEndpoint(deployed), original);
});

test("finishing checks the displayed configuration, including legacy writes, and returns an updated review", async (t) => {
  const { admin, legacy, directory, restart } = await fixture(t);
  const fact = (document, label) =>
    [...document.querySelectorAll(".facts dt")].find((term) => term.textContent === label)
      ?.nextElementSibling.textContent;
  const deployedRow = (document) =>
    [...document.querySelectorAll(".entries li")].find(
      (row) => row.querySelector("code").textContent === deployed,
    );
  const original = await page(await admin(review));
  assert.equal(fact(original, "默认对话模型"), "company-default");
  assert.equal(deployedRow(original).querySelector(".state").textContent, "已停用");
  let revision = revisionOf(original);
  const missing = await page(await admin(finish, {}), 409);
  assert.equal(revisionOf(missing), revision);
  async function reviewAfter(edit) {
    assert.equal((await edit).status, 303);
    const current = await page(await admin(finish, { revision }), 409);
    assert.match(current.querySelector('[role="alert"]').textContent, /重新核对/);
    const next = revisionOf(current);
    assert.notEqual(next, revision);
    revision = next;
    assert.equal(directory.setupStep(), "review");
    return current;
  }
  const edited = await reviewAfter(
    admin(services, { ...settings(first, "responses"), channel: "off" }),
  );
  assert.equal(fact(edited, "任务渠道"), "已关闭");
  const model = { mode: "model", endpoint: deployed };
  const enabled = await reviewAfter(legacy({ ...model, action: "toggle-endpoint", enabled: "1" }));
  assert.equal(deployedRow(enabled).querySelector(".state").textContent, "已启用");
  const protocols = await reviewAfter(
    legacy({ ...model, action: "save-endpoint", "protocol-images": "on" }),
  );
  assert.equal(deployedRow(protocols).querySelector("small").textContent, "images");
  const channel = await reviewAfter(legacy({ mode: "channel", channel: "zentao" }));
  assert.equal(fact(channel, "任务渠道"), "禅道");
  const cleared = await reviewAfter(legacy({ mode: "model", action: "clear-default" }));
  assert.equal(fact(cleared, "默认对话模型"), undefined);
  await restart();
  assert.equal(revisionOf(await page(await admin(review))), revision);
  assert.equal((await admin(finish, { revision })).headers.get("location"), "/admin/");
  assert.equal((await admin(finish, { revision })).status, 409);
  assert.equal((await admin(services, { intent: "skip" })).status, 409);
  assert.equal((await admin(review)).headers.get("location"), "/admin/");
  assert.equal(directory.setupStep(), "complete");
});
