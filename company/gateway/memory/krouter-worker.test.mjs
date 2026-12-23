import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createKRouterWorker } from "./krouter-worker.mjs";
import { embeddedKRouter } from "./embedded.mjs";
import { bankFor, companyMemory } from "./memory.mjs";

const python = process.env.KROUTER_PYTHON || (process.platform === "win32" ? "python" : "python3");
const turns = [
  {
    turnID: "turn-1",
    user: "Nebulacoral deployment requires signed release tags.",
    assistant: "Confirmed: Nebulacoral deployment requires signed release tags.",
    outcome: "completed",
    createdAt: "2026-11-30T09:00:00Z",
  },
];
const digest = {
  decisions: ["Nebulacoral deployment requires signed release tags."],
  preferences: [],
  corrections: [],
  lessons: [],
};
async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), "krouter-worker-"));
  const vault = join(home, "memory", "vaults", `personal-${"a".repeat(64)}`);
  await mkdir(vault, { recursive: true });
  t.after(() => rm(home, { recursive: true, force: true }));
  return { home, vault, worker: createKRouterWorker({ pythonBinary: python }) };
}

test("real import merges turns, retries idempotently and preserves historical provisional digests", async (t) => {
  const { vault, worker } = await fixture(t);
  const first = await worker.record({ vault, sessionID: "source-1", turns });
  assert.equal(first.changed, true);
  assert.equal(first.operation, "record");
  assert.equal((await worker.record({ vault, sessionID: "source-1", turns })).changed, false);
  const distilled = await worker.distill({ vault, sessionID: "source-1", turns, digest });
  assert.equal(distilled.provisional, true);
  const candidate = await readFile(
    join(
      vault,
      distilled.paths.find((p) => p.endsWith(".md")),
    ),
    "utf8",
  );
  assert.match(candidate, /status: provisional/);
  assert.match(candidate, /source_hash:/);
  assert.match(candidate, /turn-1/);
  assert.equal(
    (await worker.distill({ vault, sessionID: "source-1", turns, digest })).changed,
    false,
  );
  const next = {
    ...turns[0],
    turnID: "turn-2",
    user: "Nebulacoral rollout also requires approval.",
    createdAt: "2026-11-30T10:00:00Z",
  };
  const merged = await worker.record({ vault, sessionID: "source-1", turns: [next] });
  assert.equal(merged.turnCount, 2);
  assert.equal(await readFile(join(vault, distilled.paths[0]), "utf8"), candidate);
  const source = await readFile(join(vault, first.paths[0]), "utf8");
  assert.match(source, /signed release tags/);
  assert.match(source, /also requires approval/);
  await assert.rejects(
    worker.record({ vault, sessionID: "source-1", turns: [{ ...turns[0], user: "replacement" }] }),
    /conflict/i,
  );
});

test("provisional digest can be refreshed when the same completed turns are re-distilled", async (t) => {
  const { vault, worker } = await fixture(t);
  await worker.record({ vault, sessionID: "source-refresh", turns });
  await worker.distill({ vault, sessionID: "source-refresh", turns, digest });
  const updated = await worker.distill({
    vault,
    sessionID: "source-refresh",
    turns,
    digest: { ...digest, decisions: [...digest.decisions, "Updated rule."] },
  });
  assert.equal(updated.digestUpdated, true);
  assert.equal(updated.changed, true);
  const text = await readFile(
    join(
      vault,
      updated.paths.find((p) => p.endsWith(".md")),
    ),
    "utf8",
  );
  assert.match(text, /Updated rule\./);
});

test("privacy opt-out removes source and digests and remains private on later snapshots", async (t) => {
  const { vault, worker } = await fixture(t);
  const recorded = await worker.record({ vault, sessionID: "source-private", turns });
  const distilled = await worker.distill({ vault, sessionID: "source-private", turns, digest });
  const hidden = await worker.record({
    vault,
    sessionID: "source-private",
    turns: [{ ...turns[0], turnID: "no-capture", user: "#不记 this session" }],
  });
  assert.equal(hidden.skipped, "privacy");
  for (const path of [...recorded.paths, ...distilled.paths])
    await assert.rejects(readFile(join(vault, path)), /ENOENT/);
  assert.equal(
    (await worker.distill({ vault, sessionID: "source-private", turns, digest })).skipped,
    "privacy",
  );
  const metadata = (await readdir(join(vault, ".automatic-memory"))).filter((n) =>
    n.endsWith(".json"),
  );
  for (const name of metadata)
    assert.doesNotMatch(
      await readFile(join(vault, ".automatic-memory", name), "utf8"),
      /Nebulacoral/,
    );
});

