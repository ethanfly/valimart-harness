import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { modelUsageStore, openGatewayModelUsage } from "../model-usage.mjs";

const CLOCK = Date.parse("2026-03-15T23:59:59.000Z");
const at = (day, time = "12:00:00.000") => Date.parse(`${day}T${time}Z`);
const fixedClock = () => CLOCK;

function usage(inputTokens = 10, outputTokens = 4, extra = {}) {
  return {
    inputTokens,
    outputTokens,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheUsageKnown: false,
    ...extra,
  };
}

function record(store, overrides = {}) {
  return store.record({
    employeeId: "alice",
    modelId: "vm-model",
    protocol: "chat-completions",
    startedAt: at("2026-03-15"),
    durationMs: 3,
    outcome: "success",
    usage: null,
    ...overrides,
  });
}

async function makeStore(t, tenantId = "tenant-a", clock = fixedClock) {
  const dir = await mkdtemp(join(tmpdir(), "huilima-model-usage-"));
  const file = join(dir, "model-usage.sqlite");
  const store = modelUsageStore(file, tenantId, clock);
  t.after(async () => {
    try {
      store.close();
    } catch {
      // 已关闭的句柄无需重复处理。
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  return { dir, file, store };
}

test("isolates tenants on the same ledger file", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "huilima-model-usage-"));
  const file = join(dir, "model-usage.sqlite");
  const tenantA = modelUsageStore(file, "tenant-a", fixedClock);
  const tenantB = modelUsageStore(file, "tenant-b", fixedClock);
  t.after(async () => {
    try {
      tenantA.close();
    } catch {
      // ignore
    }
    try {
      tenantB.close();
    } catch {
      // ignore
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });

  assert.equal(record(tenantA, { employeeId: "alice" }), true);
  assert.equal(record(tenantA, { employeeId: "bob", modelId: "vm-other" }), true);
  assert.equal(record(tenantB, { employeeId: "alice" }), true);

  assert.equal(tenantA.query("all").totals.requestCount, 2);
  assert.equal(tenantB.query("all").totals.requestCount, 1);
  assert.deepEqual([...tenantA.employees(["alice", "bob"], "all").keys()].sort(), ["alice", "bob"]);
  assert.deepEqual([...tenantB.employees(["alice", "bob"], "all").keys()], ["alice"]);
  assert.equal(tenantB.query("all").byModel.length, 1);
  assert.equal(tenantB.query("all").byModel[0].requestCount, 1);
});

test("uses inclusive UTC calendar windows for 7d, 30d and all with 30d fallback", async (t) => {
  const { store } = await makeStore(t);
  for (const day of [
    "2026-03-15",
    "2026-03-09",
    "2026-03-08",
    "2026-02-14",
    "2026-02-13",
    "2025-12-01",
  ]) {
    assert.equal(record(store, { startedAt: at(day) }), true, day);
  }

  const week = store.query("7d");
  assert.equal(week.range, "7d");
  assert.equal(week.fromDay, "2026-03-09");
  assert.equal(week.totals.requestCount, 2);
  assert.deepEqual(
    week.byDay.map(({ day }) => day),
    ["2026-03-15", "2026-03-09"],
  );

  const month = store.query("30d");
  assert.equal(month.fromDay, "2026-02-14");
  assert.equal(month.totals.requestCount, 4);

  const all = store.query("all");
  assert.equal(all.fromDay, null);
  assert.equal(all.totals.requestCount, 6);

  const fallback = store.query("bogus");
  assert.equal(fallback.range, "30d");
  assert.equal(fallback.fromDay, "2026-02-14");
  assert.equal(fallback.totals.requestCount, 4);

  assert.equal(store.summary().requestCount, 6);
  assert.equal(store.summary("7d").requestCount, 2);
  assert.equal(store.summary("bogus").requestCount, 4);
});

test("keeps unknown usage distinct from confirmed zero and never counts tokens outside success", async (t) => {
  const { store } = await makeStore(t);
  assert.equal(record(store, { modelId: "vm-none", usage: null }), true);
  assert.equal(record(store, { modelId: "vm-zero", usage: usage(0, 0) }), true);
  assert.equal(
    record(store, {
      modelId: "vm-cache",
      usage: usage(10, 4, {
        cacheReadInputTokens: 5,
        cacheCreationInputTokens: 3,
        cacheUsageKnown: true,
      }),
    }),
    true,
  );
  assert.equal(record(store, { modelId: "vm-fail", outcome: "failure", usage: usage(7, 7) }), true);
  assert.equal(
    record(store, { modelId: "vm-cancel", outcome: "cancelled", usage: usage(8, 8) }),
    true,
  );
  assert.equal(record(store, { modelId: "vm-invalid", usage: usage(-1, "4") }), true);

  const all = store.query("all");
  assert.equal(all.totals.requestCount, 6);
  assert.equal(all.totals.successCount, 4);
  assert.equal(all.totals.failureCount, 1);
  assert.equal(all.totals.cancelledCount, 1);
  assert.equal(all.totals.usageRequestCount, 2);
  assert.equal(all.totals.cacheUsageRequestCount, 1);
  assert.equal(all.totals.inputTokens, 10);
  assert.equal(all.totals.outputTokens, 4);
  assert.equal(all.totals.cacheReadInputTokens, 5);
  assert.equal(all.totals.cacheCreationInputTokens, 3);
  assert.equal(all.totals.durationMs, 18);

  const rows = new Map(all.byModel.map((row) => [row.model, row]));
  assert.equal(rows.get("vm-none").usageRequestCount, 0);
  assert.equal(rows.get("vm-zero").usageRequestCount, 1);
  assert.equal(rows.get("vm-cache").usageRequestCount, 1);
  assert.equal(rows.get("vm-cache").inputTokens, 10);
  assert.equal(rows.get("vm-cache").outputTokens, 4);
  assert.equal(rows.get("vm-cache").cacheReadInputTokens, 5);
  assert.equal(rows.get("vm-cache").cacheCreationInputTokens, 3);
  assert.equal(rows.get("vm-fail").usageRequestCount, 0);
  assert.equal(rows.get("vm-fail").inputTokens, 0);
  assert.equal(rows.get("vm-cancel").usageRequestCount, 0);
  assert.equal(rows.get("vm-invalid").requestCount, 1);
  assert.equal(rows.get("vm-invalid").usageRequestCount, 0);
});

test("employee lookup honors range and only returns employees with rows", async (t) => {
  const { store } = await makeStore(t);
  record(store, { employeeId: "alice" });
  record(store, { employeeId: "alice", startedAt: at("2026-03-14") });
  record(store, { employeeId: "bob" });
  record(store, { employeeId: "carol", startedAt: at("2026-03-01") });

  const week = store.employees(["alice", "bob"], "7d");
  assert.equal(week.size, 2);
  assert.equal(week.get("alice").requestCount, 2);
  assert.equal(week.get("bob").requestCount, 1);
  assert.equal(week.has("carol"), false);

  const month = store.employees(["alice", "carol"], "30d");
  assert.equal(month.get("alice").requestCount, 2);
  assert.equal(month.get("carol").requestCount, 1);

  assert.equal(store.employees([], "7d").size, 0);
  assert.equal(store.employees(["missing"], "all").size, 0);
  assert.equal(store.employees(["alice"], "all").get("alice").requestCount, 2);

  assert.equal(store.query("7d", "alice").totals.requestCount, 2);
  assert.deepEqual(
    store.query("7d", "alice").byEmployee.map(({ employee }) => employee),
    ["alice"],
  );
  assert.equal(store.query("7d", "missing").totals.requestCount, 0);
});

test("buckets by UTC day and keeps rows after reopening the ledger", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "huilima-model-usage-"));
  const file = join(dir, "model-usage.sqlite");
  const clock = () => Date.parse("2026-03-16T12:00:00.000Z");
  const store = modelUsageStore(file, "tenant-a", clock);
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  try {
    record(store, { startedAt: at("2026-03-15", "23:59:59.999") });
    record(store, { startedAt: at("2026-03-16", "00:00:00.000") });
    record(store, { startedAt: at("2026-03-16", "10:00:00.000") });
    assert.deepEqual(
      store.query("all").byDay.map(({ day, requestCount }) => [day, requestCount]),
      [
        ["2026-03-16", 2],
        ["2026-03-15", 1],
      ],
    );
  } finally {
    store.close();
  }

  const reopened = modelUsageStore(file, "tenant-a", clock);
  try {
    const all = reopened.query("all");
    assert.equal(all.totals.requestCount, 3);
    assert.equal(all.byDay.length, 2);
    assert.equal(reopened.summary("all").requestCount, 3);
  } finally {
    reopened.close();
  }
});

