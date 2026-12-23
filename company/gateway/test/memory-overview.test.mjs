import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { employeeDirectory } from "../employees.mjs";
import { portalHandler } from "../handler.mjs";
import { embeddedKRouter } from "../memory/embedded.mjs";
import { bankFor, companyMemory } from "../memory/memory.mjs";

const python = process.env.KROUTER_PYTHON || (process.platform === "win32" ? "python" : "python3");
const alice = { tenantId: "overview-company", employeeId: "alice", roleId: "engineering" };
const bob = { ...alice, employeeId: "bob" };
const carol = { ...alice, employeeId: "carol", roleId: "sales" };
const outsider = { ...alice, employeeId: "outsider", tenantId: "other-company" };

async function fixture(t, externalOrigin, decisions) {
  const home = await mkdtemp(join(tmpdir(), "huilima-overview-"));
  const engine = embeddedKRouter({ home, pythonBinary: python, decisions });
  const directory = employeeDirectory(":memory:", alice.tenantId);
  let server;
  t.after(async () => {
    if (server)
      await new Promise((done) => {
        server.close(done);
        server.closeAllConnections();
      });
    await engine.close();
    directory.close();
    // 删除前确认临时 fixture 根目录仍在系统临时目录内。
    assert.ok(
      resolve(home).startsWith(resolve(tmpdir()) + "\\") ||
        resolve(home).startsWith(resolve(tmpdir()) + "/"),
    );
    await rm(home, { recursive: true, force: true, maxRetries: 3 });
  });
  for (const p of [alice, bob, carol, outsider]) {
    await engine.provision(
      p.employeeId,
      ["personal", "role", "company"].map((s) => bankFor(p, s)),
    );
    if (p !== outsider)
      await directory.provision({
        ...p,
        displayName: p.employeeId,
        password: "fixture-overview-password",
        writableScopes: ["personal"],
      });
  }
  async function seed(p, scope, title) {
    const vault = join(home, "memory", "vaults", bankFor(p, scope));
    const page = `02 经验与方法/${title}.md`;
    await mkdir(join(vault, "02 经验与方法"), { recursive: true });
    await mkdir(join(vault, "90 系统文件"), { recursive: true });
    await writeFile(
      join(vault, page),
      `---\ntitle: ${title}\nhow: ${title} is the checked fixture rule\n---\n# ${title}\n\n${title} is the checked fixture rule.\n`,
    );
    await writeFile(
      join(vault, "90 系统文件", "canonical_sources.psv"),
      `fixture|${title}|${page}|${title} is the checked fixture rule\n`,
    );
  }
  await seed(alice, "personal", "alice-private-coral");
  await seed(bob, "personal", "bob-private-amber");
  await seed(alice, "role", "engineering-shared-rule");
  await seed(carol, "role", "sales-shared-rule");
  await seed(alice, "company", "company-shared-rule");
  await seed(outsider, "company", "other-company-rule");
  const tokenFor = async (p) => (await readFile(engine.tokenFileFor(p.employeeId), "utf8")).trim();
  const memory = externalOrigin
    ? companyMemory({ origin: externalOrigin, tokenFor })
    : companyMemory({ resolveOrigin: () => engine.ensureStarted(), tokenFor, decisions });
  let handler;
  server = createServer((req, res) => handler(req, res)).listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  handler = portalHandler({ origin, directory, memory });
  const request = (path, cookie = "", data, signal) =>
    fetch(origin + path, {
      signal,
      method: data ? "POST" : "GET",
      redirect: "manual",
      headers: { origin, cookie },
      body: data && new URLSearchParams(data),
    });
  async function login(p) {
    const response = await request("/desk/login", "", {
      account: p.employeeId,
      password: "fixture-overview-password",
    });
    assert.equal(response.status, 303);
    return response.headers.get("set-cookie").split(";")[0];
  }
  async function overview(scope, cookie, suffix = "") {
    const response = await request(`/desk/memory?scope=${scope}${suffix}`, cookie);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const value = await response.json();
    assert.deepEqual(Object.keys(value).sort(), ["overview", "scope"]);
    assert.equal(value.scope, scope);
    assert.equal(typeof value.overview, "string");
    assert.ok(!JSON.stringify(value).includes(home));
    assert.ok(!JSON.stringify(value).includes(await tokenFor(alice)));
    return value;
  }
  return { home, engine, memory, request, login, overview, tokenFor };
}