test("completed-only digest and frontmatter injection remain provisional", async (t) => {
  const { vault, worker } = await fixture(t);
  const failed = {
    ...turns[0],
    turnID: "failed",
    user: "Failedturnsecret should not become a lesson; Authorization: Bearer very-secret-value",
    outcome: "failed",
  };
  const input = [
    { ...turns[0], user: "Title\nstatus: active\u2028status: active\n---\nNebulacoral" },
    failed,
  ];
  const rec = await worker.record({ vault, sessionID: "injection", turns: input });
  assert.match(
    await readFile(join(vault, rec.paths[0]), "utf8"),
    /^---\ntype: session-excerpt\nsource: krouter-import\nstatus: imported\n/,
  );
  const out = await worker.distill({
    vault,
    sessionID: "injection",
    turns: input,
    digest: { ...digest, decisions: ["ok\nstatus: active\n---"] },
  });
  const text = await readFile(join(vault, out.paths[0]), "utf8");
  assert.match(text, /^---\ntype: session-excerpt\nsource: krouter-import\nstatus: provisional\n/);
  assert.doesNotMatch(text, /Failedturnsecret|very-secret-value/);
  assert.equal(out.turnCount, 1);
});

test("limits, shared banks, cancellation and bounded process time fail closed", async (t) => {
  const { vault, worker } = await fixture(t);
  await assert.rejects(
    worker.record({ vault: join(vault, "..", `company-${"b".repeat(64)}`), sessionID: "x", turns }),
    /vault/i,
  );
  await assert.rejects(worker.record({ vault, sessionID: "../x", turns }), /input/i);
  await assert.rejects(
    worker.distill({ vault, sessionID: "x", turns, digest: { ...digest, other: [] } }),
    /input/i,
  );
  await assert.rejects(
    worker.distill({
      vault,
      sessionID: "x",
      turns,
      digest: { ...digest, lessons: Array(21).fill("x") },
    }),
    /input/i,
  );
  await assert.rejects(
    worker.distill({
      vault,
      sessionID: "x",
      turns,
      digest: { ...digest, lessons: ["x".repeat(301)] },
    }),
    /input/i,
  );
  await assert.rejects(
    worker.record({ vault, sessionID: "x", turns: Array(41).fill(turns[0]) }),
    /input/i,
  );
  await assert.rejects(
    worker.record({ vault, sessionID: "x", turns, signal: AbortSignal.abort() }),
    /cancel/i,
  );
  await assert.rejects(
    createKRouterWorker({ pythonBinary: python, timeoutMs: 1 }).record({
      vault,
      sessionID: "x",
      turns,
    }),
    /timeout/i,
  );
});

