import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { JSDOM } from "jsdom";
import { employeeDirectory } from "../employees.mjs";
import { portalHandler } from "../handler.mjs";
import { gatewayFixture } from "./fixture.mjs";
test(
  "employee HTTP → real KRouter: login, recalls, scoped writes and logout",
  { timeout: 45000 },
  async (t) => {
    const { origin, staff, close } = await gatewayFixture();
    t.after(close);
    let cookie = "";
    const req = (p, body, headers = {}) =>
      fetch(origin + p, {
        method: body ? "POST" : "GET",
        redirect: "manual",
        headers: { origin, cookie, ...headers },
        body: body ? new URLSearchParams(body) : undefined,
      });
    const loginPage = await (await req("/desk/")).text();
    assert.match(loginPage, /员工登录/);
    assert.match(loginPage, /autocomplete="current-password"/);
    // 已预置管理员但尚未完成首次配置，本机登录页保留向导入口。
    assert.match(loginPage, /href="\/admin\/"/);
    assert.equal((await req("/admin/")).headers.get("location"), "/admin/login");
    const signedOut = await req("/desk/session");
    assert.equal(signedOut.status, 401);
    assert.equal(await signedOut.text(), "");
    const memoryHealth = await req("/readyz/memory");
    assert.equal(memoryHealth.status, 200);
    assert.equal(await memoryHealth.text(), "ok");
    const data = { account: staff.employeeId, password: staff.password };
    assert.equal(
      (await req("/desk/login", data, { origin: "https://invalid.example" })).status,
      403,
    );
    assert.equal((await req("/desk/login", { ...data, password: "wrong" })).status, 401);
    const login = await req("/desk/login", data);
    assert.equal(login.status, 303);
    assert.match(login.headers.get("set-cookie"), /HttpOnly/);
    assert.match(login.headers.get("set-cookie"), /(?:^|; )Max-Age=86400(?:;|$)/);
    cookie = login.headers.get("set-cookie").split(";")[0];
    const session = await req("/desk/session");
    assert.equal(session.status, 204);
    assert.equal(await session.text(), "");
    assert.match(await (await req("/desk/")).text(), /演示员工/);
    const note = await req("/desk/note", {
      scope: "personal",
      text: "Private note from employee form",
    });
    assert.equal(note.status, 303);
    assert.equal(note.headers.get("location"), "/desk/?scope=personal&saved=1");
    assert.equal(
      (await req("/desk/note", { scope: "company", text: "deny", writableScopes: "company" }))
        .status,
      403,
    );
    const role = await req("/desk/recall", {
      scope: "role",
      text: "Seal the day from the log file",
    });
    assert.equal(role.status, 200);
    assert.match(await role.text(), /Seal the day from the log file/);
    const nobody = await req("/desk/recall", {
      scope: "personal",
      text: "Seal the day from the log file",
    });
    assert.match(await nobody.text(), /没有找到答案/);
    assert.equal((await req("/desk/recall", { scope: "other", text: "fail" })).status, 400);
    assert.equal((await req("/desk/logout", {})).status, 303);
    assert.equal((await req("/desk/session")).status, 401);
    assert.equal((await req("/desk/note", { scope: "personal", text: "replay" })).status, 401);
  },
);

async function handlerFixture(t, options) {
  let handler;
  const server = createServer((req, res) => handler(req, res)).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((done) => server.close(done)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  handler = portalHandler({ ...options, origin });
  return (path, data, headers) =>
    fetch(origin + path, {
      method: data ? "POST" : "GET",
      redirect: "manual",
      headers: { origin, ...headers },
      body: typeof data === "string" ? data : data && new URLSearchParams(data),
    });
}

test("shared MCP responses provide header maps for 5.0.14 without changing admin settings", async (t) => {
  const directory = employeeDirectory(":memory:", "shared-mcp");
  t.after(() => directory.close());
  const credentials = { account: "worker", password: crypto.randomUUID() };
  await directory.provision({ employeeId: credentials.account, displayName: "Worker", roleId: "staff", password: credentials.password });
  const request = await handlerFixture(t, { directory });
  const shared = {
    skills: [{ name: "test", content: "sample" }],
    mcpServers: [
      { name: "remote", type: "http", url: "https://example.test/mcp" },
      { name: "stream", type: "sse", url: "https://example.test/sse", headers: { "X-Mode": "test" } },
    ],
  };
  directory.saveShareConfig(shared);
  assert.equal((await request("/desk/share-config")).status, 401);
  const login = await request("/desk/login", credentials);
  assert.equal(login.status, 303);
  const cookie = login.headers.get("set-cookie").split(";", 1)[0];
  const response = await request("/desk/share-config", undefined, { cookie });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    skills: shared.skills,
    mcpServers: [{ ...shared.mcpServers[0], headers: {} }, shared.mcpServers[1]],
  });
  assert.deepEqual(directory.shareConfig(), shared);
});

