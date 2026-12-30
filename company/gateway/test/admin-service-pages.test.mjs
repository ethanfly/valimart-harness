import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StatementSync } from "node:sqlite";
import test from "node:test";
import { JSDOM } from "jsdom";
import { request as httpRequest } from "node:http";
import { employeeDirectory } from "../employees.mjs";
import { modelRegistry } from "../models.mjs";
import { startGateway } from "../server.mjs";

async function fixture(t, setupStep = "complete") {
  const home = await mkdtemp(join(tmpdir(), "gateway-services-"));
  const account = "manager",
    password = randomBytes(20).toString("hex");
  const directory = employeeDirectory(join(home, "employees.sqlite"), "service-tests");
  await directory.provision({
    employeeId: account,
    roleId: "ops",
    displayName: "管理员",
    password,
  });
  directory.setSetupStep(setupStep);
  const registry = modelRegistry(directory.db, "service-tests");
  registry.putEndpoint({
    endpoint: "https://models.invalid",
    protocols: ["responses"],
    apiKey: "fixture-secret-not-in-html",
    models: ["demo"],
  });
  registry.setEndpointEnabled("https://models.invalid", false);
  directory.saveZentaoConfig({ base: "https://tasks.invalid/api.php/v1", webRequestType: "GET" });
  const gateway = await startGateway({
    home,
    tenantId: "service-tests",
    settingsAdmin: account,
    port: 0,
  });
  t.after(async () => {
    await gateway.close();
    directory.close();
    await rm(home, { recursive: true, force: true, maxRetries: 3 });
  });
  const request = (path, data, cookie = "", origin = gateway.origin) =>
    fetch(gateway.origin + path, {
      method: data ? "POST" : "GET",
      redirect: "manual",
      headers: { origin, cookie },
      ...(data ? { body: new URLSearchParams(data) } : {}),
    });
  const response = await request("/admin/login", { account, password });
  const cookie = response.headers.get("set-cookie").split(";", 1)[0];
  return { request, cookie, registry, directory, origin: gateway.origin };
}

test("admin services have independent menus and scoped pages, not a monolithic form", async (t) => {
  const { request, cookie } = await fixture(t);
  assert.equal(
    (await request("/admin/settings", undefined, cookie)).headers.get("location"),
    "/admin/settings/endpoints",
  );
  const pages = [
    ["endpoints", "模型服务"],
    ["memory", "工作记忆"],
    ["tasks", "禅道任务"],
    ["skills", "共享技能"],
    ["mcp", "MCP 服务器"],
  ];
  for (const [slug, title] of pages) {
    const response = await request(`/admin/settings/${slug}`, undefined, cookie);
    assert.equal(response.status, 200);
    const html = await response.text();
    const doc = new JSDOM(html).window.document;
    assert.equal(doc.querySelector("h1").textContent, title);
    assert.equal(
      doc.querySelector('nav [aria-current="page"]').getAttribute("href"),
      `/admin/settings/${slug}`,
    );
    assert.equal(doc.querySelectorAll('nav a[href^="/admin/settings/"]').length, 5);
    assert.ok(!html.includes("fixture-secret-not-in-html"));
    if (slug !== "endpoints") assert.equal(doc.querySelector('[name="apiKey"]'), null);
    if (slug !== "tasks") assert.equal(doc.querySelector('[name="base"]'), null);
    if (slug === "tasks")
      assert.equal(doc.querySelector('[name="base"]').value, "https://tasks.invalid/api.php/v1");
    if (slug === "tasks") {
      assert.equal(doc.querySelector('[name="dbPassword"]').type, "password");
      assert.equal(doc.querySelector('[name="dbPassword"]').value, "");
      assert.ok(doc.querySelector('.task-field-grid [name="dbHost"]'));
      assert.equal(doc.querySelector('[name="dbMappings"]'), null);
      assert.equal(doc.querySelector('.task-advanced').open, false);
      assert.equal(doc.querySelector('[name="dbTls"]').checked, false);
      assert.equal(doc.querySelector('[name="dbFinish"]').checked, false);
    }
    if (slug === "endpoints") assert.equal(doc.querySelector('[name="apiKey"]').type, "password");
  }
});