test("embedded employee HTTP asks use scoped gateway scores and retain lexical hits on failure", { timeout: 30000 }, async (t) => {
  const { createMemoryDecisions } = await import("../memory/decision.mjs");
  const settings = { decision: true, maintenanceModelId: "memory-flash" };
  const calls = [];
  let answer = "pick";
  const decisions = createMemoryDecisions({
    settings: () => settings,
    timeoutMs: 150,
    model: async (request) => {
      calls.push(request);
      const { pages } = JSON.parse(request.prompt);
      if (answer === "slow") return new Promise(() => {});
      if (answer === "invalid") return '[0, 0, "bad"]';
      if (answer === "fail") throw new Error("upstream unavailable");
      if (answer === "refuse") return JSON.stringify([0, ...pages.map(() => 0)]);
      return JSON.stringify([0.95, ...pages.map((page) => page.includes("六百") ? 0.99 : 0)]);
    },
  });
  const fixtureData = await fixture(t, undefined, decisions);
  const cookie = await fixtureData.login(carol);
  const vault = await fixtureData.engine.vaultFor(bankFor(carol, "personal"));
  const term = "蓝花差旅住宿费用上限";
  await writeFile(join(vault, "known.md"), "---\ntitle: 蓝花差旅\nhow: 住宿上限为六百元\n---\n# " + term + "\n每晚六百元。\napi_key=sampleABC123456789\n");
  await writeFile(join(vault, "private.md"), "---\nsecret: true\ntitle: 绝密标题\n---\n" + term + " 隐私内容");
  await mkdir(join(vault, "05 时间日志", "会话摘录"), { recursive: true });
  await writeFile(join(vault, "05 时间日志", "会话摘录", "conversation.md"), term + " 原始会话流水");
  for (let index = 0; index < 18; index++) await writeFile(join(vault, index + ".md"), "# Quartz tabletop");
  const lookup = async (query = term) => {
    const response = await fixtureData.request("/desk/memory?" + new URLSearchParams({ query }), cookie);
    assert.equal(response.status, 200);
    return response.json();
  };
  const picked = await lookup();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].maintenanceModelId, "memory-flash");
  assert.doesNotMatch(calls[0].prompt, /私密|绝密|隐私内容|原始会话流水|sampleABC|known\.md|personal-|alice-private/);
  assert.equal(picked.page, "known.md");
  assert.match(picked.how, /六百/);
  assert.equal(picked.confidence, "high");
  const context = await fixtureData.memory.recallContext(carol, "personal", term);
  assert.match(context.excerpt, /六百/);
  assert.doesNotMatch(context.excerpt, /source: |scope: |query: |vault_label: |canonical_map: |sampleABC|personal-/);
  answer = "refuse";
  assert.equal((await lookup()).refused, true);
  assert.equal((await fixtureData.memory.recallContext(carol, "personal", term)).excerpt, "");
  assert.equal(calls.length, 4);
  settings.decision = false;
  const local = await lookup();
  assert.equal(local.refused, false);
  assert.equal(calls.length, 4);
  settings.decision = true;
  for (answer of ["invalid", "fail", "slow"]) assert.deepEqual(await lookup(), local);
  assert.equal(calls.length, 7);
  assert.equal(calls.at(-1).signal.aborted, true);
  const metadata = await readFile(join(fixtureData.home, "memory", "extras", ".local", "state", "krouter", "judge.jsonl"), "utf8");
  assert.doesNotMatch(metadata, /蓝花|六百|upstream unavailable|sampleABC|known[.]md/);
  const failures = metadata.trim().split("\n").map((line) => JSON.parse(line).error).filter(Boolean);
  assert.deepEqual(failures, ["scores", "model", "deadline"]);
  await lookup("#不记 " + term);
  await lookup("#no-memory " + term);
  assert.equal(calls.length, 7);
});

