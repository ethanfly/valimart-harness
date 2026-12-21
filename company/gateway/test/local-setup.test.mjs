import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { employeeDirectory } from "../employees.mjs";
import { startGateway } from "../server.mjs";

const secret = () => randomBytes(18).toString("hex");
const cookieOf = (response) => response.headers.get("set-cookie").split(";", 1)[0];

async function service(t, settingsAdmin, seed) {
  const home = await mkdtemp(join(tmpdir(), "valimart-onboarding-"));
  let gateway;
  const start = async () => {
    await gateway?.close();
    gateway = await startGateway({ home, tenantId: "local", settingsAdmin, port: 0 });
  };
  t.after(async () => {
    await gateway?.close();
    await rm(home, { recursive: true, force: true, maxRetries: 3 });
  });
  if (seed) {
    const directory = employeeDirectory(join(home, "employees.sqlite"), "local");
    try {
      await seed(directory);
    } finally {
      directory.close();
    }
  }
  await start();
  return {
    home,
    restart: start,
    get: (path, cookie = "") =>
      fetch(gateway.origin + path, { redirect: "manual", headers: { cookie } }),
    post: (path, data = {}, cookie = "", origin = gateway.origin) =>
      fetch(gateway.origin + path, {
        method: "POST",
        redirect: "manual",
        headers: { origin, cookie },
        body: new URLSearchParams(data),
      }),
  };
}

test("an empty gateway guides one operator through setup; restart retains progress and separates administrator and employee sessions", async (t) => {
  const { get, post, home, restart } = await service(t, "admin");
  assert.equal((await get("/healthz")).status, 200);
  assert.equal((await get("/")).headers.get("location"), "/admin/");
  assert.equal((await get("/desk/session")).status, 401);
  assert.equal((await get("/readyz/memory")).status, 503);
  const employeeLanding = await (await get("/desk/")).text();
  assert.doesNotMatch(employeeLanding, /name="code"/);
  assert.match(employeeLanding, /href="\/admin\/"/);
  // 免初始化码（specs/huilima/employee-gateway.md）：不生成 setup-code.txt，表单无 code 输入。
  const codeFile = join(home, "setup-code.txt");
  await assert.rejects(readFile(codeFile), { code: "ENOENT" });
  const firstPage = await get("/admin/setup/account");
  const firstHtml = await firstPage.text();
  assert.match(firstHtml, /action="\/admin\/setup\/account"/);
  assert.doesNotMatch(firstHtml, /name="code"/);
  const password = secret();
  const form = { password, confirm: password };
  assert.equal((await post("/admin/setup/account", form, "", "https://other.invalid")).status, 403);
  assert.equal((await post("/admin/setup/account", { ...form, confirm: "different" })).status, 400);
  await restart();
  const contenders = [password, secret()];
  const creation = await Promise.all(
    contenders.map((candidate) =>
      post("/admin/setup/account", { password: candidate, confirm: candidate }),
    ),
  );
  assert.equal(creation.filter((response) => response.status === 303).length, 1);
  const winner = creation.findIndex((response) => response.status === 303);
  const controlCookie = cookieOf(creation[winner]);
  assert.match(creation[winner].headers.get("set-cookie"), /Path=\/admin/);
  await assert.rejects(readFile(codeFile), { code: "ENOENT" });
  assert.equal((await get("/admin/")).headers.get("location"), "/admin/login");
  assert.equal(
    (await get("/admin/", controlCookie)).headers.get("location"),
    "/admin/setup/services",
  );
  assert.ok((await post("/admin/setup/finish", {}, controlCookie)).status >= 400);
  const settings = {
    intent: "continue",
    endpoint: "http://127.0.0.1:1/v1",
    "protocol-responses": "on",
    channel: "off",
  };
  assert.equal(
    (await post("/admin/setup/services", { ...settings, channel: "zentao" }, controlCookie)).status,
    400,
  );
  assert.equal(
    (await post("/admin/setup/services", settings, controlCookie)).headers.get("location"),
    "/admin/setup/review",
  );
  await restart();
  assert.equal(
    (await get("/admin/", controlCookie)).headers.get("location"),
    "/admin/setup/review",
  );
  const review = await get("/admin/setup/review", controlCookie);
  assert.equal(review.status, 200);
  const reviewHtml = await review.text();
  assert.match(reviewHtml, /127\.0\.0\.1:1/);
  const revision = reviewHtml.match(/name="revision" value="([a-f\d]{64})"/)?.[1];
  assert.ok(revision);
  assert.equal(
    (await post("/admin/setup/finish", { revision }, controlCookie)).headers.get("location"),
    "/admin/",
  );
  assert.equal((await get("/admin/", controlCookie)).status, 200);
  assert.doesNotMatch(await (await get("/desk/")).text(), /href="\/admin\/"/);
  const removeEndpoint = { mode: "model", action: "delete-endpoint", endpoint: settings.endpoint };
  assert.equal((await post("/admin/settings", removeEndpoint)).status, 403);
  assert.equal(
    (await post("/admin/settings", removeEndpoint, controlCookie, "https://other.invalid")).status,
    403,
  );
  assert.match(
    await (await get("/admin/settings/endpoints", controlCookie)).text(),
    /127\.0\.0\.1:1/,
  );
  assert.equal((await post("/admin/settings", removeEndpoint, controlCookie)).status, 303);
  assert.doesNotMatch(
    await (await get("/admin/settings/endpoints", controlCookie)).text(),
    /127\.0\.0\.1:1/,
  );
  const empPassword = secret();
  const employee = {
    employeeId: "designer",
    displayName: "设计同事",
    roleId: "design",
    password: empPassword,
  };
  assert.equal((await post("/admin/employees", employee, controlCookie)).status, 303);
  assert.equal(
    (await post("/admin/employees", { ...employee, password: secret() }, controlCookie)).status,
    409,
  );
  assert.match(await (await get("/admin/employees", controlCookie)).text(), /designer/);
  assert.equal(
    (await post("/admin/login", { account: "designer", password: empPassword })).status,
    401,
  );
  const employeeCookie = cookieOf(
    await post("/desk/login", { account: "designer", password: empPassword }),
  );
  assert.equal((await get("/desk/session", employeeCookie)).status, 204);
  // 内嵌记忆引擎开箱即用：员工个人记忆写入成功（specs/huilima/embedded-memory-services.md）。
  assert.equal(
    (await post("/desk/note", { scope: "personal", text: "example" }, employeeCookie)).status,
    303,
  );
  const adminEmployeeCookie = cookieOf(
    await post("/desk/login", { account: "admin", password: contenders[winner] }),
  );
  const asRole = (cookie, other) => other.split("=", 1)[0] + cookie.slice(cookie.indexOf("="));
  assert.equal(
    (await get("/admin/", asRole(adminEmployeeCookie, controlCookie))).headers.get("location"),
    "/admin/login",
  );
  assert.equal(
    (await get("/desk/session", asRole(controlCookie, adminEmployeeCookie))).status,
    401,
  );
  const credentials = { account: "admin", password: contenders[winner] };
  const parallelBrowser = cookieOf(await post("/admin/login", credentials));
  const browserCookies = `${controlCookie}; ${adminEmployeeCookie}`;
  assert.equal(
    (await post("/admin/login", { ...credentials, password: secret() }, browserCookies)).status,
    401,
  );
  assert.equal((await get("/admin/", controlCookie)).status, 200);
  const replacement = cookieOf(await post("/admin/login", credentials, browserCookies));
  assert.notEqual(replacement, controlCookie);
  assert.equal((await get("/admin/", controlCookie)).headers.get("location"), "/admin/login");
  assert.equal((await get("/admin/", replacement)).status, 200);
  assert.equal((await post("/admin/logout", {}, replacement)).status, 303);
  assert.equal((await get("/desk/session", adminEmployeeCookie)).status, 204);
  await restart();
  assert.equal((await get("/admin/", controlCookie)).headers.get("location"), "/admin/login");
  assert.equal((await get("/admin/", replacement)).headers.get("location"), "/admin/login");
  assert.equal((await get("/admin/", parallelBrowser)).status, 200);
  assert.equal((await get("/desk/session", employeeCookie)).status, 204);
  await assert.rejects(readFile(codeFile), { code: "ENOENT" });
  assert.ok((await post("/admin/setup/account", form)).status >= 400);
});

