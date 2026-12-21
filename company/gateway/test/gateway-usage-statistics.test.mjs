import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { modelUsageStore } from "../model-usage.mjs";
import {
  USAGE_MODELS,
  startUsageGateway,
  totalsBy,
  usageFile,
  usageSnapshot,
  waitForUsage,
} from "./usage-fixture.mjs";

const usagePath = (query = "") => `/admin/usage${query}`;

function bodyOf(response) {
  return response.text();
}

function dayCounts(rows) {
  return rows.reduce((total, row) => total + row.requestCount, 0);
}

test(
  "gateway aggregates JSON and SSE usage per employee, public model and protocol without changing bytes",
  { timeout: 60000 },
  async (t) => {
    const fixture = await startUsageGateway(t);
    const alice = await fixture.loginEmployee(fixture.alice);
    const bob = await fixture.loginEmployee(fixture.bob);

    const listed = await fixture.request("/desk/model-api/v1/models", {
      headers: { cookie: alice },
    });
    assert.equal(listed.status, 200);
    const directory = await listed.json();
    const alias = directory.data.find((entry) => entry.name === USAGE_MODELS.alias);
    assert.ok(alias, "public alias model must be listed");
    assert.match(alias.id, /^vm-/);
    assert.notEqual(alias.id, USAGE_MODELS.alias);

    const json = await fixture.infer(alice, "/v1/chat/completions", USAGE_MODELS.json, {
      messages: [{ role: "user", content: "json usage" }],
    });
    assert.equal(json.status, 200);
    assert.deepEqual(
      Buffer.from(await json.arrayBuffer()),
      fixture.upstream.bytesFor(USAGE_MODELS.json),
    );

    const sse = await fixture.infer(alice, "/v1/chat/completions", USAGE_MODELS.sse, {
      stream: true,
      messages: [{ role: "user", content: "sse usage" }],
    });
    assert.equal(sse.status, 200);
    assert.deepEqual(
      Buffer.from(await sse.arrayBuffer()),
      fixture.upstream.bytesFor(USAGE_MODELS.sse),
    );

    const messages = await fixture.infer(alice, "/v1/messages", USAGE_MODELS.messages, {
      max_tokens: 16,
      stream: true,
      messages: [{ role: "user", content: "messages usage" }],
    });
    assert.equal(messages.status, 200);
    assert.deepEqual(
      Buffer.from(await messages.arrayBuffer()),
      fixture.upstream.bytesFor(USAGE_MODELS.messages),
    );

    const responses = await fixture.infer(alice, "/v1/responses", USAGE_MODELS.responses, {
      input: "responses usage",
      stream: true,
    });
    assert.equal(responses.status, 200);
    assert.deepEqual(
      Buffer.from(await responses.arrayBuffer()),
      fixture.upstream.bytesFor(USAGE_MODELS.responses),
    );

    const aliased = await fixture.infer(alice, "/v1/chat/completions", alias.id, {
      messages: [{ role: "user", content: "alias usage" }],
    });
    assert.equal(aliased.status, 200);
    await aliased.arrayBuffer();
    assert.equal(
      JSON.parse(fixture.upstream.inferenceRequests().at(-1).body.toString("utf8")).model,
      USAGE_MODELS.alias,
      "upstream receives the raw identifier while the ledger stores the public identifier",
    );

    const bobJson = await fixture.infer(bob, "/v1/chat/completions", USAGE_MODELS.json, {
      messages: [{ role: "user", content: "bob usage" }],
    });
    assert.equal(bobJson.status, 200);
    await bobJson.arrayBuffer();

    const usage = await waitForUsage(
      fixture.home,
      fixture.tenantId,
      (snapshot) => snapshot.totals.requestCount === 6,
    );
    assert.equal(usage.totals.successCount, 6);
    assert.equal(usage.totals.failureCount, 0);
    assert.equal(usage.totals.cancelledCount, 0);
    assert.equal(usage.totals.usageRequestCount, 6);
    assert.equal(usage.totals.cacheUsageRequestCount, 4);
    // Anthropic 归一输入 = 未缓存输入 10 + 读缓存 4 + 建缓存 6 = 20；总计 62。
    assert.equal(usage.totals.inputTokens, 62);
    assert.equal(usage.totals.outputTokens, 17);
    assert.equal(usage.totals.cacheReadInputTokens, 17);
    assert.equal(usage.totals.cacheCreationInputTokens, 6);
    assert.equal(dayCounts(usage.byDay), 6);
    assert.match(usage.byDay[0].day, /^\d{4}-\d{2}-\d{2}$/);

    const employees = totalsBy(usage.byEmployee, "employee");
    assert.equal(employees.get(fixture.alice.employeeId).requestCount, 5);
    assert.equal(employees.get(fixture.alice.employeeId).inputTokens, 50);
    assert.equal(employees.get(fixture.alice.employeeId).outputTokens, 14);
    assert.equal(employees.get(fixture.bob.employeeId).requestCount, 1);
    assert.equal(employees.get(fixture.bob.employeeId).inputTokens, 12);

    // 员工接口必须按当前登录身份过滤，查询参数不能把它变成管理员报表。
    const endpoint = "/desk/api/usage";
    assert.equal((await fixture.request(endpoint)).status, 401);
    for (const range of ["7d", "30d", "all"]) {
      const response = await fixture.request(
        endpoint + "?range=" + range + "&employee=" + fixture.bob.employeeId,
        { headers: { cookie: alice } },
      );
      assert.equal(response.status, 200);
      const personal = await response.json();
      assert.equal(personal.state, "ready");
      assert.equal(personal.range, range);
      assert.equal(personal.totals.requestCount, 5);
      assert.equal(personal.allTime.inputTokens, 50);
      assert.equal(dayCounts(personal.byDay), 5);
      assert.equal(dayCounts(personal.byModel), 5);
      assert.equal("byEmployee" in personal, false);
      assert.equal(JSON.stringify(personal).includes(fixture.bob.employeeId), false);
    }

    const models = new Map(usage.byModel.map((row) => [`${row.model}\u0000${row.protocol}`, row]));
    assert.equal(models.get(`${USAGE_MODELS.json}\u0000chat-completions`).requestCount, 2);
    assert.equal(models.get(`${USAGE_MODELS.json}\u0000chat-completions`).inputTokens, 24);
    assert.ok(
      models.get(`${USAGE_MODELS.json}\u0000chat-completions`).durationMs >= 10,
      "end-to-end duration must be accumulated",
    );
    assert.equal(models.get(`${USAGE_MODELS.sse}\u0000chat-completions`).inputTokens, 7);
    // messages 归一输入含读/建缓存各一次：10 + 4 + 6 = 20。
    assert.equal(models.get(`${USAGE_MODELS.messages}\u0000messages`).inputTokens, 20);
    assert.equal(models.get(`${USAGE_MODELS.messages}\u0000messages`).outputTokens, 4);
    assert.equal(models.get(`${USAGE_MODELS.messages}\u0000messages`).cacheCreationInputTokens, 6);
    assert.equal(models.get(`${USAGE_MODELS.responses}\u0000responses`).inputTokens, 9);
    assert.equal(models.get(`${alias.id}\u0000chat-completions`).requestCount, 1);
    assert.equal(
      usage.byModel.some((row) => row.model === USAGE_MODELS.alias),
      false,
      "raw upstream identifiers must not be persisted",
    );
    assert.equal(
      fixture.upstream.inferenceRequests().length,
      6,
      "one request must settle exactly once",
    );
    for (const row of [...usage.byModel, ...usage.byEmployee]) {
      assert.ok(Number.isSafeInteger(row.durationMs) && row.durationMs >= 0);
    }
  },
);