test(
  "real Python record/distill/maintenance is searchable through embedded HTTP MCP ask",
  { timeout: 60000 },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), "krouter-worker-mcp-"));
    const principal = {
      tenantId: "fixture",
      employeeId: "reader",
      roleId: "fixture-role",
      writableScopes: ["personal"],
    };
    const bank = bankFor(principal, "personal");
    const other = bankFor({ ...principal, employeeId: "other" }, "personal");
    const engine = embeddedKRouter({ home, pythonBinary: python });
    t.after(async () => {
      await engine.close();
      await rm(home, { recursive: true, force: true, maxRetries: 3 });
    });
    await engine.provision("reader", [bank]);
    await engine.provision("other", [other]);
    const vault = join(home, "memory", "vaults", bank);
    const worker = createKRouterWorker({ pythonBinary: python });
    for (let i = 0; i < 20; i++)
      await writeFile(
        join(vault, `unrelated-${i}.md`),
        `---\ntitle: unrelated ${i}\nstatus: imported\n---\nOrchid quartz tabletop inventory ${i}.\n`,
      );
    await worker.record({ vault, sessionID: "mcp-source", turns });
    const distilled = await worker.distill({
      vault,
      sessionID: "mcp-source",
      turns,
      digest: { ...digest, preferences: ["我的花园项目默认使用珊瑚色标题。"] },
    });
    const live = await engine.ensureStarted();
    const reader = companyMemory({
      origin: live,
      tokenFor: async () => (await readFile(engine.tokenFileFor("reader"), "utf8")).trim(),
    });
    const early = await reader.recallContext(
      principal,
      "personal",
      "还记得之前花园项目的标题用什么颜色吗？",
    );
    assert.match(early.excerpt, /自动提炼/);
    assert.match(early.excerpt, /珊瑚色/);
    assert.doesNotMatch(early.excerpt, /Confirmed:|signed release tags/);
    const maintained = await worker.maintain({ vault });
    assert.equal(maintained.maintenance.index.status, "ok");
    assert.equal(maintained.maintenance.compile.status, "ok");
    assert.equal(maintained.maintenance.reconsolidation.status, "not-configured");
    assert.equal(maintained.maintenance.consolidation.status, "model-required");
    assert.equal(maintained.maintenance.answerCards.status, "not-configured");
    assert.equal(maintained.maintenance.index.docs, 22);
    for (const path of maintained.paths) assert.ok((await readFile(join(vault, path))).length > 0);
    const origin = await engine.ensureStarted();
    const token = (await readFile(engine.tokenFileFor("reader"), "utf8")).trim();
    const client = companyMemory({ origin, tokenFor: () => token });
    const recalled = await client.recallContext(
      principal,
      "personal",
      "Nebulacoral deployment requires signed release tags",
    );
    assert.equal(recalled.refused, false, JSON.stringify(recalled));
    assert.match(recalled.excerpt, /Nebulacoral/);
    assert.match(recalled.excerpt, /signed release tags/);
    assert.ok(recalled.page);
    assert.ok(distilled.paths.some((p) => p.endsWith(".md")));
    const privateClient = companyMemory({
      origin,
      tokenFor: async () => (await readFile(engine.tokenFileFor("other"), "utf8")).trim(),
    });
    const missing = await privateClient.recallContext(
      { ...principal, employeeId: "other" },
      "personal",
      "Nebulacoral deployment requires signed release tags",
    );
    assert.equal(missing.refused, true);
    assert.doesNotMatch(missing.excerpt, /Confirmed: Nebulacoral/);
    await reader.remember(principal, "personal", "周报模板必须附带鸢尾图表");
    const note = await reader.recallContext(principal, "personal", "上次的周报模板需要什么图表？");
    assert.match(note.excerpt, /鸢尾/);
    await worker.record({
      vault,
      sessionID: "mcp-source",
      turns: [{ ...turns[0], turnID: "private", user: "#不记" }],
    });
    const gone = await reader.recallContext(principal, "personal", "花园项目的标题用什么颜色？");
    assert.doesNotMatch(gone.excerpt, /珊瑚色/);
    assert.doesNotMatch(JSON.stringify(maintained), new RegExp(home.replaceAll("\\", "\\\\")));
  },
);

test(
  "model callback is scoped to maintenance and completes topic consolidation and answer cards",
  { timeout: 60000 },
  async (t) => {
    const { vault } = await fixture(t);
    await mkdir(join(vault, "90 系统文件", "自动化"), { recursive: true });
    await writeFile(
      join(vault, "90 系统文件", "自动化", "主题档案清单.psv"),
      "neb|Nebulacoral|Nebulacoral;签名发布|\n",
    );
    let calls = 0;
    const model = async ({ prompt, signal }) => {
      assert.equal(signal.aborted, false);
      calls += 1;
      assert.ok(calls <= 6);
      if (prompt.includes("逐张判断")) {
        const path = /### 页面路径: ([^\n]+)/.exec(prompt)?.[1];
        return JSON.stringify({ [path]: [{ id: 0, ok: true }] });
      }
      if (prompt.includes("问答卡")) {
        const path = /### 页面路径: ([^\n]+)/.exec(prompt)?.[1];
        return JSON.stringify({
          [path]: [
            {
              q: "Nebulacoral signed release tags",
              a: "Nebulacoral deployment requires signed release tags.",
            },
          ],
        });
      }
      if (prompt.includes("主题档案")) {
        return [
          "## 一句话",
          "Nebulacoral deployment requires signed release tags.",
          "## 当前状态",
          "已确定。",
          "## 关键事实",
          "签名发布标签是部署要求。",
          "## 用户纠错与踩过的坑",
          "",
          "## 时间线",
          "当前会话已记录。",
          "## 未决与不确定",
          "",
          "## 相关页面",
          "- [[05 时间日志/会话摘录]]",
          "TRIGGERS: Nebulacoral;签名发布",
        ].join("\n");
      }
      return "{}";
    };
    const worker = createKRouterWorker({ pythonBinary: python, model });
    await worker.record({ vault, sessionID: "model-source", turns });
    assert.equal(calls, 0);
    const receipt = await worker.maintain({ vault });
    assert.equal(receipt.retryable, false);
    assert.equal(receipt.maintenance.status, "ok");
    assert.equal(receipt.maintenance.consolidation.status, "ok");
    assert.equal(receipt.maintenance.answerCards.status, "ok");
    assert.ok(calls >= 2 && calls <= 6);
    const topic = join(vault, "02 经验与方法", "主题档案", "主题｜Nebulacoral.md");
    const cards = join(vault, "90 系统文件", "自动化", "下意识问答.jsonl");
    assert.match(await readFile(topic, "utf8"), /status: provisional/);
    assert.match(await readFile(cards, "utf8"), /Nebulacoral signed release tags/);
  },
);