test("a populated tenant with a missing designated administrator resumes after host provisioning", async (t) => {
  const account = "gateway-manager";
  const password = secret();
  const employeePassword = secret();
  const { home, get, post } = await service(t, account, (directory) =>
    directory.provision({
      employeeId: "worker",
      roleId: "staff",
      displayName: "员工",
      password: employeePassword,
    }),
  );
  const employeeCookie = cookieOf(
    await post("/desk/login", { account: "worker", password: employeePassword }),
  );
  for (const path of ["/admin/", "/admin/login", "/admin/setup/account"]) {
    const response = await get(path, employeeCookie);
    assert.equal(response.status, 503);
    const page = await response.text();
    assert.match(page, /provision/);
    assert.ok(page.includes(account));
    assert.doesNotMatch(page, /name="(?:code|password)"/);
  }
  assert.equal((await post("/admin/setup/account", {}, employeeCookie)).status, 403);
  await assert.rejects(readFile(join(home, "setup-code.txt")), { code: "ENOENT" });
  const directory = employeeDirectory(join(home, "employees.sqlite"), "local");
  try {
    await directory.provision({
      employeeId: account,
      roleId: "ops",
      displayName: "管理",
      password,
    });
  } finally {
    directory.close();
  }
  assert.equal((await get("/admin/")).headers.get("location"), "/admin/login");
  assert.equal(
    (await post("/admin/login", { account, password })).headers.get("location"),
    "/admin/setup/services",
  );
  assert.equal((await get("/desk/session", employeeCookie)).status, 204);
});

test("managed service without an assigned administrator keeps enrollment closed", async (t) => {
  const { home, get, post } = await service(t);
  assert.equal((await get("/desk/session")).status, 401);
  assert.doesNotMatch(await (await get("/admin/")).text(), /name="code"/);
  assert.ok(
    (await post("/admin/setup/account", { code: secret(), password: secret() })).status >= 400,
  );
  await assert.rejects(readFile(join(home, "setup-code.txt")), { code: "ENOENT" });
});
