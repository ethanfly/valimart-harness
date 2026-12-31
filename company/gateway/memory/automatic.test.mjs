import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAutomaticMemory, MAX_DISTILL_ATTEMPTS } from "./automatic.mjs";

const person = {
  tenantId: "tenant",
  employeeId: "alice",
  roleId: "ops",
  writableScopes: ["personal"],
};
const turn = {
  sessionID: "session-1",
  turnID: "turn-1",
  user: "以后发布需要先验证回滚。",
  assistant: "已记录发布规则。",
  outcome: "completed",
};
async function fixture(t, options = {}) {
  const home = await mkdtemp(join(tmpdir(), "auto-memory-"));
  const calls = [];
  const worker = Object.fromEntries(
    ["record", "distill", "maintain"].map((operation) => [
      operation,
      async (input) => {
        calls.push({ operation, ...input });
        return { operation, changed: true };
      },
    ]),
  );
  const automation = createAutomaticMemory({
    file: join(home, "automatic.sqlite"),
    tenantId: "tenant",
    memory: {
      recall: async (_p, scope) => ({
        scope,
        refused: false,
        page: `${scope} source`,
        how: "fixture",
        confidence: "high",
      }),
    },
    worker,
    vaultFor: async (p) => join(home, p.employeeId),
    principalFor: (id) => ({ ...person, employeeId: id }),
    distill: async () => ({
      decisions: ["发布前验证回滚"],
      preferences: [],
      corrections: [],
      lessons: [],
    }),
    ...options,
  });
  t.after(async () => {
    await automation.close();
    await rm(home, { recursive: true, force: true });
  });
  return { automation, calls, home };
}
test("automatic recall is scoped, bounded, and unavailable banks do not block others", async (t) => {
  const { automation } = await fixture(t, {
    memory: {
      recall: async (_p, scope) => {
        if (scope === "role") throw Error("private error");
        return { scope, refused: scope === "company", page: "a".repeat(9000) };
      },
    },
  });
  const result = await automation.recall(person, { sessionID: "s", turnID: "t", query: "发布" });
  assert.deepEqual(
    result.memories.map((m) => m.scope),
    ["personal"],
  );
  assert.ok(result.memories[0].page.length <= 6000);
});
test(
  "the gateway returns partial hits before the client's 6.5s automatic deadline",
  { timeout: 9000 },
  async (t) => {
    const keep = setTimeout(() => {}, 8000);
    t.after(() => clearTimeout(keep));
    const { automation } = await fixture(t, {
      memory: {
        recall: async (_principal, scope, _query, signal) => {
          if (scope === "company") return { scope, page: "company.md" };
          return new Promise((done) =>
            signal.addEventListener("abort", () => done(null), { once: true }),
          );
        },
      },
    });
    const caller = AbortSignal.timeout(6500);
    const result = await automation.recall(
      person,
      { sessionID: "slow", turnID: "turn", query: "发布" },
      caller,
    );
    assert.equal(caller.aborted, false);
    assert.deepEqual(
      result.memories.map((hit) => hit.scope),
      ["company"],
    );
  },
);

test("one expired bank preserves earlier personal hits, but caller cancellation discards all", async (t) => {
  const { automation } = await fixture(t, {
    recallTimeoutMs: 30,
    memory: {
      recall: async (_p, scope, _q, signal) => {
        if (scope === "personal") return { scope, page: "retained" };
        return new Promise((resolve) =>
          signal.addEventListener("abort", () => resolve(null), { once: true }),
        );
      },
    },
  });
  const request = { sessionID: "s", turnID: "t", query: "发布" };
  const keep = setTimeout(() => {}, 8000);
  t.after(() => clearTimeout(keep));
  assert.equal((await automation.recall(person, request)).memories[0]?.page, "retained");
  assert.deepEqual(
    (await automation.recall(person, request, AbortSignal.timeout(10))).memories,
    [],
  );
});
test(
  "an uninterruptible launch or receipt cannot hold a completed range past its budget",
  { timeout: 2500 },
  async (t) => {
    const keep = setTimeout(() => {}, 2300);
    t.after(() => clearTimeout(keep));
    for (const stalled of ["lookup", "receipt"]) {
      const { automation } = await fixture(t, {
        recallTimeoutMs: 40,
        memory: {
          recall: async (_principal, scope) => {
            if (stalled === "lookup" && scope === "role") return new Promise(() => {});
            return { scope, page: scope + ".md" };
          },
        },
        worker: { recordRecall: async () => new Promise(() => {}) },
      });
      const caller = AbortSignal.timeout(800);
      const result = await automation.recall(
        person,
        { sessionID: stalled, turnID: "turn", query: "发布" },
        caller,
      );
      assert.ok(!caller.aborted);
      assert.ok(result.memories.some((hit) => hit.scope === "company"));
    }
  },
);