test("employee activity renews the same cookie while polling and expired sessions do not", async (t) => {
  const hour = 3600_000;
  let now = Math.floor(Date.now() / 1000) * 1000;
  const directory = employeeDirectory(":memory:", "renewal", () => now);
  t.after(() => directory.close());
  const credentials = { account: "worker", password: "employee-renewal-fixture-password" };
  await directory.provision({
    employeeId: credentials.account,
    displayName: "员工甲",
    roleId: "staff",
    password: credentials.password,
  });
  const request = await handlerFixture(t, {
    directory,
    catalog: {
      entries: () => ({ models: [], default: null }),
      resolveRoute: () => ({ rawId: "test-model", endpoint: "fixture" }),
      forward: () => {
        // 原会话在上游返回首包前会过期，验证续期发生在请求准入时。
        now += 2 * hour;
        return new Response("data: [DONE]\n\n", {
          headers: { "Content-Type": "text/event-stream" },
        });
      },
    },
  });
  const signIn = async () => {
    const response = await request("/desk/login", credentials);
    assert.equal(response.status, 303);
    return response.headers.get("set-cookie").split(";", 1)[0];
  };
  const cookie = await signIn();
  const headers = { cookie, "X-Huilima-Session-Renewal": "1" };
  const chat = "/desk/model-api/v1/chat/completions";
  const prompt = JSON.stringify({ model: "test-model", stream: true });
  const inferenceHeaders = { ...headers, "Content-Type": "application/json" };
  now += 23 * hour;
  for (const [path, status] of [
    ["/desk/session", 204],
    ["/desk/me", 200],
    ["/desk/share-config", 200],
    ["/desk/model-api/v1/models", 200],
  ]) {
    const poll = await request(path, undefined, headers);
    assert.equal(poll.status, status);
    assert.equal(poll.headers.has("set-cookie"), false);
    await poll.text();
  }
  const legacy = await request("/desk/", undefined, { cookie });
  assert.equal(legacy.headers.has("set-cookie"), false);
  await legacy.text();
  const wrongOrigin = await request(chat, prompt, {
    ...inferenceHeaders,
    origin: "https://example.invalid",
  });
  assert.equal(wrongOrigin.status, 403);
  assert.equal(wrongOrigin.headers.has("set-cookie"), false);
  await wrongOrigin.text();

  const expected = now + 24 * hour;
  const response = await request(chat, prompt, inferenceHeaders);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "data: [DONE]\n\n");
  const renewed = response.headers.get("set-cookie");
  assert.equal(renewed.split(";", 1)[0], cookie);
  assert.ok(renewed.includes(`Expires=${new Date(expected).toUTCString()}`));
  assert.equal((await request("/desk/session", undefined, headers)).status, 204);

  now = expected - 1;
  assert.equal((await request("/desk/session", undefined, headers)).status, 204);
  now++;
  const expired = await request(chat, prompt, inferenceHeaders);
  assert.equal(expired.status, 401);
  assert.equal(expired.headers.has("set-cookie"), false);
  await expired.text();

  const next = { ...headers, cookie: await signIn() };
  now += hour;
  const companyPage = await request("/desk/", undefined, next);
  assert.equal(companyPage.status, 200);
  assert.equal(companyPage.headers.get("set-cookie").split(";", 1)[0], next.cookie);
  await companyPage.text();
  const logout = await request("/desk/logout", {}, next);
  assert.match(logout.headers.get("set-cookie"), /Max-Age=0/);
  const revoked = await request(chat, prompt, { ...inferenceHeaders, cookie: next.cookie });
  assert.equal(revoked.status, 401);
  assert.equal(revoked.headers.has("set-cookie"), false);
  await revoked.text();
});