test(
  "gateway counts no-usage, zero-usage, malformed usage and upstream failures distinctly",
  { timeout: 60000 },
  async (t) => {
    const fixture = await startUsageGateway(t);
    const alice = await fixture.loginEmployee(fixture.alice);

    const before = await usageSnapshot(fixture.home, fixture.tenantId);
    assert.ok(!before.all || before.all.totals.requestCount === 0);

    const listed = await fixture.request("/desk/model-api/v1/models", {
      headers: { cookie: alice },
    });
    assert.equal(listed.status, 200);
    await listed.arrayBuffer();
    assert.equal(fixture.upstream.inferenceRequests().length, 0);

    const unknown = await fixture.infer(alice, "/v1/chat/completions", "vm-not-installed");
    assert.equal(unknown.status, 400);
    await unknown.arrayBuffer();

    const anonymous = await fixture.request("/desk/model-api/v1/chat/completions", {
      method: "POST",
      headers: { origin: fixture.origin, "content-type": "application/json" },
      body: JSON.stringify({ model: USAGE_MODELS.json }),
    });
    assert.equal(anonymous.status, 401);
    await anonymous.arrayBuffer();

    const foreignOrigin = await fixture.infer(
      alice,
      "/v1/chat/completions",
      USAGE_MODELS.json,
      {},
      { headers: { origin: "https://other.invalid" } },
    );
    assert.equal(foreignOrigin.status, 403);
    await foreignOrigin.arrayBuffer();

    assert.equal(
      fixture.upstream.inferenceRequests().length,
      0,
      "requests rejected before forwarding must not send an inference request to the endpoint",
    );
    const untouched = await usageSnapshot(fixture.home, fixture.tenantId);
    assert.ok(!untouched.all || untouched.all.totals.requestCount === 0);

    const noUsage = await fixture.infer(alice, "/v1/chat/completions", USAGE_MODELS.noUsage);
    assert.equal(noUsage.status, 200);
    await noUsage.arrayBuffer();

    const zero = await fixture.infer(alice, "/v1/chat/completions", USAGE_MODELS.zero);
    assert.equal(zero.status, 200);
    await zero.arrayBuffer();

    const malformed = await fixture.infer(alice, "/v1/chat/completions", USAGE_MODELS.malformed);
    assert.equal(malformed.status, 200);
    await malformed.arrayBuffer();

    const failure = await fixture.infer(alice, "/v1/chat/completions", USAGE_MODELS.failure);
    assert.equal(failure.status, 503);
    await failure.arrayBuffer();

    const usage = await waitForUsage(
      fixture.home,
      fixture.tenantId,
      (snapshot) => snapshot.totals.requestCount === 4,
    );
    assert.equal(usage.totals.successCount, 3);
    assert.equal(usage.totals.failureCount, 1);
    assert.equal(usage.totals.cancelledCount, 0);
    assert.equal(usage.totals.usageRequestCount, 1);
    assert.equal(usage.totals.cacheUsageRequestCount, 0);
    assert.equal(usage.totals.inputTokens, 0);
    assert.equal(usage.totals.outputTokens, 0);

    const models = new Map(usage.byModel.map((row) => [row.model, row]));
    assert.equal(models.get(USAGE_MODELS.noUsage).requestCount, 1);
    assert.equal(models.get(USAGE_MODELS.noUsage).usageRequestCount, 0);
    assert.equal(models.get(USAGE_MODELS.zero).requestCount, 1);
    assert.equal(models.get(USAGE_MODELS.zero).usageRequestCount, 1);
    assert.equal(models.get(USAGE_MODELS.malformed).requestCount, 1);
    assert.equal(models.get(USAGE_MODELS.malformed).usageRequestCount, 0);
    assert.equal(models.get(USAGE_MODELS.failure).requestCount, 1);
    assert.equal(models.get(USAGE_MODELS.failure).failureCount, 1);
    assert.equal(models.get(USAGE_MODELS.failure).usageRequestCount, 0);
    assert.equal(fixture.upstream.inferenceRequests().length, 4);
  },
);