test("rejects invalid record identities and durations without writing rows", async (t) => {
  const { store } = await makeStore(t);
  assert.equal(record(store, { employeeId: "" }), false);
  assert.equal(record(store, { employeeId: undefined }), false);
  assert.equal(record(store, { modelId: undefined }), false);
  assert.equal(record(store, { modelId: "vm-" + "x".repeat(513) }), false);
  assert.equal(record(store, { protocol: "unknown" }), false);
  assert.equal(record(store, { outcome: "timeout" }), false);
  assert.equal(record(store, { startedAt: -1 }), false);
  assert.equal(record(store, { startedAt: 1.5 }), false);
  assert.equal(record(store, { durationMs: -1 }), false);
  assert.equal(record(store, { durationMs: 1.5 }), false);
  assert.equal(store.query("all").totals.requestCount, 0);

  assert.equal(record(store), true);
  for (const protocol of ["chat-completions", "responses", "messages"]) {
    assert.equal(record(store, { protocol, modelId: `vm-${protocol}` }), true);
  }
  const usage = store.query("all");
  assert.equal(usage.totals.requestCount, 4);
  assert.equal(usage.byModel.length, 4);
  assert.deepEqual(usage.byModel.map(({ protocol }) => protocol).sort(), [
    "chat-completions",
    "chat-completions",
    "messages",
    "responses",
  ]);
});

