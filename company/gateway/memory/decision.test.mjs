import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createMemoryDecisions } from "./decision.mjs";

async function setup(context, model) {
  const settings = { decision: true, maintenanceModelId: "chosen" };
  const gate = createMemoryDecisions({ model, settings: () => settings, timeoutMs: 500 });
  context.after(() => gate.close());
  const port = await gate.port();
  const post = (token, payload = { question: "差旅", pages: ["住宿费用", "交通费用"] }) =>
    fetch("http://127.0.0.1:" + port + "/v1beta/decisions", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
  return { gate, post, settings };
}

test("gateway decisions are single use, bounded and tied to the selected model", async (context) => {
  const calls = [];
  const { gate, settings, post } = await setup(context, async (request) => {
    calls.push(request);
    return "[0.95, 0.2, 1]";
  });
  const issue = () => gate.permit("差旅", AbortSignal.timeout(5000));
  assert.equal((await post("invalid")).status, 404);
  const cancelled = issue();
  cancelled.close();
  assert.equal((await post(cancelled.token)).status, 404);
  const permit = issue();
  const response = await post(permit.token);
  assert.deepEqual(await response.json(), {
    answers: { answerable: { noul: 0.95 }, p1: { noul: 0.2 }, p2: { noul: 1 } },
  });
  assert.equal((await post(permit.token)).status, 404);
  assert.equal(
    (await post(issue().token, { question: "差旅", pages: Array(6).fill("extra") })).status,
    400,
  );
  assert.equal(
    (await post(issue().token, { question: "差旅", pages: ["x".repeat(70000)] })).status,
    413,
  );
  const revoked = issue();
  settings.decision = false;
  assert.equal((await post(revoked.token)).status, 404);
  assert.equal(issue(), undefined);
  settings.decision = true;
  assert.equal(gate.permit("#不记 资料", AbortSignal.timeout(1000)), undefined);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].maintenanceModelId, "chosen");
  assert.equal(calls[0].disableThinking, true);
  settings.decisionModelId = "fast-judge";
  settings.decisionDisableThinking = false;
  const switched = issue();
  assert.equal((await post(switched.token)).status, 200);
  assert.equal(calls[1].maintenanceModelId, "fast-judge");
  assert.equal(calls[1].disableThinking, false);
  const stale = issue();
  settings.decisionModelId = "fast-judge-2";
  assert.equal((await post(stale.token)).status, 404);
  assert.equal(calls.length, 2);
});

test("the gateway names the overall score and every candidate once, even on a refusal", async (context) => {
  let count = 0;
  const { gate, post } = await setup(context, async ({ system, prompt }) => {
    const { pages } = JSON.parse(prompt);
    count++;
    assert.equal(pages.length, count);
    assert.ok(system.includes(`恰好输出 ${count + 1} 个数字`));
    assert.ok(system.includes(["整体可回答性", ...pages.map((_, index) => "第" + (index + 1) + "段")].join(", ")));
    assert.doesNotMatch(system, /用户自定义/);
    return JSON.stringify(Array(count + 1).fill(0));
  });
  for (let size = 1; size <= 5; size++) {
    const permit = gate.permit("差旅", AbortSignal.timeout(2000));
    const result = await post(permit.token, { question: "用户自定义问题", pages: Array(size).fill("用户自定义内容") });
    assert.equal(result.status, 200);
    const { answers } = await result.json();
    assert.equal(Object.keys(answers).length, size + 1);
    assert.equal(answers.answerable.noul, 0);
    assert.equal(answers["p" + size].noul, 0);
  }
  assert.equal(count, 5);
});

test("gateway decisions reject missing, extra, out-of-range or nonnumeric scores", async (context) => {
  let result;
  const { gate, post } = await setup(context, async () => result);
  for (result of [
    "broken",
    "[0,0]",
    "[0,0,0,0]",
    "[1,0,-1]",
    "[1,0,1.2]",
    "[0,true,0]",
    "[1e999,0,0]",
    "[1,0,null]",
  ]) {
    const permit = gate.permit("差旅", AbortSignal.timeout(2000));
    const response = await post(permit.token);
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { error: "scores" });
  }
});

test("model input drops credentials and local paths, and unavailable settings leave recall local", async (context) => {
  const calls = [];
  const { gate, post } = await setup(context, async (request) => {
    calls.push(request);
    return "[1,1]";
  });
  const permit = gate.permit("差旅", AbortSignal.timeout(1000));
  const response = await post(permit.token, {
    question: "差旅 token=fixture-token-value",
    pages: ["住宿上限 /tmp/private-docs/report.md Bearer fixture-access"],
  });
  assert.equal(response.status, 200);
  assert.doesNotMatch(calls[0].prompt, /private-docs|fixture-token-value|fixture-access/);
  const unavailable = createMemoryDecisions({
    model: async () => assert.fail("no model expected"),
    settings: () => {
      throw new Error("closed settings");
    },
  });
  context.after(() => unavailable.close());
  await unavailable.port();
  assert.equal(unavailable.permit("差旅", AbortSignal.timeout(1000)), undefined);
});

test("privacy cancellation aborts an active decision and releases its slot", async (context) => {
  const started = Promise.withResolvers();
  const { gate, post } = await setup(context, async ({ signal }) => {
    const cancelled = once(signal, "abort");
    started.resolve(signal);
    await cancelled;
    return "[1,0,1]";
  });
  const controller = new AbortController();
  const permit = gate.permit("差旅", controller.signal);
  const pending = post(permit.token);
  const signal = await started.promise;
  controller.abort();
  assert.equal(signal.aborted, true);
  assert.equal((await pending).ok, false);
});