test("embedded notes are visible by text, receipt and overview across restart only in their bank", { timeout: 60000 }, async (t) => {
  const f = await fixture(t);
  const owner = await f.login(carol);
  const other = await f.login(alice);
  const note = "测试链路验证 " + "青".repeat(208) + " 蓝色水杉";
  const save = async (text) => {
    const res = await f.request("/desk/memory/note", owner, { scope: "personal", text });
    assert.equal(res.status, 200);
    return (await res.json()).run;
  };
  const query = async (text, cookie = owner, scope = "personal") => {
    const res = await f.request("/desk/memory?" + new URLSearchParams({ scope, query: text }), cookie);
    assert.equal(res.status, 200);
    return res.json();
  };
  const run = await save(note);
  const second = await save("另一条独立便笺");
  const duplicate = await save("另一条独立便笺");
  assert.notEqual(second, duplicate);
  assert.notEqual(run, second);
  const summary = (await f.overview("personal", owner)).overview;
  assert.match(summary, /^topics: 0 in 0 groups/);
  assert.ok(summary.includes(run) && summary.includes("测试链路验证"));
  for (const term of ["链路验证", "蓝色水杉", run]) {
    const hit = await query(term);
    assert.equal(hit.refused, false);
    assert.equal(hit.how, note);
    assert.ok(hit.page.includes(run));
  }
  assert.equal((await query(second)).how, "另一条独立便笺");
  assert.ok(!(await f.overview("personal", other)).overview.includes(note));
  assert.ok(!JSON.stringify(await query(run, other)).includes(note));
  assert.ok(!JSON.stringify(await query("链路验证", owner, "company")).includes(note));
  await f.engine.restart();
  assert.equal((await query(run)).how, note);
  const vault = await f.engine.vaultFor(bankFor(carol, "personal"));
  const day = run.slice(0, 4) + "-" + run.slice(4, 6) + "-" + run.slice(6, 8);
  const page = join(vault, "05 时间日志", "会话摘录", day + "｜agent 记下.md");
  const history = join(vault, "90 系统文件", "自动化", "记忆变更记录");
  await mkdir(history, { recursive: true });
  await rename(history + ".md", join(history, day + " 235959.md"));
  assert.equal((await query(run)).how, note);
  const original = await readFile(page, "utf8");
  await writeFile(page, original.replace(/^---\r?\n/, "---\nsecret: true\n"));
  assert.ok(!(await f.overview("personal", owner)).overview.includes(run));
  await writeFile(page, original);
  await writeFile(history + ".md", "## " + day + " 23:59 · 撤销 run " + second + "\n");
  const active = (await f.overview("personal", owner)).overview;
  assert.ok(!active.includes("- " + second + "  "));
  assert.ok(active.includes("- " + duplicate + "  "));
  assert.equal((await query(duplicate)).how, "另一条独立便笺");
  assert.ok(!JSON.stringify(await query(second)).includes("另一条独立便笺"));
  await rm(page);
  assert.ok(!(await f.overview("personal", owner)).overview.includes(run));
  assert.ok(!JSON.stringify(await query(run)).includes(note));
});

test(
  "disconnect cancels only the pending memory HTTP request without replay",
  { timeout: 15000 },
  async (t) => {
    let started;
    let requests = 0;
    const upstream = createServer((req, res) => {
      req.resume();
      req.once("end", () => {
        requests++;
        started.resolve(res);
      });
    }).listen(0, "127.0.0.1");
    await once(upstream, "listening");
    t.after(
      () =>
        new Promise((done) => {
          upstream.close(done);
          upstream.closeAllConnections();
        }),
    );
    const f = await fixture(t, `http://127.0.0.1:${upstream.address().port}`);
    const cookie = await f.login(alice);
    for (const [path, body] of [
      ["/desk/memory"],
      ["/desk/memory?query=fixture"],
      ["/desk/memory/note", { scope: "personal", text: "fixture" }],
    ]) {
      started = Promise.withResolvers();
      const client = new AbortController();
      const pending = f.request(path, cookie, body, client.signal);
      const response = await Promise.race([
        started.promise,
        pending.then(() => assert.fail("Gateway finished before the upstream replied")),
      ]);
      const cancelled = once(response, "close", { signal: AbortSignal.timeout(3000) });
      client.abort();
      await assert.rejects(pending, { name: "AbortError" });
      await cancelled;
      assert.equal(response.writableEnded, false);
    }
    assert.equal(requests, 3);
    assert.equal((await f.request("/healthz")).status, 200);
  },
);