test("keeps exact BigInt for cumulative totals beyond the safe integer range", async (t) => {
  const { store } = await makeStore(t);
  const huge = Number.MAX_SAFE_INTEGER;
  for (let i = 0; i < 3; i++) record(store, { durationMs: huge });
  const totals = store.summary("all");
  // 3 × MAX_SAFE_INTEGER 超出安全范围，必须保留精确 BigInt，而不是饱和成 MAX_SAFE_INTEGER。
  assert.equal(totals.durationMs, 3n * BigInt(huge));
  assert.equal(typeof totals.durationMs, "bigint");
  // 正常规模字段保持 number（通知 UI 的契约）。
  assert.equal(totals.requestCount, 3);
  assert.equal(typeof totals.requestCount, "number");
  assert.equal(store.query("all").byEmployee[0].durationMs, 3n * BigInt(huge));

  // 边界：恰好等于 MAX_SAFE_INTEGER 仍是 number；再加 1 越界变 BigInt。
  const { store: edge } = await makeStore(t, "tenant-edge");
  record(edge, { durationMs: huge });
  assert.equal(edge.summary("all").durationMs, huge);
  assert.equal(typeof edge.summary("all").durationMs, "number");
  record(edge, { durationMs: 1 });
  assert.equal(edge.summary("all").durationMs, BigInt(huge) + 1n);
  assert.equal(typeof edge.summary("all").durationMs, "bigint");
});

test("fails the read explicitly when an aggregate overflows the signed int64 range", async (t) => {
  const { store } = await makeStore(t);
  const huge = Number.MAX_SAFE_INTEGER;
  // 单行累计越过有符号 int64（约 1025 个 MAX_SAFE_INTEGER）后，SQLite 汇总降级为近似浮点。
  for (let i = 0; i < 1100; i++) record(store, { durationMs: huge });
  // 近似值不得当作“已确认”聚合：读取显式失败，由管理台既有的“暂不可用”状态承接。
  assert.throws(() => store.summary("all"), /64-bit/);
  assert.throws(() => store.query("all"), /64-bit/);
  assert.throws(() => store.employees(["alice"], "all"), /64-bit/);
});

test("all includes future-dated rows while 7d and 30d bound at today", async (t) => {
  const { store } = await makeStore(t); // fixedClock = CLOCK = 2026-03-15T23:59:59Z
  record(store, { startedAt: at("2026-03-15") });
  record(store, { modelId: "vm-future", startedAt: Date.parse("2026-03-16T10:00:00.000Z") });
  const all = store.query("all");
  assert.equal(all.fromDay, null);
  assert.equal(all.totals.requestCount, 2);
  assert.equal(store.summary("all").requestCount, 2);
  const week = store.query("7d");
  assert.equal(week.totals.requestCount, 1);
  assert.deepEqual(
    week.byDay.map(({ day }) => day),
    ["2026-03-15"],
  );
  assert.equal(store.query("30d").totals.requestCount, 1);
});

