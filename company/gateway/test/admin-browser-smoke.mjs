// node company/gateway/test/admin-browser-smoke.mjs --temp-root F:\Temp [--headed] [--channel msedge]
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { access, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { employeeDirectory } from "../employees.mjs";
import { modelUsageStore } from "../model-usage.mjs";
import { startGateway } from "../server.mjs";
import { checkAdminLayouts, checkAdminLogin, checkEmployeePortal } from "./admin-layout-checks.mjs";
import {
  chartValues,
  checkDefaultCharts,
  checkHistoryChart,
  checkTokenHighlight,
} from "./usage-chart-browser-checks.mjs";

const secret = () => randomBytes(24).toString("base64url");
const adminPassword = secret(),
  wrongConfirmation = secret(),
  employeePassword = secret(),
  replacementPassword = secret();
const privateValues = [adminPassword, wrongConfirmation, employeePassword, replacementPassword];
const employee = { id: "smoke-staff", name: "验收同事", role: "design" };
const errors = [];
const accountPath = "/admin/setup/account";
const servicesPath = "/admin/setup/services";
const reviewPath = "/admin/setup/review";

async function openPage(browser, narrow) {
  const context = await browser.newContext({
    viewport: narrow ? { width: 390, height: 844 } : { width: 1280, height: 800 },
    colorScheme: narrow ? "dark" : "light",
    isMobile: narrow,
    locale: "zh-CN",
  });
  context.setDefaultTimeout(10000);
  context.on("weberror", (event) => errors.push(event.error().message));
  context.on("console", (message) => {
    const text = message.text();
    if (privateValues.some((value) => text.includes(value)))
      errors.push("Credential in browser console");
    if (message.type() !== "error") return;
    // Chromium also reports the intentionally rejected confirmation document to the console.
    if (
      message.location().url.endsWith(accountPath) &&
      /^Failed to load resource: .*\b400\b/.test(text)
    )
      return;
    errors.push(text);
  });
  context.on("response", (response) => {
    if (response.status() < 400) return;
    const { pathname } = new URL(response.url());
    if (
      pathname === accountPath &&
      response.status() === 400 &&
      response.request().method() === "POST" &&
      response.request().isNavigationRequest()
    )
      return;
    errors.push(`HTTP ${response.status()} ${pathname}`);
  });
  context.on("requestfailed", (request) => {
    errors.push(`${request.failure()?.errorText} ${new URL(request.url()).pathname}`);
  });
  return context.newPage();
}

async function view(page, path, heading) {
  await page.getByRole("heading", { level: 1, name: heading, exact: true }).waitFor();
  await page.waitForLoadState("load");
  assert.equal(new URL(page.url()).pathname, path);
  const title = await page.title();
  if (path.startsWith("/admin/")) {
    assert.ok(
      title.includes(heading) && title.includes("管理台"),
      `Admin page title for ${heading}`,
    );
    await page.getByRole("link", { name: /管理台$/ }).waitFor();
  } else {
    assert.ok(
      title.includes("Valimart Harness") && !title.includes("管理台"),
      "Employee page title",
    );
    await page.getByText("Valimart Harness", { exact: true }).waitFor();
  }
  const html = await page.content();
  assert.ok(
    !privateValues.some((value) => html.includes(value) || page.url().includes(value)),
    `Credential reflected on ${path}`,
  );
  const layout = await page.evaluate(() => {
    const root = document.documentElement;
    return {
      viewport: window.innerWidth,
      client: root.clientWidth,
      content: Math.max(root.scrollWidth, document.body.scrollWidth),
      cssLoaded: Array.from(document.styleSheets).some(
        (sheet) => sheet.href && sheet.cssRules.length,
      ),
      logoLoaded: Array.from(document.images).some(
        (image) => image.complete && image.naturalWidth > 0,
      ),
    };
  });
  assert.equal(layout.viewport, page.viewportSize().width);
  assert.ok(
    layout.content <= layout.client,
    `Horizontal overflow on ${path} (${layout.content} > ${layout.client})`,
  );
  assert.ok(layout.cssLoaded && layout.logoLoaded, `Missing stylesheet or logo on ${path}`);
  assert.deepEqual(errors, [], `Browser diagnostics on ${path}`);
}

const button = (page, name) => page.getByRole("button", { name, exact: true });
const link = (page, name) => page.getByRole("link", { name, exact: true });
async function aligned(first, second) {
  await first.waitFor();
  await second.waitFor();
  const [left, right] = await Promise.all([first.boundingBox(), second.boundingBox()]);
  assert.ok(Math.abs(left.y - right.y) < 1, "Related buttons must align vertically");
  assert.equal(left.height, right.height);
  assert.ok(left.x + left.width <= right.x, "Related buttons must be side by side");
}

async function serviceLayouts(page, origin) {
  await page.goto(`${origin}/admin/settings/endpoints`);
  await view(page, "/admin/settings/endpoints", "模型服务");
  await aligned(button(page, "停用端点"), button(page, "删除端点"));
  await aligned(button(page, "保存默认模型"), button(page, "清除默认模型"));
  for (const [slug, heading] of [
    ["memory", "工作记忆"],
    ["tasks", "禅道任务"],
    ["skills", "共享技能"],
    ["mcp", "MCP 服务器"],
  ]) {
    await page.goto(`${origin}/admin/settings/${slug}`);
    await view(page, `/admin/settings/${slug}`, heading);
  }
}
async function tabToNext(page, target) {
  await page.keyboard.press("Tab");
  assert.ok(
    await target.evaluate(
      (element) => element === document.activeElement && element.matches(":focus-visible"),
    ),
    "Next form control must receive visible keyboard focus",
  );
}

async function enroll(page, origin) {
  const first = await page.goto(origin + "/");
  const redirects = [];
  for (let request = first.request(); request; request = request.redirectedFrom())
    redirects.unshift(new URL(request.url()).pathname);
  assert.deepEqual(redirects, ["/", "/admin/", accountPath]);
  await view(page, accountPath, "设置管理员账号");
  assert.equal(await page.getByLabel("管理员账号").inputValue(), "admin");
  const canvas = () =>
    page.locator("body").evaluate((body) => getComputedStyle(body).backgroundColor);
  const dark = await canvas();
  await page.emulateMedia({ colorScheme: "light" });
  assert.notEqual(await canvas(), dark, "Admin canvas must respond to the system color scheme");
  await page.emulateMedia({ colorScheme: "dark" });
  assert.equal(await canvas(), dark);

  const password = page.getByLabel(/^新密码/);
  const confirm = page.getByLabel("确认密码", { exact: true });
  const submit = button(page, "创建账号并继续");
  await password.focus();
  await password.fill(adminPassword);
  await tabToNext(page, confirm);
  await confirm.fill(wrongConfirmation);
  await tabToNext(page, submit);
  const [invalid] = await Promise.all([
    page.waitForResponse(
      (r) => r.url() === origin + accountPath && r.request().method() === "POST",
    ),
    page.keyboard.press("Enter"),
  ]);
  assert.equal(invalid.status(), 400);
  await page
    .getByRole("alert")
    .filter({ hasText: /密码/ })
    .waitFor();
  await view(page, accountPath, "设置管理员账号");
  assert.equal((await page.context().cookies()).length, 0, "Rejected setup created a session");
  await password.fill(adminPassword);
  await confirm.fill(adminPassword);
  await submit.click();
  await view(page, servicesPath, "配置服务");
}

async function finishSetup(page, origin) {
  await button(page, "跳过此步").click();
  await view(page, reviewPath, "确认配置");
  await link(page, "返回服务配置").click();
  await view(page, servicesPath, "配置服务");
  await page.reload();
  await view(page, servicesPath, "配置服务");
  await page.goBack();
  await view(page, reviewPath, "确认配置");
  await page.goto(origin + "/");
  await view(page, reviewPath, "确认配置");
  await page.getByText("0 个", { exact: true }).waitFor();
  await button(page, "启用管理台").click();
  await view(page, "/admin/", "网关概览");
}

async function employeeRow(page) {
  const row = page
    .getByRole("row")
    .filter({ has: page.getByRole("cell", { name: employee.id, exact: true }) });
  assert.deepEqual((await row.getByRole("cell").allTextContents()).slice(0, 3), [
    employee.id,
    employee.name,
    employee.role,
  ]);
  return row;
}

async function createEmployee(page) {
  await link(page, "员工管理").click();
  await view(page, "/admin/employees", "员工管理");
  const disclosure = page.locator("summary").filter({ hasText: "创建员工账号" });
  await disclosure.focus();
  await page.keyboard.press("Enter");
  await page.getByLabel("员工账号", { exact: true }).fill(employee.id);
  await page.getByLabel("显示名称").fill(employee.name);
  await page.getByLabel("岗位标识").fill(employee.role);
  await page.getByLabel(/^初始密码/).fill(employeePassword);
  await page.locator("form").getByRole("button", { name: "创建员工账号" }).click();
  await page
    .getByRole("status")
    .filter({ hasText: /已创建/ })
    .waitFor();
  await view(page, "/admin/employees", "员工管理");
  await employeeRow(page);
}

async function employeeLogin(page, suppliedPassword = employeePassword) {
  await link(page, "员工入口").click();
  await view(page, "/desk/", "员工登录");
  await checkEmployeePortal(page, "login");
  await page.getByLabel("员工账号", { exact: true }).fill(employee.id);
  await page.getByLabel("密码", { exact: true }).fill(suppliedPassword);
  await button(page, "登录").click();
  await view(page, "/desk/", "工作记忆");
  await page.getByText(`${employee.name} · ${employee.role}`, { exact: true }).waitFor();
  await checkEmployeePortal(page, "memory");
}

async function editEmployee(page) {
  await (await employeeRow(page)).getByRole("link", { name: "编辑" }).click();
  await view(page, "/admin/employees", "编辑员工");
  assert.equal(await page.getByLabel("员工账号", { exact: true }).inputValue(), employee.id);
  assert.equal(await page.getByLabel("员工账号", { exact: true }).getAttribute("readonly"), "");
  assert.equal(await page.getByLabel("显示名称").inputValue(), employee.name);
  await link(page, "返回员工目录").click();
  await (await employeeRow(page)).getByRole("link", { name: "编辑" }).click();
  employee.name = "已更新同事";
  employee.role = "support";
  await page.getByLabel("显示名称").fill(employee.name);
  await page.getByLabel("岗位标识").fill(employee.role);
  await button(page, "保存员工资料").click();
  await view(page, "/admin/employees", "员工管理");
  await page.getByRole("status").filter({ hasText: "员工资料已保存" }).waitFor();
  await (await employeeRow(page)).getByRole("link", { name: "编辑" }).click();
  assert.equal(await page.getByLabel(/^新密码/).inputValue(), "");
  await page.getByLabel(/^新密码/).fill(replacementPassword);
  await page.getByLabel("确认密码", { exact: true }).fill(replacementPassword);
  await button(page, "重置密码").click();
  await view(page, "/admin/employees", "员工管理");
  await page.getByRole("status").filter({ hasText: "员工密码已重置" }).waitFor();
}

async function sessions(page, origin) {
  const context = page.context();
  const [admin] = await context.cookies(origin + "/admin/");
  assert.ok(
    admin?.httpOnly && admin.sameSite === "Strict" && admin.path === "/admin",
    "Admin cookie scope",
  );
  assert.equal((await context.cookies(origin + "/desk/")).length, 0, "Admin cookie reached /desk/");
  await employeeLogin(page, replacementPassword);
  const [desk] = await context.cookies(origin + "/desk/");
  assert.ok(
    desk?.httpOnly && desk.sameSite === "Strict" && desk.path === "/",
    "Employee cookie scope",
  );
  privateValues.push(admin.value, desk.value);
  assert.notEqual(admin.name, desk.name);
  assert.ok(admin.value !== desk.value, "The two sessions must have independent credentials");
  assert.deepEqual(
    (await context.cookies()).map(({ name }) => name).sort(),
    [admin.name, desk.name].sort(),
  );
  await page.goto(origin + "/admin/");
  await view(page, "/admin/", "网关概览");
  await button(page, "退出登录").click();
  await view(page, "/admin/login", "管理员登录");
  assert.deepEqual(
    (await context.cookies()).map(({ name }) => name),
    [desk.name],
  );
  await page.goto(origin + "/admin/");
  await view(page, "/admin/login", "管理员登录");
  await link(page, "员工入口").click();
  await view(page, "/desk/", "工作记忆");
  await page.getByText(`${employee.name} · ${employee.role}`, { exact: true }).waitFor();
  await button(page, "退出登录").click();
  await view(page, "/desk/", "员工登录");
  assert.equal((await context.cookies()).length, 0);
}

// ---------------------------------------------------------------------------
// 使用量管理页（specs/huilima/gateway-usage-statistics.md）：账本投影、范围与员工筛选、
// 空态/暂不可用、audience 边界、桌面与 390px 窄屏明暗布局。
// ---------------------------------------------------------------------------
const usageUnavailableText = "使用量统计暂不可用，请稍后重试。";

// 直接向账本写入确定数据：两位员工、多个模型、三种终态、有无 usage、零值 usage 回执、
// UTC 跨日分桶，以及原生推理缺少公开模型 ID 时的空字符串 model 行。
function seedUsageLedger(home, tenantId) {
  const store = modelUsageStore(join(home, "model-usage.sqlite"), tenantId);
  const usage = (inputTokens, outputTokens, cache = {}) => ({
    inputTokens,
    outputTokens,
    cacheReadInputTokens: cache.read ?? 0,
    cacheCreationInputTokens: cache.creation ?? 0,
    cacheUsageKnown: Boolean(cache.read ?? cache.creation),
  });
  const at = (daysAgo) => Date.now() - daysAgo * 86400000;
  const records = [
    ["smoke-staff", "chat-alpha", "chat-completions", 0, 900, "success", usage(100, 50)],
    ["smoke-staff", "chat-alpha", "chat-completions", 0, 1100, "success", usage(200, 80)],
    ["smoke-staff", "chat-alpha", "chat-completions", 0, 700, "failure", undefined],
    ["smoke-staff", "chat-alpha", "chat-completions", 3, 800, "success", usage(300, 120)],
    ["smoke-staff", "chat-alpha", "chat-completions", 10, 500, "cancelled", undefined],
    ["smoke-staff", "chat-alpha", "chat-completions", 40, 600, "success", usage(400, 150)],
    [
      "admin",
      "usage-beta",
      "responses",
      0,
      950,
      "success",
      usage(500, 200, { read: 100, creation: 60 }),
    ],
    ["admin", "chat-alpha", "chat-completions", 0, 300, "success", undefined],
    ["smoke-staff", "", "chat-completions", 0, 100, "success", undefined],
    // 回执明确上报 0 token：页面必须保留 0，不得当作未知。
    ["admin", "usage-zero", "chat-completions", 0, 200, "success", usage(0, 0)],
  ];
  for (const [employeeId, modelId, protocol, daysAgo, durationMs, outcome, value] of records)
    assert.ok(
      store.record({
        employeeId,
        modelId,
        protocol,
        startedAt: at(daysAgo),
        durationMs,
        outcome,
        usage: value,
      }),
      `ledger must accept ${employeeId}/${modelId || "<empty>"}`,
    );
  store.close();
}

// 选择框必须遍历超过一页（51 人）的完整目录；直写批量账号，避免 50 次 scrypt 派生。
function seedBulkEmployees(home, tenantId, count = 50) {
  const directory = employeeDirectory(join(home, "employees.sqlite"), tenantId);
  try {
    const insert = directory.db.prepare(
      "INSERT OR IGNORE INTO employees (tenant,employee,role,name,permissions,salt,hash) VALUES (?,?,?,?,?,?,?)",
    );
    for (let i = 0; i < count; i++)
      insert.run(
        tenantId,
        `zz-bulk-${String(i).padStart(2, "0")}`,
        "bulk",
        `批量同事${i}`,
        '["personal"]',
        "0".repeat(32),
        "0".repeat(64),
      );
  } finally {
    directory.close();
  }
}

// 模拟超 JS 安全整数的账本精确聚合（与账本代理的契约：计数器可能为 number 或 BigInt）。
// record() 目前仍校验安全整数，因此直写 SQLite；置于 45 天前，只影响全历史与该员工钻取视图，
// 不扰动其余窗口的确定数字。
function seedHugeLedgerRow(home, tenantId) {
  const db = new DatabaseSync(join(home, "model-usage.sqlite"));
  try {
    db.prepare(
      `INSERT INTO model_usage_daily (tenant,day,employee,model,protocol,request_count,success_count,failure_count,cancelled_count,usage_request_count,cache_usage_request_count,duration_ms,input_tokens,output_tokens,cache_read_input_tokens,cache_creation_input_tokens)
       VALUES (?,?,?,?,?,1,1,0,0,1,0,1,9007199254740993,1,0,0)`,
    ).run(
      tenantId,
      new Date(Date.now() - 45 * 86400000).toISOString().slice(0, 10),
      "zz-huge",
      "chat-huge",
      "chat-completions",
    );
  } finally {
    db.close();
  }
}

async function usageRequestChecks(origin) {
  const get = (path, cookie) =>
    fetch(origin + path, { headers: cookie ? { cookie } : {}, redirect: "manual" });
  const anonymous = await get("/admin/usage");
  assert.equal(anonymous.status, 303);
  assert.equal(anonymous.headers.get("location"), "/admin/login");
  await anonymous.arrayBuffer();
  // 同一账号的员工 audience 会话放入管理员 Cookie 名也不得读取统计。
  const employeeLogin = await fetch(origin + "/desk/login", {
    method: "POST",
    headers: { origin, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ account: "admin", password: adminPassword }),
    redirect: "manual",
  });
  assert.equal(employeeLogin.status, 303);
  const employeeCookie = employeeLogin.headers
    .get("set-cookie")
    .split(";", 1)[0]
    .replace(/^huilima_local=/, "valimart_admin_local=");
  const asEmployee = await get("/admin/usage?range=30d", employeeCookie);
  assert.equal(asEmployee.status, 303);
  await asEmployee.arrayBuffer();
  const adminLogin = await fetch(origin + "/admin/login", {
    method: "POST",
    headers: { origin, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ account: "admin", password: adminPassword }),
    redirect: "manual",
  });
  assert.equal(adminLogin.status, 303);
  const cookie = adminLogin.headers.get("set-cookie").split(";", 1)[0];
  const allowed = await get("/admin/usage?range=30d", cookie);
  assert.equal(allowed.status, 200);
  await allowed.arrayBuffer();
  const posted = await fetch(origin + "/admin/usage", {
    method: "POST",
    headers: { origin, cookie },
    redirect: "manual",
  });
  assert.equal(posted.status, 405, "usage page has no writes");
  await posted.arrayBuffer();
  const foreignOrigin = await fetch(origin + "/admin/usage", {
    method: "POST",
    headers: {
      origin: "https://foreign.invalid",
      cookie,
      "content-type": "application/x-www-form-urlencoded",
    },
    redirect: "manual",
  });
  assert.equal(foreignOrigin.status, 403);
  await foreignOrigin.arrayBuffer();
}