test(
  "gateway records client cancellation and interrupted upstream streams once with terminal states",
  { timeout: 60000 },
  async (t) => {
    const fixture = await startUsageGateway(t);
    const alice = await fixture.loginEmployee(fixture.alice);

    const controller = new AbortController();
    const slow = await fixture.infer(
      alice,
      "/v1/chat/completions",
      USAGE_MODELS.slow,
      {},
      { signal: controller.signal },
    );
    assert.equal(slow.status, 200);
    const reader = slow.body.getReader();
    const first = await reader.read();
    assert.equal(first.done, false);
    controller.abort();
    await reader.read().catch(() => {});

    const cut = await fixture.infer(alice, "/v1/chat/completions", USAGE_MODELS.cut);
    assert.equal(cut.status, 200);
    await cut.arrayBuffer().catch(() => {});

    const usage = await waitForUsage(
      fixture.home,
      fixture.tenantId,
      (snapshot) =>
        snapshot.totals.requestCount === 2 &&
        snapshot.totals.cancelledCount === 1 &&
        snapshot.totals.failureCount === 1,
      10000,
    );
    assert.equal(usage.totals.successCount, 0);
    assert.equal(usage.totals.usageRequestCount, 0);
    assert.equal(usage.totals.inputTokens, 0);
    assert.equal(usage.totals.outputTokens, 0);
    const models = new Map(usage.byModel.map((row) => [row.model, row]));
    assert.equal(models.get(USAGE_MODELS.slow).cancelledCount, 1);
    assert.equal(models.get(USAGE_MODELS.slow).usageRequestCount, 0);
    assert.equal(models.get(USAGE_MODELS.cut).failureCount, 1);
    assert.equal(fixture.upstream.inferenceRequests().length, 2);
  },
);