test("accepts durations beyond the former seven-day cap", async (t) => {
  const { store } = await makeStore(t);
  const eightDays = 8 * 24 * 60 * 60 * 1000;
  assert.equal(record(store, { durationMs: eightDays }), true);
  assert.equal(store.summary("all").durationMs, eightDays);
  // 任何安全非负整数耗时都接受；仅负数或非整数被拒。
  assert.equal(record(store, { modelId: "vm-max", durationMs: Number.MAX_SAFE_INTEGER }), true);
  assert.equal(record(store, { modelId: "vm-neg", durationMs: -1 }), false);
});

test("employees ignores ids outside the directory identity boundary", async (t) => {
  const { store } = await makeStore(t);
  record(store, { employeeId: "alice" });
  record(store, { employeeId: "bob" });
  const result = store.employees(["alice", "bob", "bad id!", "", "x".repeat(101)], "all");
  assert.deepEqual([...result.keys()].sort(), ["alice", "bob"]);
});

async function makeOwner(t, { tenantId = "tenant-a", clockMs = CLOCK, file } = {}) {
  const dir = file ? undefined : await mkdtemp(join(tmpdir(), "huilima-model-usage-"));
  const target = file ?? join(dir, "model-usage.sqlite");
  const owner = await openGatewayModelUsage(target, tenantId, { clockMs });
  t.after(async () => {
    await owner.close().catch(() => {});
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  return { dir, file: target, owner };
}

test("production owner records and reads back through the background writer", async (t) => {
  const { owner } = await makeOwner(t, { tenantId: "tenant-a" });
  const startedAt = at("2026-03-15");
  assert.equal(
    await owner.record({
      employeeId: "alice",
      modelId: "vm-x",
      protocol: "chat-completions",
      startedAt,
      durationMs: 5,
      outcome: "success",
      usage: {
        inputTokens: 10,
        outputTokens: 4,
        cacheReadInputTokens: 2,
        cacheCreationInputTokens: 0,
        cacheUsageKnown: true,
      },
    }),
    true,
  );
  const totals = await owner.summary("all");
  assert.equal(totals.requestCount, 1);
  assert.equal(totals.inputTokens, 10);
  assert.equal(totals.outputTokens, 4);
  assert.equal(totals.cacheUsageRequestCount, 1);
  const report = await owner.query("all");
  assert.equal(report.totals.requestCount, 1);
  assert.deepEqual(
    report.byEmployee.map((row) => row.employee),
    ["alice"],
  );
  const employees = await owner.employees(["alice"], "all");
  assert.ok(employees instanceof Map);
  assert.equal(employees.get("alice").requestCount, 1);
});

test("production owner returns exact BigInt for oversized cumulative totals", async (t) => {
  const { owner } = await makeOwner(t, { tenantId: "tenant-big" });
  const startedAt = at("2026-03-15");
  for (let i = 0; i < 3; i++)
    await owner.record({
      employeeId: "alice",
      modelId: "vm-x",
      protocol: "chat-completions",
      startedAt,
      durationMs: Number.MAX_SAFE_INTEGER,
      outcome: "success",
      usage: null,
    });
  const totals = await owner.summary("all");
  // 精确 BigInt 必须能跨 worker 边界结构化克隆回主线程。
  assert.equal(totals.durationMs, 3n * BigInt(Number.MAX_SAFE_INTEGER));
  assert.equal(typeof totals.durationMs, "bigint");
  assert.equal(totals.requestCount, 3);
  assert.equal(typeof totals.requestCount, "number");
});

test("production owner read rejects when an aggregate overflows the signed int64 range", async (t) => {
  const { owner } = await makeOwner(t, { tenantId: "tenant-oflow" });
  const startedAt = at("2026-03-15");
  const results = await Promise.all(
    Array.from({ length: 1100 }, () =>
      owner.record({
        employeeId: "alice",
        modelId: "vm-x",
        protocol: "chat-completions",
        startedAt,
        durationMs: Number.MAX_SAFE_INTEGER,
        outcome: "success",
        usage: null,
      }),
    ),
  );
  // 写入仍成功（溢出只影响聚合读取）。
  assert.equal(results.filter(Boolean).length, 1100);
  // worker 内读取因溢出抛错，facade 以 reject 呈现，管理台据此显示“暂不可用”。
  await assert.rejects(() => owner.summary("all"), /64-bit/);
  await assert.rejects(() => owner.query("all"), /64-bit/);
});

test("production owner settles every request immediately after the worker exits abnormally", async (t) => {
  const workerEvent = once(process, "worker");
  const { owner } = await makeOwner(t, { tenantId: "tenant-exit" });
  const [worker] = await workerEvent;
  const startedAt = at("2026-03-15");
  await owner.record({
    employeeId: "alice",
    modelId: "vm-x",
    protocol: "chat-completions",
    startedAt,
    durationMs: 1,
    outcome: "success",
    usage: null,
  });
  // 模拟非 close 的异常退出：worker 线程被强制终止。
  await worker.terminate();
  // 终止状态已保存：后续所有请求立即 reject（/exited/），不再悬挂关服或管理员读取。
  await assert.rejects(() => owner.summary("all"), /exited/);
  await assert.rejects(() => owner.query("all"), /exited/);
  await assert.rejects(() => owner.employees(["alice"], "all"), /exited/);
  await assert.rejects(
    () =>
      owner.record({
        employeeId: "alice",
        modelId: "vm-x",
        protocol: "chat-completions",
        startedAt,
        durationMs: 1,
        outcome: "success",
        usage: null,
      }),
    /exited/,
  );
  // 异常退出后 close 仍尽力排空并幂等完成。
  await owner.close();
  await owner.close();
});

test("production owner rejects invalid and oversized records at the facade", async (t) => {
  const { owner } = await makeOwner(t, { tenantId: "tenant-bound" });
  const base = {
    employeeId: "alice",
    modelId: "vm-x",
    protocol: "chat-completions",
    startedAt: at("2026-03-15"),
    durationMs: 1,
    outcome: "success",
  };
  assert.equal(await owner.record({ ...base, employeeId: "" }), false);
  assert.equal(await owner.record({ ...base, modelId: "m".repeat(513) }), false);
  assert.equal(await owner.record({ ...base, protocol: "unknown" }), false);
  assert.equal(await owner.record({ ...base, durationMs: -1 }), false);
  assert.equal((await owner.summary("all")).requestCount, 0);
});

test("production owner discards the whole receipt on an invalid optional cache value but keeps the request", async (t) => {
  const { owner } = await makeOwner(t, { tenantId: "tenant-cache" });
  assert.equal(
    await owner.record({
      employeeId: "alice",
      modelId: "vm-x",
      protocol: "chat-completions",
      startedAt: at("2026-03-15"),
      durationMs: 2,
      outcome: "success",
      usage: { inputTokens: 7, outputTokens: 3, cacheReadInputTokens: -1, cacheUsageKnown: false },
    }),
    true,
  );
  const totals = await owner.summary("all");
  assert.equal(totals.requestCount, 1);
  assert.equal(totals.usageRequestCount, 0);
  assert.equal(totals.inputTokens, 0);
});

test("production owner strips non-clonable usage values before writing", async (t) => {
  const { owner } = await makeOwner(t, { tenantId: "tenant-clone" });
  assert.equal(
    await owner.record({
      employeeId: "alice",
      modelId: "vm-x",
      protocol: "chat-completions",
      startedAt: at("2026-03-15"),
      durationMs: 2,
      outcome: "success",
      // 函数与嵌套对象不可结构化克隆；整份回执作废，但请求保留。
      usage: { inputTokens: () => 5, outputTokens: { nested: true }, cacheReadInputTokens: 1 },
    }),
    true,
  );
  const totals = await owner.summary("all");
  assert.equal(totals.requestCount, 1);
  assert.equal(totals.usageRequestCount, 0);
});

test("production owner serializes concurrent records without lost updates", async (t) => {
  const { owner } = await makeOwner(t, { tenantId: "tenant-serial" });
  const results = await Promise.all(
    Array.from({ length: 50 }, () =>
      owner.record({
        employeeId: "alice",
        modelId: "vm-x",
        protocol: "chat-completions",
        startedAt: at("2026-03-15"),
        durationMs: 1,
        outcome: "success",
        usage: null,
      }),
    ),
  );
  assert.equal(results.filter(Boolean).length, 50);
  assert.equal((await owner.summary("all")).requestCount, 50);
});

test("production owner close drains un-awaited writes and persists them", async (t) => {
  const { file, owner } = await makeOwner(t, { tenantId: "tenant-drain" });
  const base = {
    employeeId: "alice",
    modelId: "vm-x",
    protocol: "chat-completions",
    startedAt: at("2026-03-15"),
    outcome: "success",
    usage: null,
  };
  // 即发即忘：不 await 记录，直接 close；FIFO 排空后数据必须落账。
  owner.record({ ...base, durationMs: 3 });
  owner.record({ ...base, durationMs: 4 });
  await owner.close();
  const reader = modelUsageStore(file, "tenant-drain", () => CLOCK);
  try {
    const totals = reader.summary("all");
    assert.equal(totals.requestCount, 2);
    assert.equal(totals.durationMs, 7);
  } finally {
    reader.close();
  }
});

test("concurrent close returns the same drain promise", async (t) => {
  const { owner } = await makeOwner(t, { tenantId: "tenant-closeid" });
  const first = owner.close();
  const second = owner.close();
  assert.equal(first, second);
  await Promise.all([first, second]);
  await owner.close(); // 已完成后再关闭幂等。
});

test("production owner methods settle immediately after close", async (t) => {
  const { owner } = await makeOwner(t, { tenantId: "tenant-afterclose" });
  await owner.close();
  assert.equal(
    await owner.record({
      employeeId: "alice",
      modelId: "vm-x",
      protocol: "chat-completions",
      startedAt: at("2026-03-15"),
      durationMs: 1,
      outcome: "success",
    }),
    false,
  );
  await assert.rejects(() => owner.summary("all"), /closed/);
  await assert.rejects(() => owner.query("all"), /closed/);
  await assert.rejects(() => owner.employees(["alice"], "all"), /closed/);
  await assert.rejects(() => owner.transports("all"), /closed/);
});

test("records bounded per-transport stats separately without altering model_usage_daily", async (t) => {
  const { store } = await makeStore(t);
  record(store, { employeeId: "alice", modelId: "m1", protocol: "responses", transport: "websocket", durationMs: 12 });
  record(store, { employeeId: "alice", modelId: "m1", protocol: "responses", transport: "http-fallback", outcome: "failure", durationMs: 8 });
  record(store, { employeeId: "bob", modelId: "m1", protocol: "responses", transport: "http", durationMs: 5 });
  record(store, { employeeId: "alice", modelId: "m2", protocol: "responses", transport: "bogus-transport", durationMs: 3 });

  assert.equal(store.query("all").totals.requestCount, 4);
  const rows = store.transports("all");
  assert.deepEqual(rows, [
    { transport: "http", model: "m1", protocol: "responses", requestCount: 1, successCount: 1, failureCount: 0, cancelledCount: 0, durationMs: 5 },
    { transport: "http-fallback", model: "m1", protocol: "responses", requestCount: 1, successCount: 0, failureCount: 1, cancelledCount: 0, durationMs: 8 },
    { transport: "websocket", model: "m1", protocol: "responses", requestCount: 1, successCount: 1, failureCount: 0, cancelledCount: 0, durationMs: 12 },
  ]);
  assert.deepEqual(
    store.transports("all", "alice").map((row) => row.transport),
    ["http-fallback", "websocket"],
  );
});

test("production owner degrades when the ledger cannot be initialized", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "huilima-model-usage-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  // 缺失父目录使后台 DatabaseSync 打开失败；worker 应退出且进程不挂起。
  await assert.rejects(() =>
    openGatewayModelUsage(join(dir, "missing", "usage.sqlite"), "tenant-a", { clockMs: CLOCK }),
  );
  await assert.rejects(
    () => openGatewayModelUsage(join(dir, "usage.sqlite"), "BAD tenant!", { clockMs: CLOCK }),
    /Invalid tenantId/,
  );
});