test("durable admission is idempotent and conflicting contents fail closed", async (t) => {
  const { automation, calls } = await fixture(t);
  assert.equal(automation.record(person, turn).accepted, true);
  assert.equal(automation.record(person, turn).duplicate, true);
  assert.throws(
    () => automation.record(person, { ...turn, user: "different" }),
    (e) => e.status === 409,
  );
  await automation.flush();
  assert.equal(calls.filter((c) => c.operation === "record").length, 1);
  assert.equal(calls[0].turns.length, 1);
  assert.match(
    calls[0].turns[0].createdAt,
    /^\d{4}-\d{2}-\d{2}T.*Z$/,
    "Python worker contract requires an ISO UTC timestamp, not SQLite milliseconds",
  );
  assert.equal(calls.filter((c) => c.operation === "distill").length, 0);
  automation.seal(person, { sessionID: turn.sessionID });
  await automation.flush();
  assert.equal(calls.filter((c) => c.operation === "distill").length, 1);
});
test("employee keys isolate identical session IDs and never authorize shared writes", async (t) => {
  const { automation, calls } = await fixture(t);
  automation.record(person, turn);
  automation.record({ ...person, employeeId: "bob" }, turn);
  await automation.flush();
  const imports = calls.filter((c) => c.operation === "record");
  assert.equal(imports.length, 2);
  assert.notEqual(imports[0].vault, imports[1].vault);
  assert.equal(automation.status(person).turns, 1);
});
test("disabled and private turns are not stored, credentials are redacted before persistence", async (t) => {
  const { automation, calls } = await fixture(t);
  assert.equal(automation.record(person, { ...turn, user: "#不记 secret" }).accepted, false);
  automation.configure({ record: false });
  assert.equal(automation.record(person, turn).accepted, false);
  automation.configure({ record: true });
  automation.record(person, {
    ...turn,
    sessionID: "public-session",
    user: "api_key=sk-do-not-retain-this-value",
  });
  await automation.flush();
  assert.ok(!JSON.stringify(calls).includes("sk-do-not-retain-this-value"));
  assert.equal(automation.status(person).turns, 1);
  automation.record(person, {
    ...turn,
    sessionID: "public-session",
    turnID: "private-marker",
    user: "#不记 后续不再记录",
  });
  assert.equal(automation.status(person).pendingRecord, 0);
  assert.equal(automation.status(person).pendingDistill, 0);
});
test("failed distillation remains retryable and manual maintenance retries without dropping records", async (t) => {
  let fail = true;
  const { automation, calls } = await fixture(t, {
    distill: async () => {
      if (fail) throw Error("secret upstream error");
      return { decisions: ["回滚"], preferences: [], corrections: [], lessons: [] };
    },
  });
  automation.record(person, turn);
  automation.seal(person, { sessionID: turn.sessionID });
  await automation.flush();
  assert.equal(automation.status(person).pendingDistill, 1);
  assert.ok(!JSON.stringify(automation.status(person)).includes("secret"));
  fail = false;
  automation.runNow();
  await automation.flush();
  assert.equal(automation.status(person).pendingDistill, 0);
  assert.ok(calls.some((c) => c.operation === "maintain"));
});