test("employee portal keeps login and company services available without a memory service", async (t) => {
  const directory = employeeDirectory(":memory:", "example");
  const credentials = { account: "worker", password: "fixture-employee-password" };
  t.after(() => directory.close());
  await directory.provision({
    employeeId: credentials.account,
    roleId: "staff",
    displayName: "员工甲",
    password: credentials.password,
    writableScopes: ["personal"],
  });
  let ready;
  let setupAvailable = true;
  const request = await handlerFixture(t, {
    directory,
    settingsAdmin: "worker",
    localSetup: { available: () => setupAvailable },
    catalog: { ready: () => ready, entries: async () => ({ models: [], default: null }) },
  });
  for (const response of [
    await request("/desk/"),
    await request("/desk/login", { ...credentials, password: "wrong" }),
  ]) {
    const doc = new JSDOM(await response.text()).window.document;
    assert.deepEqual(
      [...doc.forms].map((form) => form.getAttribute("action")),
      ["/desk/login"],
    );
    const link = doc.querySelector('form[action="/desk/login"] + p a');
    assert.equal(link.textContent, "配置本机网关");
    assert.equal(link.getAttribute("href"), "/admin/");
    assert.equal(link.target, "_blank");
    assert.equal(link.rel, "noopener noreferrer");
  }
  setupAvailable = false;
  assert.match(await (await request("/desk/")).text(), /href="\/admin\/"/);
  directory.setSetupStep("complete");
  assert.doesNotMatch(await (await request("/desk/")).text(), /href="\/admin\/"/);
  assert.equal((await request("/desk/setup", {})).status, 404);
  const memory = await request("/readyz/memory");
  assert.equal(memory.status, 404);
  assert.equal(await memory.text(), "disabled");
  for (const [value, status, body] of [
    [undefined, 404, "disabled"],
    [false, 503, "unavailable"],
    [true, 200, "ok"],
  ]) {
    ready = value;
    const models = await request("/readyz/models");
    assert.equal(models.status, status);
    assert.equal(await models.text(), body);
  }
  const login = await request("/desk/login", credentials);
  assert.equal(login.status, 303);
  const cookie = login.headers.get("set-cookie").split(";", 1)[0];
  const doc = new JSDOM(await (await request("/desk/", undefined, { cookie })).text()).window
    .document;
  assert.equal(doc.querySelector("h1").textContent, "公司盘");
  assert.deepEqual(
    [...doc.forms].map((form) => form.getAttribute("action")),
    ["/desk/logout"],
  );
  assert.equal(doc.querySelector('a[href*="scope="]'), null);
  for (const path of ["/desk/models", "/desk/tasks", "/admin/"])
    assert.ok(doc.querySelector(`a[href="${path}"]`));
  // 生图与搜索已迁入对话，未接入记忆时也不应恢复旧工具页。旧书签仍需返回公司盘。
  assert.equal(doc.querySelector('a[href="/desk/tools"]'), null);
  const legacyTools = await request("/desk/tools", undefined, { cookie });
  assert.equal(legacyTools.status, 303);
  assert.equal(legacyTools.headers.get("location"), "/desk/");
  assert.equal((await request("/desk/models", undefined, { cookie })).status, 200);
  const modelApi = await request("/desk/model-api/v1/models", undefined, { cookie });
  assert.equal(modelApi.status, 200);
  assert.deepEqual(await modelApi.json(), {
    object: "list",
    data: [],
    default: null,
    status: "ready",
  });
  for (const path of ["/desk/recall", "/desk/note"]) {
    const data = { scope: "personal", text: "test" };
    assert.equal((await request(path, data)).status, 401);
    assert.equal(
      (await request(path, data, { cookie, origin: "https://other.invalid" })).status,
      403,
    );
    assert.equal((await request(path, data, { cookie })).status, 503);
  }
});

test("a managed origin keeps local setup out of the employee login", async () => {
  const handler = portalHandler({
    origin: "https://gateway.example",
    directory: { session: () => null },
    localSetup: { available: () => true },
  });
  const response = {
    writeHead(status) {
      this.status = status;
    },
    end(body) {
      this.body = body;
    },
  };
  await handler({ url: "/desk/", method: "GET", headers: { host: "gateway.example" } }, response);
  assert.equal(response.status, 200);
  assert.doesNotMatch(response.body, /href="\/admin\/"|name="code"/);
  await handler({ url: "/admin/", method: "GET", headers: { host: "127.0.0.1" } }, response);
  assert.equal(response.status, 400);
});