test(
  "real embedded Python: scope overview HTTP, exact KRouter output, isolation and restart",
  { timeout: 90000 },
  async (t) => {
    const f = await fixture(t);
    assert.equal((await f.request("/desk/memory?scope=personal")).status, 401);
    const a = await f.login(alice),
      b = await f.login(bob),
      c = await f.login(carol);
    const personal = await f.overview("personal", a);
    assert.match(personal.overview, /topics: 1 in 1 groups/);
    assert.match(
      personal.overview,
      /alice-private-coral \[02 经验与方法\/alice-private-coral.md\]/,
    );
    assert.doesNotMatch(personal.overview, /bob-private|engineering-shared|company-shared/);
    assert.match((await f.overview("personal", b)).overview, /bob-private-amber/);
    assert.equal((await f.overview("personal", c)).overview, "topics: 0 in 0 groups");
    const role = await f.overview("role", a);
    assert.match(role.overview, /engineering-shared-rule/);
    assert.deepEqual(await f.overview("role", b), role);
    assert.match((await f.overview("role", c)).overview, /sales-shared-rule/);
    const company = await f.overview("company", a);
    assert.match(company.overview, /company-shared-rule/);
    assert.deepEqual(await f.overview("company", c), company);
    assert.match((await f.memory.overview(outsider, "company")).overview, /other-company-rule/);
    assert.doesNotMatch(company.overview, /other-company-rule/);
    assert.deepEqual(await f.overview("personal", a, "&query=%20%09%20"), personal);
    assert.deepEqual(
      await f.overview(
        "personal",
        a,
        "&query=&employeeId=bob&roleId=sales&tenantId=other-company&bank=../other&path=C:/secrets",
      ),
      personal,
    );
    assert.deepEqual(await (await f.request("/desk/memory", a)).json(), personal);
    for (const scope of ["other", "", "../personal"])
      assert.equal(
        (await f.request(`/desk/memory?scope=${encodeURIComponent(scope)}`, a)).status,
        400,
      );

    // 直接读取同一个真实进程的工具结果，证明 HTTP 返回的概览不是测试替身或合成文本。
    const raw = await fetch(`${await f.engine.ensureStarted()}/mcp/${bankFor(alice, "personal")}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${await f.tokenFor(alice)}`,
        "content-type": "application/json",
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: "krouter_topics", arguments: {} },
      }),
    });
    assert.equal(raw.status, 200);
    assert.equal((await raw.json()).result.content[0].text, personal.overview);
    await f.engine.stopChild();
    assert.deepEqual(await f.overview("personal", a), personal);
    assert.equal((await f.request("/desk/logout", a, {})).status, 303);
    assert.equal((await f.request("/desk/memory?scope=personal", a)).status, 401);
  },
);

test(
  "real embedded Python: nonempty recall and scoped note retain their contracts",
  { timeout: 60000 },
  async (t) => {
    const f = await fixture(t);
    const cookie = await f.login(alice);
    const response = await f.request(
      "/desk/memory?scope=personal&query=alice-private-coral",
      cookie,
    );
    assert.equal(response.status, 200);
    const recall = await response.json();
    assert.equal(recall.scope, "personal");
    assert.equal(recall.refused, false);
    assert.match(recall.page, /alice-private-coral/);
    assert.doesNotMatch(recall.page, /personal-|^\/|^[A-Z]:/i);
    assert.match(recall.how, /checked fixture rule/);
    assert.ok(Object.hasOwn(recall, "confidence"));
    assert.ok(!Object.hasOwn(recall, "overview"));
    const missing = await f.request(
      "/desk/memory?scope=personal&query=unmatched-nebula-926",
      await f.login(carol),
    );
    assert.equal((await missing.json()).refused, true);
    const write = await f.request("/desk/memory/note", cookie, {
      scope: "personal",
      text: "A verified memory panel fixture note",
    });
    assert.equal(write.status, 200);
    assert.deepEqual(Object.keys(await write.json()).sort(), ["run", "scope"]);
    await assert.rejects(f.memory.remember(alice, "company", "denied"), /forbidden/);
    const mismatch = companyMemory({
      resolveOrigin: () => f.engine.ensureStarted(),
      tokenFor: () => f.tokenFor(bob),
    });
    await assert.rejects(mismatch.overview(alice, "personal"), /HTTP 403/);
    const tooLong = await f.request(`/desk/memory?query=${"x".repeat(2049)}`, cookie);
    assert.equal(tooLong.status, 400);
  },
);