test("retains old turns for idempotency and complete chunk snapshots", async (t) => {
  let now = Date.now();
  const { automation } = await fixture(t, { clock: () => now });
  automation.record(person, turn);
  automation.seal(person, { sessionID: turn.sessionID });
  await automation.flush();
  now += 31 * 24 * 3600000;
  automation.runNow();
  await automation.flush();
  assert.deepEqual(automation.record(person, turn), { accepted: true, duplicate: true });
  assert.equal(automation.status(person).turns, 1);
});

test("disabled distillation does not starve recording", async (t) => {
  const recorded = [];
  const worker = {
    record: async (input) => {
      recorded.push(input.turns[0].user);
    },
    distill: async () => {},
    maintain: async () => ({ maintenance: { status: "ok" } }),
  };
  const { automation } = await fixture(t, { worker });
  automation.configure({ distill: false });
  for (let i = 0; i < 65; i++)
    automation.record(person, {
      ...turn,
      sessionID: "old-" + i,
      turnID: "old-turn-" + i,
      user: "old",
    });
  await automation.flush();
  automation.record(person, { ...turn, sessionID: "late", turnID: "late-turn", user: "late" });
  await automation.flush();
  assert.ok(recorded.includes("late"));
});

test("filters idle chunks before the bounded work queue", async (t) => {
  let now = Date.now();
  const distilled = [];
  const worker = {
    record: async () => {},
    distill: async (input) => {
      distilled.push(input.turns[0].user);
    },
    maintain: async () => ({ maintenance: { status: "ok" } }),
  };
  const { automation } = await fixture(t, { clock: () => ++now, worker });
  for (let i = 0; i < 65; i++)
    automation.record(person, {
      ...turn,
      sessionID: "idle-" + i,
      turnID: "idle-turn-" + i,
      user: "idle",
    });
  automation.record(person, { ...turn, sessionID: "ready", turnID: "ready-turn", user: "ready" });
  await automation.flush();
  assert.deepEqual(distilled, []);
  automation.seal(person, { sessionID: "ready" });
  await automation.flush();
  assert.deepEqual(distilled, ["ready"]);
});

test("does not mark maintenance success when the worker asks for retry", async (t) => {
  const receipts = [
    { maintenance: { status: "model-required", retryable: true } },
    { maintenance: { status: "failed", retryable: true } },
    { maintenance: { status: "ok" } },
  ];
  const worker = {
    record: async () => {},
    distill: async () => {},
    maintain: async () => receipts.shift(),
  };
  const { automation } = await fixture(t, { worker });
  automation.record(person, turn);
  await automation.flush();
  assert.equal(automation.status(person).lastMaintenance, null);
  assert.equal(automation.status(person).error, "maintenance-model-required");
  automation.runNow();
  await automation.flush();
  assert.equal(automation.status(person).lastMaintenance, null);
  assert.equal(automation.status(person).error, "maintenance-failed");
  automation.runNow();
  await automation.flush();
  assert.ok(automation.status(person).lastMaintenance);
  assert.equal(automation.status(person).error, null);
});

test("restart resumes accepted work from disk", async (t) => {
  const { automation, home, calls } = await fixture(t);
  automation.record(person, turn);
  await automation.close();
  const reopened = createAutomaticMemory({
    file: join(home, "automatic.sqlite"),
    tenantId: "tenant",
    memory: {},
    worker: {
      record: async (input) => {
        calls.push(input);
      },
      maintain: async () => {},
    },
    vaultFor: async () => home,
    principalFor: () => person,
  });
  try {
    await reopened.flush();
    assert.equal(reopened.status(person).pendingRecord, 0);
    assert.ok(calls.length > 0);
  } finally {
    await reopened.close();
  }
});