const usageSection = (page, heading) =>
  page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: heading }) })
    .first();

async function usageFact(page, scope, label) {
  const row = scope
    .locator(".facts > div")
    .filter({ has: page.getByText(label, { exact: true }) })
    .first();
  await row.waitFor();
  return (await row.locator("dd").textContent()).trim();
}

const usageDirectoryRow = (page, employeeId) =>
  page.getByRole("row").filter({ has: page.getByRole("cell", { name: employeeId, exact: true }) });

async function usagePageChecks(page, origin) {
  await page.goto(origin + "/admin/");
  await view(page, "/admin/", "网关概览");
  const overview = usageSection(page, "模型使用量");
  assert.equal(await usageFact(page, overview, "累计请求"), "11 次");
  assert.equal(await usageFact(page, overview, "已知 token 回执"), "7 次");
  assert.equal(
    await overview.getByRole("link", { name: "查看使用量统计" }).getAttribute("href"),
    "/admin/usage",
  );

  await link(page, "使用量").click();
  await view(page, "/admin/usage", "使用量统计");
  assert.equal(
    await page.getByRole("link", { name: "30 天", exact: true }).getAttribute("aria-current"),
    "page",
  );
  // 选择框遍历完整目录：52 名员工超过一页 51，末尾账号必须出现且使用目录姓名。
  const filterSelect = page.locator('select[name="employee"]');
  assert.equal(await filterSelect.locator('option[value="zz-bulk-49"]').count(), 1);
  assert.ok(
    (await filterSelect.locator('option[value="smoke-staff"]').textContent()).includes(
      "已更新同事",
    ),
  );
  const summary = usageSection(page, "范围汇总");
  assert.equal(await usageFact(page, summary, "请求"), "9 次");
  assert.equal(await usageFact(page, summary, "成功"), "7");
  assert.equal(await usageFact(page, summary, "失败"), "1");
  assert.equal(await usageFact(page, summary, "取消"), "1");
  assert.equal(await usageFact(page, summary, "缓存读取 / 写入"), "100 / 60");
  assert.equal(await usageFact(page, summary, "有 usage 回执"), "5 次");
  assert.equal(await usageFact(page, summary, "没有 usage 回执的请求"), "4 次");
  assert.match(await usageFact(page, summary, "总耗时"), /^\d+(\.\d+)? (毫秒|秒|分钟|小时)$/);
  const allTime = usageSection(page, "全历史摘要");
  assert.equal(await usageFact(page, allTime, "累计请求"), "11 次");
  assert.equal(await usageFact(page, allTime, "已知 token 回执"), "7 次");
  await checkDefaultCharts(page);

  assert.equal(await usageSection(page, "按日").locator("tbody tr").count(), 3);
  const models = usageSection(page, "按模型");
  assert.equal(await models.locator("tbody tr").count(), 4);
  assert.ok((await models.textContent()).includes("未提供公开模型"));
  assert.equal(
    (
      await models
        .locator("tbody tr")
        .filter({ hasText: "chat-alpha" })
        .locator("td")
        .allTextContents()
    )[1].trim(),
    "6",
  );
  // 无回执行的输入/输出为未知；保留上报 0 的行显示 0（按模型输入/输出列）。
  const modelTable = models.locator("table");
  assert.deepEqual(
    (await modelTable.locator("tbody tr td:nth-child(6)").allTextContents()).map((text) =>
      text.trim(),
    ),
    ["600", "未知", "500", "0"],
  );
  assert.deepEqual(
    (await modelTable.locator("tbody tr td:nth-child(7)").allTextContents()).map((text) =>
      text.trim(),
    ),
    ["250", "未知", "200", "0"],
  );
  // 按日：d0/d3 有回执，d10 取消且无回执。
  const dayTable = usageSection(page, "按日").locator("table");
  assert.deepEqual(
    (await dayTable.locator("tbody tr td:nth-child(6)").allTextContents()).map((text) =>
      text.trim(),
    ),
    ["800", "300", "未知"],
  );
  const people = usageSection(page, "按员工");
  assert.equal(await people.locator("tbody tr").count(), 2);
  const staffRow = people.locator("tbody tr").filter({ hasText: "smoke-staff" });
  assert.equal((await staffRow.locator("td").allTextContents())[1].trim(), "6");
  // 分组姓名经目录姓名 Map 一次关联，而非逐人 profile。
  assert.ok((await staffRow.textContent()).includes("已更新同事"));

  // 范围切换改变窗口汇总，但全历史摘要保持同一口径。
  await page.getByRole("link", { name: "7 天", exact: true }).click();
  await view(page, "/admin/usage", "使用量统计");
  assert.equal(await usageFact(page, usageSection(page, "范围汇总"), "请求"), "8 次");
  assert.equal(await usageFact(page, usageSection(page, "全历史摘要"), "累计请求"), "11 次");
  assert.deepEqual(await chartValues(page, "请求趋势"), [0n, 0n, 0n, 1n, 0n, 0n, 7n]);
  await page.getByRole("link", { name: "全部", exact: true }).click();
  await view(page, "/admin/usage", "使用量统计");
  assert.equal(await usageFact(page, usageSection(page, "范围汇总"), "请求"), "11 次");
  assert.equal(await usageSection(page, "按日").locator("tbody tr").count(), 5);
  await checkHistoryChart(page);

  // 无效 range 回退到 30 天。
  await page.goto(origin + "/admin/usage?range=99d");
  await view(page, "/admin/usage", "使用量统计");
  assert.equal(
    await page.getByRole("link", { name: "30 天", exact: true }).getAttribute("aria-current"),
    "page",
  );
  assert.equal(await usageFact(page, usageSection(page, "范围汇总"), "请求"), "9 次");

  // 使用量页按员工钻取；范围链接保留员工筛选。
  await page.goto(origin + "/admin/usage");
  await view(page, "/admin/usage", "使用量统计");
  await usageSection(page, "按员工")
    .locator("tbody tr")
    .filter({ hasText: "smoke-staff" })
    .locator("td")
    .first()
    .getByRole("link")
    .click();
  await view(page, "/admin/usage", "使用量统计");
  assert.equal(new URL(page.url()).searchParams.get("employee"), "smoke-staff");
  assert.equal(await page.getByLabel("员工筛选").inputValue(), "smoke-staff");
  assert.equal(await usageFact(page, usageSection(page, "范围汇总"), "请求"), "6 次");
  assert.equal(await usageFact(page, usageSection(page, "全历史摘要"), "累计请求"), "7 次");
  assert.equal((await chartValues(page, "请求趋势")).at(-1), 4n);
  assert.deepEqual(await chartValues(page, "请求结果分布"), [4n, 1n, 1n]);
  assert.deepEqual(await chartValues(page, "模型请求排行"), [5n, 1n]);
  // smoke-staff 的回执均未携带缓存字段：cacheUsageRequestCount 为 0 → 缓存未知。
  assert.equal(await usageFact(page, usageSection(page, "范围汇总"), "缓存读取 / 写入"), "未知");
  await page.getByRole("link", { name: "7 天", exact: true }).click();
  await view(page, "/admin/usage", "使用量统计");
  assert.equal(new URL(page.url()).searchParams.get("employee"), "smoke-staff");
  assert.equal(await usageFact(page, usageSection(page, "范围汇总"), "请求"), "5 次");

  // 员工目录：批量摘要与钻取链接。
  await link(page, "员工管理").click();
  await view(page, "/admin/employees", "员工管理");
  const staffCell = await usageDirectoryRow(page, "smoke-staff").locator("td").nth(3).textContent();
  assert.ok(staffCell.includes("6 次") && staffCell.includes("已确认 850 tokens"), staffCell);
  const adminCell = await usageDirectoryRow(page, "admin").locator("td").nth(3).textContent();
  assert.ok(adminCell.includes("3 次") && adminCell.includes("已确认 700 tokens"), adminCell);
  await usageDirectoryRow(page, "admin").getByRole("link", { name: "3 次" }).click();
  await view(page, "/admin/usage", "使用量统计");
  assert.equal(new URL(page.url()).searchParams.get("employee"), "admin");
  assert.equal(await usageFact(page, usageSection(page, "范围汇总"), "请求"), "3 次");
  assert.equal(
    await usageFact(page, usageSection(page, "范围汇总"), "缓存读取 / 写入"),
    "100 / 60",
  );

  // 不在目录中的账号（仅账本历史）：展示回退为 ID，不附带姓名注记。
  await page.goto(origin + "/admin/usage?range=all&employee=zz-huge");
  await view(page, "/admin/usage", "使用量统计");
  assert.equal(await usageFact(page, usageSection(page, "范围汇总"), "请求"), "1 次");
  // 超安全整数必须由账本精确聚合为 BigInt 并原样呈现，断言不做容差；
  // 确认 token 合计（输入+输出）统一按 BigInt 运算，两个安全数相加也不丢精度。
  await checkTokenHighlight(page, [
    "9,007,199,254,740,994",
    "输入 9,007,199,254,740,993",
    "输出 1",
  ]);
  const hugeRow = usageSection(page, "按模型").locator("tbody tr").filter({ hasText: "chat-huge" });
  const hugeCells = await hugeRow.locator("td").allTextContents();
  assert.equal(hugeCells[5].trim(), "9,007,199,254,740,993");
  assert.equal(hugeCells[6].trim(), "1");
  const hugePerson = usageSection(page, "按员工")
    .locator("tbody tr")
    .filter({ hasText: "zz-huge" });
  assert.equal(await hugePerson.locator("small").count(), 0);
  assert.ok((await hugePerson.textContent()).includes("zz-huge"));

  // 空值等同于清除筛选；纯空白、格式无效与无记录各自呈现确定状态。
  await page.goto(origin + "/admin/usage?range=30d&employee=");
  await view(page, "/admin/usage", "使用量统计");
  assert.equal(await usageFact(page, usageSection(page, "范围汇总"), "请求"), "9 次");
  await page.goto(origin + "/admin/usage?employee=%20%20");
  await view(page, "/admin/usage", "使用量统计");
  await page.getByText("员工筛选无效，没有匹配的统计记录。", { exact: true }).waitFor();
  await page.goto(origin + "/admin/usage?employee=ghost-account");
  await view(page, "/admin/usage", "使用量统计");
  await page.getByText("该员工在所选范围内没有推理请求记录。", { exact: true }).waitFor();
  assert.equal(await page.locator(".usage-charts figure").count(), 0);
  await page.goto(origin + "/admin/usage?employee=%25%25");
  await view(page, "/admin/usage", "使用量统计");
  await page.getByText("员工筛选无效，没有匹配的统计记录。", { exact: true }).waitFor();
}