test(
  "admission rejection is not forwarded and does not add a usage request",
  { timeout: 60000 },
  async (t) => {
    const fixture = await startUsageGateway(t);
    const alice = await fixture.loginEmployee(fixture.alice);

    const controllers = Array.from({ length: 4 }, () => new AbortController());
    const streams = await Promise.all(
      controllers.map((controller) =>
        fixture.infer(
          alice,
          "/v1/chat/completions",
          USAGE_MODELS.slow,
          {},
          { signal: controller.signal },
        ),
      ),
    );
    assert.deepEqual(
      streams.map(({ status }) => status),
      [200, 200, 200, 200],
    );

    const limited = await fixture.infer(alice, "/v1/chat/completions", USAGE_MODELS.json);
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("retry-after"), "1");
    await limited.arrayBuffer();

    for (const controller of controllers) controller.abort();
    await Promise.all(streams.map((stream) => stream.arrayBuffer().catch(() => {})));

    const usage = await waitForUsage(
      fixture.home,
      fixture.tenantId,
      (snapshot) => snapshot.totals.requestCount === 4 && snapshot.totals.cancelledCount === 4,
    );
    assert.equal(usage.totals.successCount, 0);
    assert.equal(usage.totals.failureCount, 0);
    assert.equal(fixture.upstream.inferenceRequests().length, 4);
    assert.equal(usage.byModel.length, 1);
    assert.equal(usage.byModel[0].model, USAGE_MODELS.slow);
    assert.equal(usage.byModel[0].cancelledCount, 4);
  },
);