for (const stage of ["record", "model", "distill"])
  test(`privacy exclusion cancels active ${stage} and never marks distillation successful`, async (t) => {
    let entered, release;
    const started = new Promise((resolve) => {
      entered = resolve;
    });
    const held = new Promise((resolve) => {
      release = resolve;
    });
    let modelCalls = 0;
    let candidateCommits = 0;
    let activeSignal;
    const pause = async (signal) => {
      activeSignal = signal;
      entered();
      await held;
      signal.throwIfAborted();
    };
    const { automation } = await fixture(t, {
      worker: {
        record: async ({ signal }) => {
          if (stage === "record") await pause(signal);
        },
        distill: async ({ signal }) => {
          if (stage === "distill") await pause(signal);
          signal.throwIfAborted();
          candidateCommits++;
        },
        maintain: async () => ({ status: "ok" }),
      },
      distill: async (_turns, signal) => {
        modelCalls++;
        if (stage === "model") await pause(signal);
        return { decisions: ["先检查回滚"], preferences: [], corrections: [], lessons: [] };
      },
    });
    automation.configure({ maintain: false });
    automation.record(person, turn);
    automation.seal(person, { sessionID: turn.sessionID });
    const flush = automation.flush();
    await started;
    automation.record(person, {
      ...turn,
      turnID: "exclusion",
      user: "#不记",
      assistant: "",
      outcome: "cancelled",
    });
    assert.equal(activeSignal.aborted, true);
    release();
    await flush;
    assert.equal(candidateCommits, 0);
    if (stage === "record") assert.equal(modelCalls, 0);
    assert.equal(automation.status(person).lastDistill, null);
    assert.equal(automation.status(person).error, null);
    assert.deepEqual(
      await automation.recall(person, {
        sessionID: turn.sessionID,
        turnID: "later",
        query: "回滚",
      }),
      { enabled: false, memories: [] },
    );
  });

test("successful maintenance does not hide a failed pending recording", async (t) => {
  const { automation } = await fixture(t, {
    worker: {
      record: async () => {
        throw new Error("fixture failed write");
      },
      distill: async () => {},
      maintain: async () => ({ status: "ok" }),
    },
  });
  automation.record(person, turn);
  await automation.flush();
  assert.ok(automation.status(person).lastMaintenance);
  assert.equal(automation.status(person).pendingRecord, 1);
  assert.equal(automation.status(person).error, "record-failed");
});

test("only personal recall outcomes enter the per-person reconsolidation log", async (t) => {
  const receipts = [];
  const { automation } = await fixture(t, {
    worker: { recordRecall: async (input) => receipts.push(input) },
    memory: {
      recall: async (_principal, scope) => ({
        scope,
        refused: scope === "personal",
        page: `${scope}.md`,
        confidence: "low",
      }),
    },
  });
  const request = { sessionID: "s", turnID: "t", query: "发布 api_key=sk-private-query" };
  await automation.recall(person, request);
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].page, "personal.md");
  assert.equal(receipts[0].refused, true);
  assert.equal(receipts[0].confidence, "low");
  assert.ok(!receipts[0].query.includes("sk-private-query"));
  automation.configure({ record: false });
  await automation.recall(person, { ...request, turnID: "t2" });
  assert.equal(receipts.length, 1);
  automation.configure({ record: true });
  await automation.recall({ ...person, writableScopes: [] }, { ...request, turnID: "t3" });
  assert.equal(receipts.length, 1);
});

test("private markers cancel an in-flight recall receipt and suppress further recall", async (t) => {
  let entered;
  let aborted = false;
  const started = new Promise((done) => {
    entered = done;
  });
  const { automation } = await fixture(t, {
    worker: {
      recordRecall: async ({ signal }) => {
        entered();
        await new Promise((done) =>
          signal.addEventListener(
            "abort",
            () => {
              aborted = true;
              done();
            },
            { once: true },
          ),
        );
      },
    },
  });
  const pending = automation.recall(person, {
    sessionID: turn.sessionID,
    turnID: "recall",
    query: "发布",
  });
  await started;
  automation.record(person, { ...turn, user: "#不记", assistant: "" });
  assert.deepEqual(await pending, { enabled: true, memories: [] });
  assert.equal(aborted, true);
  assert.deepEqual(
    await automation.recall(person, { sessionID: turn.sessionID, turnID: "again", query: "发布" }),
    {
      enabled: false,
      memories: [],
    },
  );
});