test("CPA pages keep admin and employee cookies, form destinations and subscription flows separate", async (t) => {
  const directory = employeeDirectory(":memory:", "example");
  t.after(() => directory.close());
  const account = "manager";
  const password = "portal-manager-fixture";
  await directory.provision({
    employeeId: account,
    roleId: "staff",
    displayName: "管理员",
    password,
  });
  const providerName = "/desk/settings/models & <名称>";
  const externalUrl = "https://auth.example.invalid/desk/settings/models?target=admin";
  const changes = [];
  const request = await handlerFixture(t, {
    directory,
    settingsAdmin: account,
    modelManagement: {
      list: async () => ({
        etag: "rev",
        providers: [
          { family: "openai-compatibility", index: 0, name: providerName, models: "test" },
        ],
      }),
      change: async (command, context) => {
        context.admit();
        changes.push(command);
      },
      oauth: {
        plugins: async () => ({}),
        start: async () => ({
          status: "ok",
          flow: "device",
          url: externalUrl,
          state: "local-test",
        }),
      },
      subscriptions: {
        list: async () => [
          { label: "Provider", fingerprint: "sample", ref: "123", canBindSiwc: true },
        ],
      },
    },
  });
  const authenticate = async (path) => {
    const response = await request(path, { account, password });
    assert.equal(response.status, 303);
    return response.headers.get("set-cookie").split(";", 1)[0];
  };
  const adminCookie = await authenticate("/admin/login");
  const deskCookie = await authenticate("/desk/login");
  const adminPath = "/admin/settings/models";
  const deskPath = "/desk/settings/models";
  const read = (path, cookie) => request(path, undefined, { cookie });
  const rejected = async (cookie) => {
    const page = await read(adminPath, cookie);
    assert.equal(page.status, 303);
    assert.equal(page.headers.get("location"), "/admin/");
    assert.equal((await request(adminPath, { action: "add" }, { cookie })).status, 403);
  };
  await rejected(adminCookie); // 首次配置尚未完成。
  directory.setSetupStep("complete");
  await rejected(deskCookie);
  const [adminName, adminToken] = adminCookie.split("=");
  const [deskName, deskToken] = deskCookie.split("=");
  await rejected(`${adminName}=${deskToken}`);
  assert.equal((await read(deskPath, `${deskName}=${adminToken}`)).status, 401);
  for (const [path, cookie] of [
    [adminPath, adminCookie],
    [deskPath, deskCookie],
  ]) {
    const response = await read(path, cookie);
    assert.equal(response.status, 200);
    const doc = new JSDOM(await response.text()).window.document;
    assert.deepEqual(
      [...doc.querySelectorAll("h1")].map((node) => node.textContent),
      ["模型管理"],
    );
    assert.equal(Boolean(doc.querySelector('form[action="/admin/logout"]')), path === adminPath);
    assert.equal(doc.querySelector("main summary").textContent, providerName);
    assert.ok(doc.querySelector(`main a[href="${path}/subscriptions"]`));
    const forms = doc.querySelectorAll("main form");
    assert.ok(forms.length >= 3);
    assert.ok([...forms].every((form) => form.getAttribute("action") === path));
    const command = { action: "remove", etag: "rev", family: "openai-compatibility", index: "0" };
    assert.equal(
      (await request(path, command, { cookie, origin: "https://other.invalid" })).status,
      403,
    );
    const saved = await request(path, command, { cookie });
    assert.equal(saved.status, 303);
    assert.equal(saved.headers.get("location"), `${path}?saved=1`);
  }
  assert.equal(changes.length, 2);
  const subscriptions = `${adminPath}/subscriptions`;
  const started = await request(
    subscriptions,
    { action: "start", provider: "xai" },
    { cookie: adminCookie },
  );
  assert.equal(started.status, 303);
  assert.equal(started.headers.get("location"), subscriptions);
  const active = new JSDOM(await (await read(subscriptions, adminCookie)).text()).window.document;
  assert.deepEqual(
    [...active.querySelectorAll("h1")].map((node) => node.textContent),
    ["订阅授权"],
  );
  assert.ok(active.querySelector('form[action="/admin/logout"]'));
  assert.ok(
    [...active.querySelectorAll("main form")].every(
      (form) => form.getAttribute("action") === subscriptions,
    ),
  );
  const open = active.querySelector('main a[target="_blank"]').getAttribute("href");
  assert.ok(open.startsWith(`${subscriptions}/open?flow=`));
  const redirect = await read(open, adminCookie);
  assert.equal(redirect.headers.get("location"), externalUrl);
  assert.equal(redirect.headers.get("referrer-policy"), "no-referrer");
  const deskOpen = `${deskPath}/subscriptions/open${new URL(open, "https://gateway.example").search}`;
  assert.equal((await read(deskOpen, deskCookie)).status, 404);
  assert.equal((await request("/admin/logout", {}, { cookie: adminCookie })).status, 303);
  await rejected(adminCookie);
  assert.equal((await read(deskPath, deskCookie)).status, 200);
});