test(
  "usage management routes require the administrator audience and reject employee cookies",
  { timeout: 60000 },
  async (t) => {
    const fixture = await startUsageGateway(t);
    const admin = await fixture.loginAdmin();
    const alice = await fixture.loginEmployee(fixture.alice);
    // 同一员工 ID 的员工 audience 会话不能读取管理员统计。
    const adminAsEmployee = await fixture.loginEmployee(fixture.admin);

    for (const cookie of ["", alice, adminAsEmployee]) {
      const response = await fixture.request(usagePath("?range=30d"), {
        headers: cookie ? { cookie } : {},
      });
      assert.notEqual(response.status, 200, "untrusted audience must not read usage");
      assert.ok([303, 401, 403].includes(response.status));
      await response.arrayBuffer();
    }

    const employeeSession = await fixture.request("/desk/session", {
      headers: { cookie: alice },
    });
    assert.equal(employeeSession.status, 204);
    await employeeSession.arrayBuffer();

    const adminEmployeeSession = await fixture.request("/desk/session", {
      headers: { cookie: adminAsEmployee },
    });
    assert.equal(adminEmployeeSession.status, 204);
    await adminEmployeeSession.arrayBuffer();

    const adminAsEmployeeCookie = await fixture.request("/desk/session", {
      headers: { cookie: admin },
    });
    assert.equal(adminAsEmployeeCookie.status, 401);
    await adminAsEmployeeCookie.arrayBuffer();

    const wrongOrigin = await fixture.request(usagePath(), {
      method: "POST",
      headers: {
        cookie: admin,
        origin: "https://other.invalid",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(),
    });
    assert.equal(wrongOrigin.status, 403);
    await wrongOrigin.arrayBuffer();
  },
);

test("administrator session can read the usage page", { timeout: 60000 }, async (t) => {
  const fixture = await startUsageGateway(t);
  const admin = await fixture.loginAdmin();
  const allowed = await fixture.request(usagePath("?range=30d"), {
    headers: { cookie: admin },
  });
  assert.equal(allowed.status, 200);
  assert.match(allowed.headers.get("content-type") ?? "", /^text\/html/);
  const html = await bodyOf(allowed);
  assert.match(html, /7d/);
  assert.match(html, /30d/);
  assert.match(html, /all/);
  assert.match(html, /所选范围内没有推理请求记录/);
  assert.match(html, /累计请求<\/dt><dd>0 次/);

  // 目录外的员工 ID 呈确定无数据状态，不泄露目录信息。
  const unknownEmployee = await fixture.request(usagePath("?range=all&employee=nobody"), {
    headers: { cookie: admin },
  });
  assert.equal(unknownEmployee.status, 200);
  assert.match(await bodyOf(unknownEmployee), /该员工在所选范围内没有推理请求记录/);

  // 格式非法的筛选值回退为无数据状态。
  const invalidFilter = await fixture.request(usagePath("?range=all&employee=bad%20id!"), {
    headers: { cookie: admin },
  });
  assert.equal(invalidFilter.status, 200);
  assert.match(await bodyOf(invalidFilter), /员工筛选无效，没有匹配的统计记录/);

  const invalidRange = await fixture.request(usagePath("?range=invalid"), {
    headers: { cookie: admin },
  });
  assert.equal(invalidRange.status, 200);
  assert.match(await bodyOf(invalidRange), /aria-current="page">30 天/);

  const writeAttempt = await fixture.request(usagePath(), {
    method: "POST",
    headers: {
      cookie: admin,
      origin: fixture.origin,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(),
  });
  assert.equal(writeAttempt.status, 405);
  await writeAttempt.arrayBuffer();
});

test(
  "admin overview and employee directory expose usage links and counts",
  { timeout: 60000 },
  async (t) => {
    const fixture = await startUsageGateway(t);
    const admin = await fixture.loginAdmin();
    const alice = await fixture.loginEmployee(fixture.alice);
    const response = await fixture.infer(alice, "/v1/chat/completions", USAGE_MODELS.json);
    assert.equal(response.status, 200);
    await response.arrayBuffer();
    await waitForUsage(
      fixture.home,
      fixture.tenantId,
      (snapshot) => snapshot.totals.requestCount === 1,
    );

    const overview = await fixture.request("/admin/", { headers: { cookie: admin } });
    assert.equal(overview.status, 200);
    const overviewHtml = await bodyOf(overview);
    assert.match(overviewHtml, /\/admin\/usage/);
    assert.match(overviewHtml, /累计请求/);
    assert.match(overviewHtml, /累计请求<\/dt><dd>1 次/);
    assert.match(overviewHtml, /已知 token 回执/);

    const employees = await fixture.request("/admin/employees", { headers: { cookie: admin } });
    assert.equal(employees.status, 200);
    const employeesHtml = await bodyOf(employees);
    assert.match(employeesHtml, /\/admin\/usage\?employee=/);
    assert.match(employeesHtml, /已确认 15 tokens/);
    assert.match(employeesHtml, /暂无记录/);
  },
);

test(
  "usage page reflects live records and labels known usage without external calls",
  { timeout: 60000 },
  async (t) => {
    const fixture = await startUsageGateway(t);
    const admin = await fixture.loginAdmin();
    const alice = await fixture.loginEmployee(fixture.alice);
    const secret = "private-prompt-marker-4f9c";
    const response = await fixture.infer(alice, "/v1/chat/completions", USAGE_MODELS.json, {
      messages: [{ role: "user", content: secret }],
    });
    assert.equal(response.status, 200);
    await response.arrayBuffer();
    await waitForUsage(
      fixture.home,
      fixture.tenantId,
      (snapshot) => snapshot.totals.requestCount === 1,
    );

    const requestsBeforePages = fixture.upstream.requests.length;

    for (const range of ["7d", "30d", "all", "invalid"]) {
      const page = await fixture.request(usagePath(`?range=${range}`), {
        headers: { cookie: admin },
      });
      assert.equal(page.status, 200, `range=${range}`);
      const html = await bodyOf(page);
      assert.match(html, /7d/);
      assert.match(html, /30d/);
      assert.match(html, /all/);
    }

    const filtered = await fixture.request(
      usagePath(`?range=all&employee=${fixture.alice.employeeId}`),
      { headers: { cookie: admin } },
    );
    assert.equal(filtered.status, 200);
    const filteredHtml = await bodyOf(filtered);
    assert.match(filteredHtml, /Alice 用量/);
    assert.match(filteredHtml, /范围汇总/);
    assert.match(filteredHtml, /请求<\/dt><dd>1 次/);
    assert.match(filteredHtml, /已上游确认的 token<\/dt><dd>15/);
    assert.match(filteredHtml, /没有 usage 回执的请求<\/dt><dd>0 次/);
    assert.match(filteredHtml, /全历史摘要/);
    assert.match(filteredHtml, /按日/);
    assert.match(filteredHtml, /按模型/);
    assert.match(filteredHtml, /按员工/);
    assert.doesNotMatch(filteredHtml, new RegExp(fixture.cpaKey));
    assert.doesNotMatch(
      filteredHtml,
      new RegExp(fixture.upstreamOrigin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    );
    assert.doesNotMatch(filteredHtml, new RegExp(secret));

    assert.equal(
      fixture.upstream.requests.length,
      requestsBeforePages,
      "reading usage pages must not call the model or memory endpoints",
    );

    const ledgerFiles = [usageFile(fixture.home), `${usageFile(fixture.home)}-wal`].filter((file) =>
      existsSync(file),
    );
    assert.ok(ledgerFiles.length > 0, "usage ledger must exist");
    for (const file of ledgerFiles) {
      const bytes = await readFile(file);
      for (const secretValue of [secret, fixture.cpaKey, fixture.upstreamOrigin, alice]) {
        assert.equal(
          bytes.includes(Buffer.from(secretValue)),
          false,
          `ledger must not persist ${secretValue === secret ? "prompt text" : "credentials or endpoint data"}`,
        );
      }
    }
  },
);

test(
  "usage page shows no-usage tokens as unknown instead of zero",
  { timeout: 60000 },
  async (t) => {
    const fixture = await startUsageGateway(t);
    const admin = await fixture.loginAdmin();
    const alice = await fixture.loginEmployee(fixture.alice);
    const bob = await fixture.loginEmployee(fixture.bob);

    for (const [cookie, model] of [
      [alice, USAGE_MODELS.noUsage],
      [bob, USAGE_MODELS.zero],
    ]) {
      const response = await fixture.infer(cookie, "/v1/chat/completions", model);
      assert.equal(response.status, 200);
      await response.arrayBuffer();
    }
    await waitForUsage(
      fixture.home,
      fixture.tenantId,
      (snapshot) => snapshot.totals.requestCount === 2 && snapshot.totals.usageRequestCount === 1,
    );

    const alicePage = await fixture.request(
      usagePath(`?range=all&employee=${fixture.alice.employeeId}`),
      { headers: { cookie: admin } },
    );
    assert.equal(alicePage.status, 200);
    const aliceHtml = await bodyOf(alicePage);
    assert.match(aliceHtml, /已上游确认的 token<\/dt><dd>未知（没有 usage 回执）/);
    assert.match(aliceHtml, /没有 usage 回执的请求<\/dt><dd>1 次/);

    const bobPage = await fixture.request(
      usagePath(`?range=all&employee=${fixture.bob.employeeId}`),
      { headers: { cookie: admin } },
    );
    assert.equal(bobPage.status, 200);
    const bobHtml = await bodyOf(bobPage);
    assert.match(bobHtml, /已上游确认的 token<\/dt><dd><span>0<\/span>/);
    assert.match(bobHtml, /class="usage-token-detail"><span>输入 0<\/span> <span>输出 0<\/span>/);
    assert.match(bobHtml, /有 usage 回执<\/dt><dd>1 次/);
    assert.match(bobHtml, /没有 usage 回执的请求<\/dt><dd>0 次/);
    assert.doesNotMatch(bobHtml, /已上游确认的 token<\/dt><dd>未知/);
  },
);

test(
  "usage page keeps the all-history summary independent of the selected range",
  { timeout: 60000 },
  async (t) => {
    const fixture = await startUsageGateway(t);
    const admin = await fixture.loginAdmin();
    const alice = await fixture.loginEmployee(fixture.alice);
    const response = await fixture.infer(alice, "/v1/chat/completions", USAGE_MODELS.json);
    assert.equal(response.status, 200);
    await response.arrayBuffer();
    await waitForUsage(
      fixture.home,
      fixture.tenantId,
      (snapshot) => snapshot.totals.requestCount === 1,
    );

    // 写入 40 天前的聚合计数，验证 7d/30d 范围过滤与全历史摘要相互独立。
    const store = modelUsageStore(usageFile(fixture.home), fixture.tenantId);
    try {
      assert.equal(
        store.record({
          employeeId: fixture.alice.employeeId,
          modelId: USAGE_MODELS.json,
          protocol: "chat-completions",
          startedAt: Date.now() - 40 * 24 * 60 * 60 * 1000,
          durationMs: 1,
          outcome: "success",
          usage: null,
        }),
        true,
      );
    } finally {
      store.close();
    }

    const employee = encodeURIComponent(fixture.alice.employeeId);
    const sevenDays = await fixture.request(usagePath(`?range=7d&employee=${employee}`), {
      headers: { cookie: admin },
    });
    assert.equal(sevenDays.status, 200);
    const sevenDaysHtml = await bodyOf(sevenDays);
    assert.match(sevenDaysHtml, />请求<\/dt><dd>1 次/);
    assert.match(sevenDaysHtml, />累计请求<\/dt><dd>2 次/);

    const all = await fixture.request(usagePath(`?range=all&employee=${employee}`), {
      headers: { cookie: admin },
    });
    assert.equal(all.status, 200);
    const allHtml = await bodyOf(all);
    assert.match(allHtml, />请求<\/dt><dd>2 次/);
    assert.match(allHtml, />累计请求<\/dt><dd>2 次/);

    const overview = await fixture.request("/admin/", { headers: { cookie: admin } });
    assert.equal(overview.status, 200);
    assert.match(await bodyOf(overview), />累计请求<\/dt><dd>2 次/);

    // 员工目录默认 30 天摘要不包含 40 天前的记录。
    const employees = await fixture.request("/admin/employees", { headers: { cookie: admin } });
    assert.equal(employees.status, 200);
    const employeesHtml = await bodyOf(employees);
    assert.match(
      employeesHtml,
      new RegExp(
        `/admin/usage\\?employee=${fixture.alice.employeeId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}">1 次`,
      ),
    );
  },
);

async function deleteEmployee(fixture, admin, employeeId) {
  const deleted = await fixture.request(`/admin/employees?edit=${encodeURIComponent(employeeId)}`, {
    method: "POST",
    headers: {
      cookie: admin,
      origin: fixture.origin,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      action: "delete",
      confirmEmployee: employeeId,
    }),
  });
  assert.equal(deleted.status, 303);
  await deleted.arrayBuffer();
}

test(
  "usage ledger survives gateway restart and employee deletion",
  { timeout: 90000 },
  async (t) => {
    const fixture = await startUsageGateway(t);
    await fixture.loginAdmin();
    const alice = await fixture.loginEmployee(fixture.alice);
    const bob = await fixture.loginEmployee(fixture.bob);

    for (const [cookie, model] of [
      [alice, USAGE_MODELS.json],
      [bob, USAGE_MODELS.zero],
    ]) {
      const response = await fixture.infer(cookie, "/v1/chat/completions", model);
      assert.equal(response.status, 200);
      await response.arrayBuffer();
    }
    await waitForUsage(
      fixture.home,
      fixture.tenantId,
      (snapshot) => snapshot.totals.requestCount === 2,
    );

    await fixture.closeGateway();
    const reopened = await usageSnapshot(fixture.home, fixture.tenantId);
    assert.equal(
      reopened.all.totals.requestCount,
      2,
      "ledger must persist across gateway shutdown",
    );
    assert.equal(reopened.summary.requestCount, 2);

    await fixture.restart();
    const restartedAdmin = await fixture.loginAdmin();
    const afterRestartUsage = await usageSnapshot(fixture.home, fixture.tenantId);
    assert.equal(afterRestartUsage.all.totals.requestCount, 2);

    await deleteEmployee(fixture, restartedAdmin, fixture.alice.employeeId);
    const afterDelete = await usageSnapshot(fixture.home, fixture.tenantId);
    assert.equal(
      afterDelete.all.totals.requestCount,
      2,
      "deleting an account must keep usage rows",
    );
    assert.deepEqual(
      afterDelete.all.byEmployee.map((row) => row.employee).sort(),
      [fixture.alice.employeeId, fixture.bob.employeeId].sort(),
    );

    await fixture.restart();
    const afterSecondRestart = await usageSnapshot(fixture.home, fixture.tenantId);
    assert.equal(afterSecondRestart.all.totals.requestCount, 2);
    assert.equal(afterSecondRestart.all.byEmployee.length, 2);
  },
);

test(
  "usage page links historical rows to the account identifier after the employee is deleted",
  { timeout: 60000 },
  async (t) => {
    const fixture = await startUsageGateway(t);
    const admin = await fixture.loginAdmin();
    const alice = await fixture.loginEmployee(fixture.alice);
    const response = await fixture.infer(alice, "/v1/chat/completions", USAGE_MODELS.json);
    assert.equal(response.status, 200);
    await response.arrayBuffer();
    await waitForUsage(
      fixture.home,
      fixture.tenantId,
      (snapshot) => snapshot.totals.requestCount === 1,
    );

    await deleteEmployee(fixture, admin, fixture.alice.employeeId);

    const deletedFilter = await fixture.request(
      usagePath(`?range=all&employee=${encodeURIComponent(fixture.alice.employeeId)}`),
      { headers: { cookie: admin } },
    );
    assert.equal(deletedFilter.status, 200);
    const deletedFilterHtml = await bodyOf(deletedFilter);
    assert.match(
      deletedFilterHtml,
      new RegExp(fixture.alice.employeeId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    );
    assert.doesNotMatch(deletedFilterHtml, /Alice 用量/);
  },
);