test("saved maintenance model survives restart and an older settings payload", async (t) => {
  const { automation, home } = await fixture(t);
  assert.equal(automation.settings().maintenanceModelId, null);
  automation.configure({ maintenanceModelId: "maintenance-only" });
  await automation.close();

  const legacy = new DatabaseSync(join(home, "automatic.sqlite"));
  legacy
    .prepare("UPDATE auto_memory_settings SET payload=? WHERE tenant=?")
    .run(JSON.stringify({ recall: false, intervalHours: 6 }), "tenant");
  legacy.close();

  const reopened = createAutomaticMemory({
    file: join(home, "automatic.sqlite"),
    tenantId: "tenant",
    worker: { maintain: async () => ({ maintenance: { status: "ok" } }) },
    vaultFor: async () => home,
    principalFor: () => person,
  });
  try {
    assert.deepEqual(reopened.settings(), {
      recall: false,
      decision: true,
      record: true,
      distill: true,
      maintain: true,
      intervalHours: 6,
      maintenanceModelId: null,
      decisionModelId: null,
      decisionDisableThinking: true,
      maintenanceDisableThinking: false,
    });
    reopened.configure({
      maintenanceModelId: "maintenance-only",
      decisionModelId: "fast-judge",
      decisionDisableThinking: false,
      maintenanceDisableThinking: true,
    });
    assert.equal(reopened.settings().maintenanceModelId, "maintenance-only");
    assert.equal(reopened.settings().decisionModelId, "fast-judge");
    assert.equal(reopened.settings().decisionDisableThinking, false);
    assert.equal(reopened.settings().maintenanceDisableThinking, true);
  } finally {
    await reopened.close();
  }

  const restarted = createAutomaticMemory({
    file: join(home, "automatic.sqlite"),
    tenantId: "tenant",
    worker: { maintain: async () => ({ maintenance: { status: "ok" } }) },
    vaultFor: async () => home,
    principalFor: () => person,
  });
  try {
    assert.equal(restarted.settings().maintenanceModelId, "maintenance-only");
    assert.equal(restarted.settings().decisionModelId, "fast-judge");
    assert.equal(restarted.settings().decisionDisableThinking, false);
    assert.equal(restarted.settings().maintenanceDisableThinking, true);
    assert.equal(restarted.settings().recall, false);
    assert.equal(restarted.settings().intervalHours, 6);
  } finally {
    await restarted.close();
  }
});

test("scheduled and manual maintenance pin the saved model and pick up the next change", async (t) => {
  const pins = [];
  const { automation } = await fixture(t, {
    worker: {
      record: async () => {},
      distill: async () => {},
      maintain: async ({ maintenanceModelId, disableThinking }) => {
        pins.push([maintenanceModelId, disableThinking]);
        return { maintenance: { status: "ok" } };
      },
    },
  });
  automation.record(person, turn);
  await automation.flush();
  assert.deepEqual(pins, [[null, false]]);

  automation.configure({ maintenanceModelId: "maintenance-only", maintenanceDisableThinking: true });
  automation.runNow();
  await automation.flush();
  automation.configure({ maintenanceModelId: "maintenance-next", maintenanceDisableThinking: false });
  automation.runNow();
  await automation.flush();
  assert.deepEqual(pins, [
    [null, false],
    ["maintenance-only", true],
    ["maintenance-next", false],
  ]);
});

test("session distillation uses the saved maintenance model and picks up changes", async (t) => {
  const pins = [];
  const { automation } = await fixture(t, {
    distill: async (_turns, _signal, maintenanceModelId, options) => {
      pins.push([maintenanceModelId, options?.disableThinking]);
      return { decisions: ["规则"], preferences: [], corrections: [], lessons: [] };
    },
  });
  automation.record(person, turn);
  automation.seal(person, { sessionID: turn.sessionID });
  await automation.flush();
  assert.deepEqual(pins, [[null, false]]);

  automation.configure({ maintenanceModelId: "maintenance-only", maintenanceDisableThinking: true });
  automation.record(person, { ...turn, turnID: "turn-2", user: "第二条规则" });
  automation.seal(person, { sessionID: turn.sessionID });
  await automation.flush();
  assert.deepEqual(pins, [
    [null, false],
    ["maintenance-only", true],
  ]);

  automation.configure({ maintenanceModelId: "maintenance-next", maintenanceDisableThinking: false });
  automation.record(person, { ...turn, turnID: "turn-3", user: "第三条规则" });
  automation.seal(person, { sessionID: turn.sessionID });
  await automation.flush();
  assert.deepEqual(pins, [
    [null, false],
    ["maintenance-only", true],
    ["maintenance-next", false],
  ]);
});

