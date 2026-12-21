import assert from "node:assert/strict";
import { cp, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createKRouterWorker } from "./krouter-worker.mjs";

const python = process.env.KROUTER_PYTHON || (process.platform === "win32" ? "python" : "python3");
const fact = "Nebulacoral deployment requires signed release tags.";
const turns = [
  {
    turnID: "turn-1",
    user: fact,
    assistant: `Confirmed: ${fact}`,
    outcome: "completed",
    createdAt: "2026-12-01T09:00:00Z",
  },
];
const digest = { decisions: [fact], preferences: [], corrections: [], lessons: [] };
const autoDir = "90 系统文件/自动化";
async function fixture(t, template = false) {
  const home = await mkdtemp(join(tmpdir(), "krouter-maintain-"));
  const vault = join(home, "memory", "vaults", `personal-${"a".repeat(64)}`);
  await mkdir(vault, { recursive: true });
  if (template)
    await cp(fileURLToPath(new URL("../../upstream/krouter/template/", import.meta.url)), vault, {
      recursive: true,
    });
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
  return { home, vault };
}
function textModel(prompts) {
  return async ({ prompt, signal }) => {
    assert.equal(signal.aborted, false);
    prompts.push(prompt);
    if (prompt.includes("逐张判断")) {
      return JSON.stringify(
        Object.fromEntries(
          [...prompt.matchAll(/### 页面路径: ([^\n]+)/g)].map((m) => [m[1], [{ id: 0, ok: true }]]),
        ),
      );
    }
    if (prompt.includes("问答卡")) {
      return JSON.stringify(
        Object.fromEntries(
          [...prompt.matchAll(/### 页面路径: ([^\n]+)/g)].map((m) => [
            m[1],
            [{ q: "Nebulacoral signed release tags", a: fact }],
          ]),
        ),
      );
    }
    if (prompt.includes("路由器没答好的查询")) {
      const page = /  - ([^\n]+\.md) ｜/.exec(prompt)?.[1];
      assert.ok(page, "native reconsolidation supplies real candidates");
      return JSON.stringify({ 0: { page, quote: fact } });
    }
    if (prompt.includes("主题档案")) {
      const source = /### ([^\n]+\.md)/.exec(prompt)?.[1];
      assert.ok(source, "native consolidation prompt includes source paths");
      return [
        "## 一句话",
        `${fact} [[${source.slice(0, -3)}]]`,
        "## 当前状态",
        fact,
        "## 关键事实",
        fact,
        "## 用户纠错与踩过的坑",
        "",
        "## 时间线",
        "",
        "## 未决与不确定",
        "",
        "## 相关页面",
        `- [[${source.slice(0, -3)}]]`,
        "TRIGGERS: Nebulacoral;签名发布",
      ].join("\n");
    }
    throw new Error("Unexpected native model prompt");
  };
}
async function importDigest(worker, vault, sessionID = "source-1") {
  await worker.record({ vault, sessionID, turns });
  return worker.distill({ vault, sessionID, turns, digest });
}

test(
  "real Python default template creates sourced provisional topics and verified cards without altering manual list",
  { timeout: 30000 },
  async (t) => {
    const { vault } = await fixture(t, true);
    const list = join(vault, autoDir, "主题档案清单.psv");
    await mkdir(join(vault, autoDir), { recursive: true });
    const emptyList = "# Human-managed topic configuration; intentionally empty\n";
    await writeFile(list, emptyList);
    const prompts = [];
    const worker = createKRouterWorker({ pythonBinary: python, model: textModel(prompts) });
    const imported = await importDigest(worker, vault);
    let result = await worker.maintain({ vault });
    assert.equal(result.maintenance.consolidation.status, "ok", JSON.stringify(result));
    assert.ok(prompts.length > 1 && prompts.length <= 6);
    for (let i = 0; result.retryable && i < 8; i += 1) {
      const before = prompts.length;
      result = await worker.maintain({ vault });
      assert.ok(prompts.length - before <= 6);
    }
    assert.equal(result.maintenance.answerCards.status, "ok", JSON.stringify(result));
    assert.equal(result.retryable, false);
    const topicDir = join(vault, "02 经验与方法", "主题档案");
    const topicFiles = await readdir(topicDir);
    assert.equal(topicFiles.length, 1);
    const topic = await readFile(join(topicDir, topicFiles[0]), "utf8");
    assert.match(topic, /status: provisional/);
    assert.match(topic, /evidence_sources: 1/);
    assert.ok(topic.includes(imported.paths[0].slice(0, -3)));
    assert.equal(await readFile(list, "utf8"), emptyList);
    const cards = (await readFile(join(vault, autoDir, "下意识问答.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map(JSON.parse);
    assert.ok(cards.some((card) => card.v === 1 && card.a === fact));
    const before = prompts.length;
    await worker.maintain({ vault });
    assert.equal(prompts.length, before, "retry does not redistill unchanged evidence");
  },
);

test(
  "real Python personal recall logs feed native grounded reconsolidation; retries and missing model preserve work",
  { timeout: 30000 },
  async (t) => {
    const { home, vault } = await fixture(t);
    const prompts = [];
    const worker = createKRouterWorker({ pythonBinary: python, model: textModel(prompts) });
    const source = await importDigest(worker, vault);
    const event = {
      vault,
      sessionID: "session-query",
      turnID: "query-1",
      query: "Nebulacoral deployment requires signed release tags",
      refused: true,
      confidence: "low",
      page: source.paths[0],
    };
    const receipt = await worker.recordRecall(event);
    assert.equal(receipt.changed, true);
    assert.equal((await worker.recordRecall(event)).changed, false);
    const log = join(vault, ".automatic-memory", "state", "queries.jsonl");
    const rows = (await readFile(log, "utf8")).trim().split("\n").map(JSON.parse);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].q, event.query);
    assert.equal(rows[0].status, "bounded-literal-search-complete");
    const missing = await createKRouterWorker({ pythonBinary: python }).maintain({ vault });
    assert.equal(missing.maintenance.reconsolidation.status, "model-required");
    const failed = await createKRouterWorker({
      pythonBinary: python,
      model: async () => {
        throw new Error("model failed");
      },
    }).maintain({ vault });
    assert.equal(failed.maintenance.reconsolidation.status, "failed");
    const maintained = await worker.maintain({ vault });
    assert.equal(maintained.maintenance.reconsolidation.status, "ok", JSON.stringify(maintained));
    assert.ok(prompts.some((prompt) => prompt.includes("路由器没答好的查询")));
    assert.match(
      await readFile(join(vault, autoDir, "下意识触发词-自学习.psv"), "utf8"),
      /Nebulacoral deployment requires signed release tags/,
    );
    const count = prompts.length;
    await worker.maintain({ vault });
    assert.equal(prompts.length, count, "consumed query is not replayed");
    assert.doesNotMatch(JSON.stringify(receipt), /Nebulacoral|session-query/);
    assert.ok(!JSON.stringify(receipt).includes(home));
    assert.equal(
      (await worker.recordRecall({ ...event, turnID: "private", query: "#不记 secret details" }))
        .skipped,
      "privacy",
    );
    assert.equal(
      (
        await worker.recordRecall({
          ...event,
          turnID: "private2",
          query: "#no-memory secret details",
        })
      ).skipped,
      "privacy",
    );
    await assert.rejects(
      worker.recordRecall({ ...event, turnID: "bad", page: "../other.md" }),
      /input/i,
    );
    const otherVault = join(home, "memory", "vaults", `personal-${"b".repeat(64)}`);
    await mkdir(otherVault);
    assert.equal(
      (await createKRouterWorker({ pythonBinary: python }).maintain({ vault: otherVault }))
        .maintenance.reconsolidation.status,
      "not-configured",
    );
    assert.equal((await readFile(log, "utf8")).trim().split("\n").length, 1);
  },
);

test(
  "per-vault queue retains concurrent recall rows and identical retries across worker instances",
  { timeout: 30000 },
  async (t) => {
    const { vault } = await fixture(t);
    const workers = [
      createKRouterWorker({ pythonBinary: python }),
      createKRouterWorker({ pythonBinary: python }),
    ];
    const event = { vault, sessionID: "concurrent", query: "Nebulacoral release", refused: true };
    const outcomes = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        workers[i % 2].recordRecall({ ...event, turnID: `query-${i % 6}` }),
      ),
    );
    assert.equal(outcomes.filter((r) => r.changed).length, 6);
    const rows = (
      await readFile(join(vault, ".automatic-memory", "state", "queries.jsonl"), "utf8")
    )
      .trim()
      .split("\n")
      .map(JSON.parse);
    assert.equal(rows.length, 6);
    assert.equal(new Set(rows.map((row) => row.eventID)).size, 6);
  },
);

test(
  "queued cancellation returns promptly while another vault continues independently",
  { timeout: 15000 },
  async (t) => {
    const { home, vault } = await fixture(t);
    let startedResolve;
    const started = new Promise((resolve) => {
      startedResolve = resolve;
    });
    const controller = new AbortController();
    const worker = createKRouterWorker({
      pythonBinary: python,
      model: async () => {
        startedResolve();
        return new Promise(() => {});
      },
    });
    await importDigest(worker, vault);
    const maintaining = worker.maintain({ vault, signal: controller.signal });
    const maintenanceRejected = assert.rejects(maintaining, /cancelled/);
    await started;
    const queuedController = new AbortController();
    const event = {
      vault,
      sessionID: "queued",
      turnID: "cancelled",
      query: "Never written",
      refused: true,
      signal: queuedController.signal,
    };
    const queued = worker.recordRecall(event);
    queuedController.abort();
    await assert.rejects(queued, /cancelled/);
    const otherVault = join(home, "memory", "vaults", `personal-${"b".repeat(64)}`);
    await mkdir(otherVault);
    const other = await worker.recordRecall({
      ...event,
      vault: otherVault,
      turnID: "other",
      signal: undefined,
    });
    assert.equal(other.changed, true);
    controller.abort();
    await maintenanceRejected;
    const after = await worker.recordRecall({ ...event, turnID: "after", signal: undefined });
    assert.equal(after.changed, true);
    const rows = (
      await readFile(join(vault, ".automatic-memory", "state", "queries.jsonl"), "utf8")
    )
      .trim()
      .split("\n")
      .map(JSON.parse);
    assert.equal(rows.length, 1, "the cancelled queued write never spawned");
  },
);

test(
  "multiline default consolidation reads only provisional digests and preserves a nonempty human list",
  { timeout: 30000 },
  async (t) => {
    const { vault } = await fixture(t);
    const prompts = [];
    const worker = createKRouterWorker({ pythonBinary: python, model: textModel(prompts) });
    const snapshot = [
      { ...turns[0], user: `Please remember these release rules:\n${fact}` },
      {
        ...turns[0],
        turnID: "cancelled",
        outcome: "cancelled",
        user: "CANCELLED_SENTINEL",
        assistant: "Never learn CANCELLED_SENTINEL",
      },
    ];
    await worker.record({ vault, sessionID: "multiline", turns: snapshot });
    await worker.distill({ vault, sessionID: "multiline", turns: snapshot, digest });
    const result = await worker.maintain({ vault });
    assert.equal(result.maintenance.consolidation.status, "ok", JSON.stringify(result));
    assert.equal(result.maintenance.answerCards.status, "ok", JSON.stringify(result));
    const topicPrompt = prompts.find((prompt) => prompt.includes("主题档案"));
    assert.ok(topicPrompt.includes(fact));
    assert.ok(!topicPrompt.includes("CANCELLED_SENTINEL"));
    const humanList = join(vault, autoDir, "主题档案清单.psv");
    await mkdir(join(vault, autoDir), { recursive: true });
    const custom = "# Keep this manual entry\nneb|Nebulacoral|Nebulacoral|\n";
    await writeFile(humanList, custom);
    await worker.maintain({ vault });
    assert.equal(await readFile(humanList, "utf8"), custom);
  },
);

test(
  "real Python maintenance forwards the pinned model into every JavaScript callback of one job",
  { timeout: 30000 },
  async (t) => {
    const { home, vault } = await fixture(t);
    const pins = [];
    const worker = createKRouterWorker({
      pythonBinary: python,
      model: async ({ prompt, maintenanceModelId }) => {
        pins.push(maintenanceModelId);
        return textModel([])({ prompt, signal: new AbortController().signal });
      },
    });
    await importDigest(worker, vault);
    const maintained = await worker.maintain({ vault, maintenanceModelId: "maintenance-only" });
    assert.equal(maintained.maintenance.status, "ok", JSON.stringify(maintained));
    assert.ok(pins.length > 0);
    assert.deepEqual([...new Set(pins)], ["maintenance-only"]);
    pins.length = 0;
    // 已整理的 vault 不再调用模型；下一份带积压的个人 vault 才产生新的回调。
    const otherVault = join(home, "memory", "vaults", `personal-${"b".repeat(64)}`);
    await mkdir(otherVault);
    await importDigest(worker, otherVault, "source-2");
    const next = await worker.maintain({ vault: otherVault, maintenanceModelId: null });
    assert.equal(next.maintenance.status, "ok", JSON.stringify(next));
    assert.ok(pins.length > 0, "a later job still reaches the model callback");
    assert.deepEqual([...new Set(pins)], [null]);
  },
);

test(
  "native reconsolidation keeps a same-timestamp backlog after its bounded first batch",
  { timeout: 30000 },
  async (t) => {
    const { vault } = await fixture(t);
    const worker = createKRouterWorker({ pythonBinary: python, model: textModel([]) });
    await importDigest(worker, vault);
    const log = join(vault, ".automatic-memory", "state", "queries.jsonl");
    await mkdir(join(vault, ".automatic-memory", "state"), { recursive: true });
    const rows = Array.from({ length: 41 }, (_, i) => ({
      eventID: `fixture-${i}`,
      ts: "2026-12-01T10:00:00Z",
      route: "search",
      q: `Nebulacoral deployment requires signed release tags fixture${i}`,
      status: "bounded-literal-search-complete",
      confidence: "low",
      top: "",
    }));
    await writeFile(log, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
    const first = await worker.maintain({ vault });
    assert.equal(first.maintenance.reconsolidation.status, "pending", JSON.stringify(first));
    assert.equal(first.maintenance.reconsolidation.pending, 1);
    assert.equal(first.retryable, true);
    const second = await worker.maintain({ vault });
    assert.equal(second.maintenance.reconsolidation.status, "ok", JSON.stringify(second));
    const processed = JSON.parse(
      await readFile(
        join(vault, ".automatic-memory", "state", "reconsolidate-processed.json"),
        "utf8",
      ),
    );
    assert.equal(processed.length, 41);
    assert.equal(
      (await readFile(log, "utf8")).trim().split("\n").length,
      41,
      "historical queries are retained",
    );
  },
);