// 账本不可用（存储打开失败）时，三个管理面都显示暂不可用，不伪装为 0。
async function usageOfflineChecks(tempRoot) {
  const home = await mkdtemp(join(tempRoot, "valimart-usage-offline-"));
  await mkdir(join(home, "model-usage.sqlite"));
  const password = secret();
  privateValues.push(password);
  const directory = employeeDirectory(join(home, "employees.sqlite"), "usage-offline");
  try {
    await directory.provision({
      employeeId: "admin",
      roleId: "ops",
      displayName: "管理员",
      password,
    });
    directory.setSetupStep("complete");
  } finally {
    directory.close();
  }
  const gateway = await startGateway({
    home,
    tenantId: "usage-offline",
    settingsAdmin: "admin",
    port: 0,
  });
  try {
    const login = await fetch(gateway.origin + "/admin/login", {
      method: "POST",
      headers: { origin: gateway.origin, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ account: "admin", password }),
      redirect: "manual",
    });
    assert.equal(login.status, 303);
    const cookie = login.headers.get("set-cookie").split(";", 1)[0];
    const read = async (path) => {
      const response = await fetch(gateway.origin + path, {
        headers: { cookie },
        redirect: "manual",
      });
      assert.equal(response.status, 200);
      return response.text();
    };
    const usage = await read("/admin/usage");
    assert.ok(usage.includes(usageUnavailableText));
    assert.ok(!usage.includes("累计请求"));
    const overview = await read("/admin/");
    assert.ok(overview.includes(usageUnavailableText));
    assert.ok(!overview.includes("累计请求"));
    assert.ok((await read("/admin/employees")).includes("暂不可用"));
  } finally {
    await gateway.close();
    await rm(home, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function usagePhase(page, { origin, home, tempRoot }) {
  seedUsageLedger(home, "smoke");
  seedBulkEmployees(home, "smoke");
  seedHugeLedgerRow(home, "smoke");
  await usageRequestChecks(origin);
  await usagePageChecks(page, origin);
  await checkAdminLayouts(page, origin, { view, employeeRow });
  await usageOfflineChecks(tempRoot);
}

async function smoke() {
  const { values } = parseArgs({
    options: {
      "temp-root": {
        type: "string",
        default: process.platform === "win32" ? join(process.env.SystemRoot, "Temp") : tmpdir(),
      },
      headed: { type: "boolean", default: false },
      channel: { type: "string", default: "chrome" },
    },
  });
  assert.ok(
    ["chrome", "msedge"].includes(values.channel),
    "Choose an installed chrome or msedge channel",
  );
  const tempRoot = await realpath(resolve(values["temp-root"]));
  const scratch = await mkdtemp(join(tempRoot, "valimart-admin-browser-"));
  const home = join(scratch, "gateway");
  const start = () => startGateway({ home, tenantId: "smoke", settingsAdmin: "admin", port: 0 });
  const upstream = createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
  });

  let browser, gateway;
  try {
    // Playwright creates its disposable browser profile and artifacts under the process temp directory.
    Object.assign(process.env, {
      TEMP: scratch,
      TMP: scratch,
      TMPDIR: scratch,
      LOCALAPPDATA: scratch,
      APPDATA: scratch,
      XDG_CACHE_HOME: scratch,
      XDG_CONFIG_HOME: scratch,
    });
    const requireDesktop = createRequire(
      new URL("../../../packages/desktop/package.json", import.meta.url),
    );
    const { chromium } = requireDesktop("playwright-core");
    browser = await chromium.launch({ channel: values.channel, headless: !values.headed });
    await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    gateway = await start();
    const mobile = await openPage(browser, true);
    await enroll(mobile, gateway.origin);
    await assert.rejects(access(join(home, "setup-code.txt")), { code: "ENOENT" });
    await finishSetup(mobile, gateway.origin);
    await createEmployee(mobile);
    await editEmployee(mobile);
    await sessions(mobile, gateway.origin);
    await mobile.context().close();
    await gateway.close();

    gateway = await start();
    const desktop = await openPage(browser, false);
    await desktop.goto(gateway.origin + "/");
    await view(desktop, "/admin/login", "管理员登录");
    await checkAdminLogin(desktop, tabToNext);
    await desktop.getByLabel("管理员账号").fill("admin");
    await desktop.getByLabel("密码", { exact: true }).fill(adminPassword);
    await button(desktop, "登录管理台").click();
    await view(desktop, "/admin/", "网关概览");
    await link(desktop, "模型服务").click();
    await view(desktop, "/admin/settings/endpoints", "模型服务");
    await desktop.getByText("尚未登记端点。", { exact: true }).waitFor();
    const endpoint = desktop.locator(".add-resource");
    await endpoint
      .locator('[name="endpoint"]')
      .fill(`http://127.0.0.1:${upstream.address().port}/v1`);
    await endpoint.getByText("Chat Completions", { exact: true }).click();
    await button(endpoint, "添加端点").click();
    await desktop.locator(".endpoint-card").waitFor();
    const manual = desktop.locator(".model-manual");
    await manual.locator('input[name="selectedModel"]').fill("fixture-model");
    await Promise.all([
      desktop.waitForNavigation({ waitUntil: "load" }),
      manual.getByRole("button", { name: /添加/ }).click(),
    ]);
    await serviceLayouts(desktop, gateway.origin);
    await desktop.setViewportSize({ width: 390, height: 844 });
    await desktop.emulateMedia({ colorScheme: "dark" });
    await serviceLayouts(desktop, gateway.origin);
    await desktop.setViewportSize({ width: 1280, height: 800 });
    await link(desktop, "员工管理").click();
    await view(desktop, "/admin/employees", "员工管理");
    await employeeRow(desktop);
    await employeeLogin(desktop, replacementPassword);
    await usagePhase(desktop, { origin: gateway.origin, home, tempRoot });
    await desktop.context().close();
    assert.deepEqual(errors, []);
  } catch (error) {
    let message = error.stack ?? String(error);
    for (const value of privateValues) message = message.replaceAll(value, "[redacted]");
    console.error(message);
    process.exitCode = 1;
  } finally {
    upstream.closeAllConnections();
    if (upstream.listening) await new Promise((resolve) => upstream.close(resolve));
    try {
      await browser?.close();
    } finally {
      try {
        await gateway?.close();
      } finally {
        assert.equal(dirname(resolve(scratch)), tempRoot);
        await rm(scratch, { recursive: true, force: true, maxRetries: 5 });
      }
    }
  }

  if (!process.exitCode)
    console.log(
      `PASS ${values.channel} ${browser.version()} | first-run, keyboard, 390px dark layout, employee/admin sessions, gateway restart, usage admin projection, clean page diagnostics`,
    );
}

// node --test can discover every .mjs under test/. Launch the browser only for direct runs.
if (import.meta.main && !process.env.NODE_TEST_CONTEXT) await smoke();