test("admin pages read only the endpoint count or one tenant snapshot for the rendered forms", async (t) => {
  const { request, cookie, directory, registry } = await fixture(t, "review");
  const foreign = modelRegistry(directory.db, "other-tenant");
  foreign.putEndpoint({ endpoint: "https://other.invalid", protocols: ["responses"] });
  for (let index = 0; index < 5; index++) {
    const endpoint = `https://endpoint-${index}.invalid`;
    registry.putEndpoint({ endpoint, protocols: ["responses"], models: ["demo"] });
    registry.setEndpointEnabled(endpoint, false);
  }
  const entries = registry.listEndpoints();
  const snapshots = entries.map(({ endpoint }) => registry.getEndpointSnapshot(endpoint));

  // 只记录当前隔离进程的端点查询种类，避免把参数、密钥或员工数据带入测试输出。
  const reads = [];
  for (const method of ["get", "all", "iterate"]) {
    const original = StatementSync.prototype[method];
    t.mock.method(StatementSync.prototype, method, function (...args) {
      const sql = this.sourceSQL;
      if (/\bFROM model_endpoints\b/i.test(sql)) {
        reads.push(
          /count\(/i.test(sql) ? "count" : /\brevision\b/i.test(sql) ? "snapshot" : "list",
        );
      }
      return original.apply(this, args);
    });
  }
  const open = async (path) => {
    reads.length = 0;
    const response = await request(path, undefined, cookie);
    assert.equal(response.status, 200);
    return new JSDOM(await response.text()).window.document;
  };
  // 核对步骤可返回服务页，普通表单只读配置，确认页需要同一版本的快照。
  await open("/admin/setup/services");
  assert.deepEqual(reads, ["list"]);
  const review = await open("/admin/setup/review");
  assert.deepEqual(reads, ["snapshot"]);
  assert.equal(review.querySelectorAll(".entries li").length, snapshots.length);
  directory.setSetupStep("complete");

  const overview = await open("/admin/");
  assert.deepEqual(reads, ["count"]);
  assert.match(overview.querySelector("main").textContent, /6 个/);
  for (const path of ["employees", "settings/skills", "settings/mcp", "settings/tasks"]) {
    await open(`/admin/${path}`);
    assert.deepEqual(reads, [], path);
  }

  const models = await open("/admin/settings/endpoints");
  // 模型目录冷启动可以单独读一次普通列表，管理表单的配置与版本必须一次读完。
  assert.deepEqual(
    reads.filter((kind) => kind !== "list"),
    ["snapshot"],
  );
  assert.ok(reads.length <= 2);
  const cards = [...models.querySelectorAll("[data-model-management]")];
  assert.equal(cards.length, snapshots.length);
  for (const [index, card] of cards.entries()) {
    assert.equal(card.dataset.endpoint, snapshots[index].entry.endpoint);
    assert.equal(card.querySelector('[name="revision"]').value, snapshots[index].revision);
  }
  assert.deepEqual(registry.listEndpointSnapshots(), snapshots);
  assert.equal(
    entries.some((entry) => "revision" in entry),
    false,
  );
});

test("an invalid database connection preserves the active REST configuration", async (t) => {
  const { request, cookie, directory } = await fixture(t);
  const url = "/admin/settings/tasks";
  const credentials = randomBytes(24).toString("hex");
  const data = {
    mode: "zentao-database", dbHost: "::ffff:127.0.0.1", dbPort: "1", dbName: "fixture",
    dbPrefix: "zt_", dbUser: "fixture", dbPassword: credentials, dbMappings: "manager=manager",
  };
  assert.equal((await request(url, data)).status, 403);
  assert.equal((await request(url, data, cookie, "https://foreign.invalid")).status, 403);
  const invalid = await request(url, data, cookie);
  assert.equal(invalid.status, 502);
  assert.equal((await invalid.text()).includes(credentials), false);
  const tlsWithIp = await request(url, { ...data, dbTls: "on" }, cookie);
  assert.equal(tlsWithIp.status, 400);
  assert.match(await tlsWithIp.text(), /DNS 主机名/);
  assert.deepEqual({ ...directory.zentaoConfig() }, { base: "https://tasks.invalid/api.php/v1", webRequestType: "GET" });
});

test("employee editing preserves identity and permissions; password reset revokes both session audiences", async (t) => {
  const { request, cookie, directory } = await fixture(t);
  const account = "staff-profile";
  const previous = randomBytes(24).toString("hex");
  const replacement = randomBytes(24).toString("hex");
  await directory.provision({ employeeId: account, roleId: "original", displayName: "原标题", password: previous, writableScopes: ["role"] });
  const employeeSession = await directory.login(account, previous);
  const adminSession = await directory.login(account, previous, "admin");
  const path = `/admin/employees?after=older&edit=${account}`;
  const revision = directory.profile(account).revision;
  const profile = { action: "profile", roleId: "design", displayName: " 新名称 ", revision, employeeId: "manager", writableScopes: "company" };
  assert.equal((await request(path, profile)).status, 403);
  assert.equal((await request(path, profile, cookie, "https://other.invalid")).status, 403);
  const saved = await request(path, profile, cookie);
  assert.equal(saved.status, 303);
  assert.equal(saved.headers.get("location"), "/admin/employees?after=older&updated=profile");
  assert.equal((await request(path, { ...profile, roleId: "stale" }, cookie)).status, 409);
  assert.deepEqual(directory.session(employeeSession), {
    tenantId: "service-tests", employeeId: account, roleId: "design", displayName: "新名称", writableScopes: ["role"],
  });
  const reset = { action: "reset", newPassword: replacement, confirm: replacement };
  const mismatch = await request(path, { ...reset, confirm: previous }, cookie);
  assert.equal(mismatch.status, 400);
  assert.doesNotMatch(await mismatch.text(), new RegExp(`${replacement}|${previous}`));
  assert.ok(directory.session(employeeSession));
  assert.equal((await request(path, reset, cookie)).status, 303);
  assert.equal(directory.session(employeeSession), null);
  assert.equal(directory.session(adminSession, "admin"), null);
  assert.equal(await directory.login(account, previous), null);
  assert.ok(await directory.login(account, replacement));
  const active = await directory.login(account, replacement);
  const remove = { action: "delete", confirmEmployee: account };
  assert.equal((await request(path, { ...remove, confirmEmployee: "manager" }, cookie)).status, 400);
  assert.equal((await request("/admin/employees?edit=manager", { ...remove, confirmEmployee: "manager" }, cookie)).status, 403);
  assert.equal((await request(path, remove, cookie)).status, 303);
  assert.equal((await request(path, remove, cookie)).status, 303);
  assert.equal(directory.session(active), null);
  assert.equal(await directory.login(account, replacement), null);
  assert.equal(directory.profile(account), null);
  assert.equal((await request("/admin/employees", { employeeId: account, roleId: "design", displayName: "other", password: replacement }, cookie)).status, 409);
  const self = await request("/admin/employees?edit=manager", reset, cookie);
  assert.equal(self.headers.get("location"), "/admin/login?reset=1");
  assert.match(self.headers.get("set-cookie"), /Max-Age=0/);
  assert.equal((await request(path, profile, cookie)).status, 403);
  assert.equal((await request("/admin/login", { account: "manager", password: replacement })).status, 303);
});

test("service POSTs preserve hidden credentials and reject wrong service or foreign Origin", async (t) => {
  const { request, cookie, registry } = await fixture(t);
  const data = {
    mode: "model",
    action: "save-endpoint",
    endpoint: "https://models.invalid",
    "protocol-responses": "on",
    apiKey: "",
    models: "demo",
  };
  assert.equal((await request("/admin/settings/endpoints", data)).status, 403);
  assert.equal(
    (await request("/admin/settings/endpoints", data, cookie, "https://foreign.invalid")).status,
    403,
  );
  assert.equal((await request("/admin/settings/memory", data, cookie)).status, 400);
  assert.equal((await request("/admin/settings/tasks", data, cookie)).status, 400);
  const saved = await request("/admin/settings/endpoints", data, cookie);
  assert.equal(saved.status, 303);
  assert.equal(saved.headers.get("location"), "/admin/settings/endpoints?saved=1");
  assert.equal(registry.getEndpoint("https://models.invalid").apiKey, "fixture-secret-not-in-html");
  assert.equal(
    (await request("/admin/settings/endpoints", { ...data, clearApiKey: "on" }, cookie)).status,
    303,
  );
  assert.equal(registry.getEndpoint("https://models.invalid").apiKey, "");
});

test("the endpoint WebSocket checkbox uses the saved base URL and requires Responses", async (t) => {
  const { request, cookie, registry } = await fixture(t);
  const path = "/admin/settings/endpoints";
  const endpoint = "https://models.invalid";
  const original = registry.getEndpoint(endpoint);
  const fields = { mode: "model", action: "save-endpoint", endpoint, "protocol-responses": "on" };
  const checkbox = async () => {
    const page = new JSDOM(await (await request(path, undefined, cookie)).text()).window.document;
    assert.equal(page.querySelector('.add-resource [name="supportsWebSocket"]').checked, false);
    return page.querySelector('.connection-settings [name="supportsWebSocket"]').checked;
  };
  assert.equal(await checkbox(), false);
  const invalid = { ...fields, supportsWebSocket: "on", "protocol-responses": "", "protocol-messages": "on" };
  assert.equal((await request(path, invalid, cookie)).status, 400);
  assert.deepEqual(registry.getEndpoint(endpoint), original);
  assert.equal((await request(path, { ...fields, supportsWebSocket: "on" }, cookie)).status, 303);
  assert.equal(await checkbox(), true);
  assert.deepEqual(registry.getEndpoint(endpoint), { ...original, supportsWebSocket: true });
  assert.equal((await request(path, fields, cookie)).status, 303);
  assert.equal(await checkbox(), false);
  assert.deepEqual(registry.getEndpoint(endpoint), original);
});

test("per-model form validates reasoning, persists token bounds and preserves options on endpoint edits", async (t) => {
  const { request, cookie, registry } = await fixture(t);
  const options = {
    mode: "model",
    action: "save-model-options",
    endpoint: "https://models.invalid",
    rawId: "demo",
    contextWindow: "131072",
    maxOutputTokens: "16384",
    reasoningLevel: "high",
    defaultReasoningLevel: "high",
  };
  const currentOptions = (patch = {}) => ({
    ...options,
    revision: registry.getEndpointSnapshot(options.endpoint).revision,
    ...patch,
  });
  assert.equal((await request("/admin/settings/endpoints", currentOptions({ supportsImage: "true" }), cookie)).status, 303);
  let saved = registry.getEndpoint(options.endpoint);
  assert.deepEqual(saved.modelOptions.demo, {
    contextWindow: 131072,
    maxOutputTokens: 16384,
    reasoningLevels: ["default", "high"],
    defaultReasoningLevel: "high",
    supportsImage: true,
  });
  for (const invalid of [
    { contextWindow: "1.5" },
    { maxOutputTokens: "131073" },
    { defaultReasoningLevel: "low" },
    { supportsImage: "yes" },
    { endpoint: "invalid" },
  ]) {
    const before = registry.getEndpointSnapshot(options.endpoint);
    assert.equal(
      (await request("/admin/settings/endpoints", currentOptions(invalid), cookie)).status,
      400,
    );
    assert.deepEqual(registry.getEndpointSnapshot(options.endpoint), before);
  }
  assert.equal(
    (
      await request(
        "/admin/settings/endpoints",
        {
          mode: "model",
          action: "save-endpoint",
          endpoint: options.endpoint,
          "protocol-responses": "on",
          "protocol-images": "on",
          apiKey: "",
          models: "demo",
        },
        cookie,
      )
    ).status,
    303,
  );
  saved = registry.getEndpoint(options.endpoint);
  assert.equal(saved.modelOptions.demo.contextWindow, 131072);
  assert.equal(saved.modelOptions.demo.supportsImage, true);
  assert.equal(saved.apiKey, "fixture-secret-not-in-html");
  // 修改旧版表单的容量时，服务端仍保留已有识图配置。
  assert.equal(
    (await request("/admin/settings/endpoints", currentOptions({ contextWindow: "65536" }), cookie)).status,
    303,
  );
  assert.equal(registry.getEndpoint(options.endpoint).modelOptions.demo.supportsImage, true);
  const staleClear = currentOptions({ supportsImage: "false" });
  const setUse = (modelUse) => request("/admin/settings/endpoints", currentOptions({ modelUse }), cookie);
  assert.equal((await setUse("image")).status, 303);
  assert.equal(registry.getEndpoint(options.endpoint).modelOptions.demo.imageOnly, true);
  assert.equal(registry.getEndpoint(options.endpoint).modelOptions.demo.supportsImage, true);
  assert.equal((await request("/admin/settings/endpoints", staleClear, cookie)).status, 409);
  assert.equal((await setUse("inherit")).status, 303);
  assert.equal(registry.getEndpoint(options.endpoint).modelOptions.demo.imageOnly, undefined);
  assert.equal(registry.getEndpoint(options.endpoint).modelOptions.demo.supportsImage, true);
  assert.equal(
    (await request("/admin/settings/endpoints", currentOptions({ supportsImage: "false" }), cookie)).status,
    303,
  );
  assert.equal(registry.getEndpoint(options.endpoint).modelOptions.demo.supportsImage, false);
});

test("share forms use bounded larger bodies and revision guards; CSP scripts stay admin-only", async (t) => {
  const { request, cookie, directory, origin } = await fixture(t);
  const initial = await request("/admin/settings/skills", undefined, cookie);
  assert.match(initial.headers.get("content-security-policy"), /script-src 'self'/);
  const doc = new JSDOM(await initial.text()).window.document;
  assert.equal(doc.querySelectorAll('script[src="/admin/share-management.js"]').length, 1);
  const revision = doc.querySelector('[name="revision"]').value;
  const data = {
    action: "upsert",
    revision,
    originalName: "",
    name: "large-skill",
    content: "工作知识".repeat(4000),
  };
  assert.equal((await request("/admin/settings/skills", data, cookie)).status, 303);
  assert.equal(directory.shareConfig().skills[0].content.length, 16000);
  assert.equal(
    (await request("/admin/settings/skills", { ...data, content: "stale overwrite" }, cookie))
      .status,
    409,
  );
  assert.equal(directory.shareConfig().skills[0].content.length, 16000);
  assert.doesNotMatch(
    (await request("/desk/")).headers.get("content-security-policy"),
    /script-src/,
  );
  assert.equal(
    (await request("/admin/share-management.js")).headers.get("content-type"),
    "text/javascript; charset=utf-8",
  );
  // 只发送超限 Content-Length，验证立即拒绝，不让客户端全量上传与 close 响应产生竞态。
  const oversized = (path, length) =>
    new Promise((resolve, reject) => {
      const req = httpRequest(
        origin + path,
        {
          method: "POST",
          headers: {
            origin,
            cookie,
            "content-type": "application/x-www-form-urlencoded",
            "content-length": String(length),
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      );
      req.on("error", reject);
      req.end();
    });
  assert.equal(await oversized("/admin/login", 40000), 413);
  assert.equal(await oversized("/admin/settings/skills", 3 * 1024 * 1024 + 1), 413);
});

test("header forms preserve omitted/blank secrets, replace supplied headers and explicitly clear", async (t) => {
  const { request, cookie, registry } = await fixture(t);
  const endpoint = "https://models.invalid";
  const saved = { "X-Fixture-Secret": "saved-private-header" };
  registry.putEndpoint({ ...registry.getEndpoint(endpoint), headers: saved });
  const fields = { mode: "model", action: "save-endpoint", endpoint, "protocol-responses": "on" };
  for (const [patch, expected] of [
    [{}, saved],
    [{ headers: "  " }, saved],
    [{ headers: "X-Replacement: replacement" }, { "X-Replacement": "replacement" }],
    [{ clearHeaders: "on", headers: "ignored-invalid-header" }, {}],
  ]) {
    assert.equal(
      (await request("/admin/settings/endpoints", { ...fields, ...patch }, cookie)).status,
      303,
    );
    assert.deepEqual(registry.getEndpoint(endpoint).headers, expected);
  }
});