test("repeated distillation failures are skipped and do not starve other chunks", async (t) => {
  let now = Date.now();
  let fail = true;
  const distilled = [];
  const { automation } = await fixture(t, {
    clock: () => now,
    distill: async (turns, _signal, maintenanceModelId) => {
      distilled.push({ user: turns[0]?.user, maintenanceModelId });
      if (fail) throw new Error("invalid digest");
      return { decisions: ["ok"], preferences: [], corrections: [], lessons: [] };
    },
  });
  automation.record(person, {
    ...turn,
    sessionID: "stuck",
    turnID: "stuck-turn",
    user: "stuck",
  });
  automation.seal(person, { sessionID: "stuck" });
  await automation.flush();
  for (let attempt = 1; attempt < MAX_DISTILL_ATTEMPTS; attempt++) {
    now += 3600000;
    await automation.flush();
  }
  assert.equal(distilled.length, MAX_DISTILL_ATTEMPTS);
  assert.equal(automation.status(person).pendingDistill, 1);
  assert.equal(automation.status(person).error, "distill-failed");

  now += 3600000;
  await automation.flush();
  assert.equal(
    distilled.length,
    MAX_DISTILL_ATTEMPTS,
    "exhausted chunk is skipped without another model call",
  );
  const skipped = automation.status(person);
  assert.equal(skipped.pendingDistill, 0);
  assert.equal(skipped.skipped, 1);
  assert.equal(skipped.error, "distill-skipped");

  fail = false;
  automation.record(person, {
    ...turn,
    sessionID: "healthy",
    turnID: "healthy-turn",
    user: "healthy",
  });
  automation.seal(person, { sessionID: "healthy" });
  await automation.flush();
  assert.ok(distilled.some((entry) => entry.user === "healthy"));
});

test("employee status omits the maintenance model while admin status keeps it", async (t) => {
  const { automation } = await fixture(t);
  automation.configure({ maintenanceModelId: "maintenance-only", intervalHours: 6 });
  const employee = automation.status(person);
  assert.equal(Object.hasOwn(employee.settings, "maintenanceModelId"), false);
  assert.equal(Object.hasOwn(employee.settings, "decisionModelId"), false);
  assert.equal(Object.hasOwn(employee.settings, "decisionDisableThinking"), false);
  assert.equal(Object.hasOwn(employee.settings, "maintenanceDisableThinking"), false);
  assert.deepEqual(employee.settings, {
    recall: true,
    record: true,
    distill: true,
    maintain: true,
    intervalHours: 6,
  });
  assert.equal(automation.adminStatus().settings.maintenanceModelId, "maintenance-only");
});

test("bounded maintenance backlog defers the next batch without reporting failure or success", async (t) => {
  let batches = 0;
  const { automation } = await fixture(t, {
    worker: {
      record: async () => {},
      distill: async () => {},
      maintain: async () =>
        ++batches === 1
          ? {
              retryable: true,
              maintenance: { status: "retryable", consolidation: { status: "pending" } },
            }
          : { maintenance: { status: "ok" } },
    },
  });
  automation.record(person, turn);
  await automation.flush();
  const partial = automation.status(person);
  assert.equal(partial.error, "maintenance-pending");
  assert.equal(partial.lastMaintenance, null);
  await automation.flush();
  assert.equal(batches, 1);
  automation.runNow();
  await automation.flush();
  assert.equal(automation.status(person).error, null);
  assert.ok(automation.status(person).lastMaintenance);
});