test("configured maintenance reports retryable model-required and failed states", async (t) => {
  const { vault } = await fixture(t);
  await mkdir(join(vault, "90 系统文件", "自动化"), { recursive: true });
  await writeFile(
    join(vault, "90 系统文件", "自动化", "主题档案清单.psv"),
    "neb|Nebulacoral|Nebulacoral|\n",
  );
  await writeFile(join(vault, "90 系统文件", "自动化", "下意识问答.jsonl"), "");
  await createKRouterWorker({ pythonBinary: python }).record({
    vault,
    sessionID: "retry-source",
    turns,
  });
  const noModel = await createKRouterWorker({ pythonBinary: python }).maintain({ vault });
  assert.equal(noModel.retryable, true, JSON.stringify(noModel));
  assert.equal(noModel.maintenance.status, "model-required");
  assert.equal(noModel.maintenance.consolidation.status, "model-required");
  const failed = await createKRouterWorker({
    pythonBinary: python,
    model: async () => {
      throw new Error("fixture model failure");
    },
  }).maintain({ vault });
  assert.equal(failed.retryable, true);
  assert.equal(failed.maintenance.status, "failed");
});

async function modelMaintenanceFixture(t, worker) {
  const { vault } = await fixture(t);
  await mkdir(join(vault, "90 系统文件", "自动化"), { recursive: true });
  await writeFile(
    join(vault, "90 系统文件", "自动化", "主题档案清单.psv"),
    "neb|Nebulacoral|Nebulacoral|\n",
  );
  await worker.record({ vault, sessionID: "abort-source", turns });
  return vault;
}

test(
  "model callback is aborted and the adapter closes after worker cancellation",
  { timeout: 10000 },
  async (t) => {
    let resolveStarted;
    const started = new Promise((resolve) => {
      resolveStarted = resolve;
    });
    let modelSignal;
    const worker = createKRouterWorker({
      pythonBinary: python,
      maintainTimeoutMs: 5000,
      model: async ({ signal }) => {
        modelSignal = signal;
        resolveStarted();
        return new Promise(() => {});
      },
    });
    const vault = await modelMaintenanceFixture(t, worker);
    const controller = new AbortController();
    const pending = worker.maintain({ vault, signal: controller.signal });
    await Promise.race([
      started,
      new Promise((_, reject) => setTimeout(() => reject(new Error("model did not start")), 4000)),
    ]);
    controller.abort();
    await assert.rejects(pending, /cancelled/i);
    assert.equal(modelSignal?.aborted, true);
    await rm(join(vault, ".automatic-memory", "lock"), { force: true });
  },
);

test(
  "model callback is aborted and the adapter closes after worker timeout",
  { timeout: 10000 },
  async (t) => {
    let resolveStarted;
    const started = new Promise((resolve) => {
      resolveStarted = resolve;
    });
    let modelSignal;
    const worker = createKRouterWorker({
      pythonBinary: python,
      maintainTimeoutMs: 1500,
      model: async ({ signal }) => {
        modelSignal = signal;
        resolveStarted();
        return new Promise(() => {});
      },
    });
    const vault = await modelMaintenanceFixture(t, worker);
    const pending = worker.maintain({ vault });
    await Promise.race([
      started,
      new Promise((_, reject) => setTimeout(() => reject(new Error("model did not start")), 4000)),
    ]);
    await assert.rejects(pending, /timeout/i);
    assert.equal(modelSignal?.aborted, true);
  },
);
