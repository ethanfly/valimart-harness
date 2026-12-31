import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import test from "node:test";

import { createKRouterExtras } from "./krouter-extras.mjs";

const python = process.env.KROUTER_PYTHON || (process.platform === "win32" ? "python" : "python3");
const scripts = resolve("company/upstream/krouter/skill/krouter/scripts");
const mcp = join(scripts, "mcp_server.py");

test("embedded KRouter deduplicates associated hits and submits only five eligible pages", async () => {
  await promisify(execFile)(
    python,
    [
      "-I",
      "-B",
      "-X",
      "utf8",
      "-c",
      String.raw`
import sys, tempfile
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import decision_gate, valimart_recall as bridge

def hit(name):
    return {"rel": name + ".md", "tier": "active"}

with tempfile.TemporaryDirectory() as root:
    vault = Path(root)
    for name in ("one", "two", "three", "linked", "four", "five", "six", "seven", "eight"):
        (vault / (name + ".md")).write_text("# " + name, encoding="utf-8")
    (vault / "private.md").write_text("---\nsecret: true\n---\nprivate", encoding="utf-8")
    result = {
        "hits": [hit(n) for n in ("one", "private", "two", "three", "four", "five")],
        "assoc": [hit("linked"), hit("two"), hit("missing")],
        "more": [hit(n) for n in ("linked", "six", "seven", "eight")],
        "query_tokens": [],
    }
    hits, pages = bridge.decision_pages(vault, result)
    assert [h["rel"] for h in hits] == ["one.md", "two.md", "linked.md", "three.md", "four.md"]
    assert len(pages) == 5 and "private" not in "".join(pages)
    assert len(result["hits"]) == 6
    assert decision_gate.select_hits(hits, 0.14, [1] * 5) == []
    assert decision_gate.select_hits(hits, 0.15, [0,0,1,0,0]) == [hit("linked")]
    assert bridge.decision_pages(vault, {"hits": [hit("private")], "query_tokens": []}) == ([], [])
`,
      scripts,
    ],
    { windowsHide: true, timeout: 10000 },
  );
});

test(
  "a slow index commit survives callers and cold CPU work never holds the next query",
  { timeout: 12000 },
  async () => {
    await promisify(execFile)(
      python,
      [
        "-I",
        "-B",
        "-X",
        "utf8",
        "-c",
        `
import sys, threading, time, tempfile, os
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import valimart_recall as bridge, recall_index as ri
started, release, committed = threading.Event(), threading.Event(), threading.Event()
refresh = ri.refresh
calls = []
def pause(*args, **kwargs):
    calls.append(True)
    started.set()
    assert release.wait(2)
    result = refresh(*args, **kwargs)
    committed.set()
    return result
with tempfile.TemporaryDirectory() as temp:
    os.environ["KROUTER_CACHE_DIR"] = str(Path(temp) / ".cache")
    vault = Path(temp) / "vault"
    vault.mkdir()
    page = vault / "fixture.md"
    page.write_text("# 橙花差旅住宿费用上限", encoding="utf-8")
    ri.refresh = pause
    assert not bridge.index_ready(vault, 0.02)
    assert started.wait(2)
    assert not bridge.index_ready(vault, 0.02)
    assert len(calls) == 1
    release.set()
    assert committed.wait(3)
    ri.refresh = refresh
    assert bridge.index_ready(vault, 2)
    assert ri.recall(vault, "橙花差旅", refresh_first=False)["hits"]
    page.unlink()
    assert bridge.index_ready(vault, 2)
    assert not ri.recall(vault, "橙花差旅", refresh_first=False)["hits"]
started.clear()
release.clear()
from valimart_index import bounded
def slow():
    started.set()
    release.wait(2)
    return "old"
assert bounded(slow, 0.03) is None
assert started.wait(2)
assert bounded(lambda: "must not queue", 0.05) is None
release.set()
for attempt in range(200):
    if bounded(lambda: "new", 0.2) == "new": break
    time.sleep(0.005)
else: raise AssertionError("stale enhancement blocked a new query")
`,
        scripts,
      ],
      { windowsHide: true, timeout: 10000 },
    );
  },
);

test("embedded reranking favors successor rules and preserves history and unscored slots", async () => {
  await promisify(execFile)(
    python,
    [
      "-I", "-B", "-X", "utf8", "-c",
      String.raw`
import os, sys, tempfile
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import recall_index as ri, rerank, valimart_recall
os.environ.update(VALIMART_INDEX_READY="1", KROUTER_SEMANTIC="0", KROUTER_RERANK="1")
# Force the stale passage to win on relevance alone, without downloading a model.
rerank.available = lambda: True
rerank.score = lambda query, docs, deadline: [0.99 if "coffee" in d else 0.5 for d in docs]
with tempfile.TemporaryDirectory() as temp:
    os.environ["KROUTER_CACHE_DIR"] = str(Path(temp) / "cache")
    vault = Path(temp) / "vault"
    vault.mkdir()
    for status, drink in [("active", "tea"), ("superseded", "coffee")]:
        (vault / (status + ".md")).write_text(
            f"---\nstatus: {status}\n---\nDrink policy 饮品规定: {drink}.", encoding="utf-8")
    assert valimart_recall.index_ready(vault, 3)
    for query, expected in [("什么取代了旧版饮品规定？", "active"), ("以前的饮品规定是什么？", "superseded"),
                            ("Which drink policy replaced the previous one?", "active"),
                            ("What was the previous drink policy?", "superseded")]:
        hits = ri.recall(vault, query, gate=False, assoc=False)["hits"]
        assert len(hits) == 2 and all("rr" in h for h in hits), hits
        assert hits[0]["status"] == expected, (query, hits)
for status in ri.DEAD_STATUS:
    hits = [{"status": status, "rr": 0.98}, {"rr": 0.95}, {"status": "provisional", "rr": 0.8},
            {"status": "retired", "rr": 0.7}, {"status": "active", "rr": 0.6}, {"status": "active"}]
    assert ri.demote_dead_after_rerank("What rule applies?", hits) == [hits[i] for i in (2, 1, 4, 0, 3, 5)]
    assert ri.demote_dead_after_rerank("Show past decisions", hits) == hits
`,
      scripts,
    ],
    { windowsHide: true, timeout: 10000 },
  );
});

test("embedded index applies trigger additions and removals only to affected live pages", async () => {
  await promisify(execFile)(
    python,
    [
      "-I",
      "-B",
      "-X",
      "utf8",
      "-c",
      String.raw`
import sys, os, tempfile, json, contextlib
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import valimart_recall as bridge, recall_index as ri
with tempfile.TemporaryDirectory() as temp:
    os.environ["KROUTER_CACHE_DIR"] = str(Path(temp) / ".cache")
    vault = Path(temp) / "vault"
    system = vault / "90 系统文件"
    system.mkdir(parents=True)
    for name in ("left.md", "right.md", "other.md"):
        (vault / name).write_text("# 发布规则\n部署应先验证回滚。", encoding="utf-8")
    def snapshot():
        assert bridge.index_ready(vault, 3)
        with contextlib.closing(ri.connect(ri.cache_path(vault))) as db:
            return {rel:(row,terms) for rel,row,terms in db.execute("select rel,rowid,triggers from docs")}
    before = snapshot()
    sidecar = system / "下意识触发词.psv"
    sidecar.write_text("left.md|newalias", encoding="utf-8")
    added = snapshot()
    assert "newalias" in added["left.md"][1] and before["right.md"] == added["right.md"]
    sidecar.write_text("right.md|movedalias", encoding="utf-8")
    moved = snapshot()
    assert "newalias" not in moved["left.md"][1] and "movedalias" in moved["right.md"][1]
    assert moved["other.md"] == before["other.md"]
    card = {"rel":"left.md", "q":"发布规则", "a":"部署应先验证回滚。", "sha":ri.body_hash((vault/"left.md").read_bytes())}
    cards = system / "下意识问答.jsonl"
    cards.write_text(json.dumps(card), encoding="utf-8")
    changed = snapshot()
    assert changed["left.md"][1] and changed["right.md"] == moved["right.md"]
    cards.unlink()
    sidecar.unlink()
    removed = snapshot()
    assert removed["other.md"] == before["other.md"] and not any(value[1] for value in removed.values())
`,
      scripts,
    ],
    { windowsHide: true, timeout: 10000 },
  );
});

async function waitFor(predicate, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const result = await predicate();
    if (result) return result;
    await new Promise((resolveWait) => setTimeout(resolveWait, 25));
  }
  throw new Error("timed out waiting for KRouter extras state");
}

test("load/status report settings, compatibility fields and a sanitized runtime environment", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "krouter-extras-status-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const extras = createKRouterExtras({ home, pythonBinary: python });
  const state = await extras.load();
  assert.equal(state.version, "4.0.0");
  assert.deepEqual(state.settings, { semantic: false, rerank: false });
  assert.deepEqual(state.semantic, { enabled: false, ready: false });
  assert.deepEqual(state.rerank, { enabled: false, ready: false });
  assert.equal(state.installed, false);
  assert.equal(state.running, null);
  assert.equal("path" in state, false);

  const old = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "must-not-cross-process-boundary";
  try {
    const env = extras.environment();
    assert.equal(env.KROUTER_NO_EXTRAS, "1");
    assert.equal(env.KROUTER_VAULT, "");
    assert.equal(env.OBSIDIAN_VAULT, "");
    assert.equal(env.KROUTER_ASK_JUDGE, "");
    assert.equal(env.KROUTER_HOST_CLI, "0");
    assert.equal(env.KROUTER_DECISION_GATE, "0");
    assert.equal(env.KROUTER_HOOK_DECISION, "0");
    assert.equal(env.KROUTER_LEGACY_CLOUD_GATE, "0");
    assert.equal(env.KROUTER_LOCAL_GATE, "0");
    assert.equal(env.KROUTER_GATE_2B_URL, "");
    assert.equal(env.KROUTER_GATE_2B_ALLOW_REMOTE, "0");
    assert.equal(env.HOME, join(home, "memory", "extras"));
    assert.equal("OPENAI_API_KEY" in env, false);
    assert.equal(Object.values(env).includes("must-not-cross-process-boundary"), false);
    assert.equal("PYTHONPATH" in env, true);
  } finally {
    if (old === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = old;
  }
});

test("configure persists before restart callback and rejects unavailable features with HTTP 409", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "krouter-extras-config-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const extrasRoot = join(home, "memory", "extras");
  const site = join(extrasRoot, "site-packages");
  await mkdir(join(site, "fastembed", "rerank"), { recursive: true });
  await mkdir(join(site, "numpy"), { recursive: true });
  await writeFile(join(site, "fastembed", "__init__.py"), "__version__='0.6.0'\n");
  await writeFile(join(site, "fastembed", "rerank", "__init__.py"), "\n");
  await writeFile(join(site, "fastembed", "rerank", "cross_encoder.py"), "\n");
  await writeFile(join(site, "numpy", "__init__.py"), "\n");
  for (const name of ["jina-embeddings-v2-base-zh-fp16", "jina-reranker-v2-base-multilingual-q"])
    await mkdir(join(extrasRoot, "cache", "krouter", "models", name, "onnx"), { recursive: true });
  for (const name of ["jina-embeddings-v2-base-zh-fp16", "jina-reranker-v2-base-multilingual-q"])
    await writeFile(
      join(extrasRoot, "cache", "krouter", "models", name, "onnx", "model.onnx"),
      "fixture",
    );
  let savedAtCallback;
  const extras = createKRouterExtras({
    home,
    pythonBinary: python,
    onChanged: async (state) => {
      savedAtCallback = JSON.parse(await readFile(join(extrasRoot, "settings.json"), "utf8"));
      assert.equal(state.settings.rerank, true);
    },
  });
  await extras.load();
  const state = await extras.configure({ semantic: true, rerank: true });
  assert.deepEqual(state.settings, { semantic: true, rerank: true });
  assert.deepEqual(savedAtCallback, { semantic: true, rerank: true });

  const unavailable = createKRouterExtras({ home: join(home, "empty"), pythonBinary: python });
  await unavailable.load();
  await assert.rejects(
    unavailable.configure({ semantic: true }),
    (error) =>
      error.status === 409 && error.statusCode === 409 && error.code === "extras-not-ready",
  );
});

test(
  "real embedded Python MCP bootstrap works without extras and loads private paths",
  { timeout: 30000 },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), "krouter-extras-mcp-"));
    const vault = join(home, "vault");
    await mkdir(vault, { recursive: true });
    await writeFile(
      join(vault, "known.md"),
      "# 蓝花差旅政策\n\n蓝花差旅住宿费用上限为每天六百元。\n",
    );
    for (let index = 0; index < 20; index++)
      await writeFile(
        join(vault, `noise-${index}.md`),
        `# unrelated ${index}\n\nQuartz tabletop ${index}.\n`,
      );
    const extras = createKRouterExtras({ home: join(home, "gateway"), pythonBinary: python });
    await extras.load();
    const launch = extras.bootstrap([mcp, "--vault", vault]);
    assert.equal(launch.args[0], "-I");
    assert.equal(launch.args[launch.args.indexOf("-c") + 1].includes("sys.path[:0]"), true);
    assert.deepEqual(launch.args.slice(1, 3), ["-X", "utf8"]);
    assert.ok(launch.args.includes("-B"));
    const child = spawn(launch.pythonBinary, launch.args, {
      env: launch.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const ended = once(child, "close");
    const pending = new Map();
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      const reply = JSON.parse(line);
      pending.get(reply.id)?.(reply);
      pending.delete(reply.id);
    });
    const timeout = setTimeout(() => child.kill(), 15000);
    child.once("close", () => {
      for (const done of pending.values()) done({ error: true });
    });
    const request = (id, method, params) =>
      new Promise((done) => {
        pending.set(id, done);
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      });
    t.after(async () => {
      clearTimeout(timeout);
      if (child.exitCode === null) child.kill();
      await ended.catch(() => {});
      lines.close();
      await rm(home, { recursive: true, force: true });
    });
    const response = request(1, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    const initialized = await response;
    assert.equal(initialized.result.serverInfo.name, "krouter");
    assert.equal(initialized.result.serverInfo.version, "4.0.0");
    const answer = await request(2, "tools/call", {
      name: "krouter_ask",
      arguments: { query: "蓝花差旅住宿费用上限", route: "search" },
    });
    assert.ok(!answer.error && !answer.result?.isError, JSON.stringify(answer));
    const receipt = answer.result.content
      .filter((item) => item.type === "text")
      .map((item) => item.text)
      .join("\n");
    assert.match(receipt, /known.md/);
    assert.match(receipt, /六百/);
  },
);

test("large rebuild reaches model validation and reports a fixed error without exposing paths", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "krouter-extras-failure-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const vaults = Array.from({ length: 500 }, (_, i) =>
    join(home, `personal-${String(i).padStart(64, "0")}`),
  );
  const extras = createKRouterExtras({ home, pythonBinary: python, vaults });
  await extras.load();
  const started = await extras.start("rebuild");
  assert.deepEqual(started.running.operation, "rebuild");
  const finished = await waitFor(async () => {
    const state = await extras.status();
    return state.running === null ? state : false;
  });
  assert.equal(finished.error, "model-download-failed");
  assert.equal(JSON.stringify(finished).includes(home), false);
  assert.deepEqual(finished.settings, { semantic: false, rerank: false });
});

test("task admission is exclusive and cancellation is terminal", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "krouter-extras-lock-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  let releaseVaults;
  const vaults = () =>
    new Promise((resolveVaults) => {
      releaseVaults = resolveVaults;
    });
  let restarts = 0;
  const extras = createKRouterExtras({
    home,
    pythonBinary: python,
    vaults,
    onChanged: () => {
      restarts += 1;
    },
  });
  await extras.load();
  const first = await extras.start("rebuild");
  assert.deepEqual(first.running.operation, "rebuild");
  const second = await extras.start("install");
  assert.deepEqual(second.running.operation, "rebuild");
  assert.equal(second.error, "busy");
  await waitFor(() => typeof releaseVaults === "function");
  await extras.cancel();
  releaseVaults([]);
  const cancelled = await waitFor(async () => {
    const state = await extras.status();
    return state.running === null ? state : false;
  });
  assert.equal(cancelled.error, "cancelled");
  assert.equal(cancelled.running, null);
  assert.equal(restarts, 0, "cancelled tasks must not restart the embedded engine");
});

test("install failure is classified and disables only unavailable configured features", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "krouter-extras-install-failure-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const extrasRoot = join(home, "memory", "extras");
  await mkdir(extrasRoot, { recursive: true });
  await writeFile(
    join(extrasRoot, "pip.pyz"),
    Buffer.concat([Buffer.from("#!/usr/bin/env python\n"), Buffer.alloc(100_100)]),
  );
  await writeFile(
    join(extrasRoot, "settings.json"),
    JSON.stringify({ semantic: false, rerank: true }),
  );
  const extras = createKRouterExtras({ home, pythonBinary: python });
  await extras.load();
  await extras.start("install");
  const state = await waitFor(async () => {
    const current = await extras.status();
    return current.running === null ? current : false;
  });
  assert.equal(state.error, "dependency-install-failed");
  assert.deepEqual(state.settings, { semantic: false, rerank: false });
  assert.deepEqual(JSON.parse(await readFile(join(extrasRoot, "settings.json"), "utf8")), {
    semantic: false,
    rerank: false,
  });
});

test(
  "cancel terminates an install blocked on the pip bootstrap download",
  { timeout: 10000 },
  async (t) => {
    const { createServer } = await import("node:net");
    const home = await mkdtemp(join(tmpdir(), "krouter-extras-cancel-process-"));
    t.after(() => rm(home, { recursive: true, force: true }));
    const server = createServer((socket) => {
      socket.on("data", () => {});
      socket.on("error", () => {});
    });
    await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
    const address = server.address();
    const proxy = `http://127.0.0.1:${address.port}`;
    const old = {
      http: process.env.HTTP_PROXY,
      https: process.env.HTTPS_PROXY,
      no: process.env.NO_PROXY,
    };
    process.env.HTTP_PROXY = proxy;
    process.env.HTTPS_PROXY = proxy;
    process.env.NO_PROXY = "";
    let connectedResolve;
    const connected = new Promise((resolveConnected) => {
      connectedResolve = resolveConnected;
    });
    server.on("connection", connectedResolve);
    const extras = createKRouterExtras({ home, pythonBinary: python });
    try {
      await extras.load();
      await extras.start("install");
      await Promise.race([
        connected,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("installer did not reach pip proxy")), 5000),
        ),
      ]);
      await extras.cancel();
      const state = await waitFor(async () => {
        const current = await extras.status();
        return current.running === null ? current : false;
      });
      assert.equal(state.error, "cancelled");
    } finally {
      await extras.close();
      server.close();
      if (old.http === undefined) delete process.env.HTTP_PROXY;
      else process.env.HTTP_PROXY = old.http;
      if (old.https === undefined) delete process.env.HTTPS_PROXY;
      else process.env.HTTPS_PROXY = old.https;
      if (old.no === undefined) delete process.env.NO_PROXY;
      else process.env.NO_PROXY = old.no;
    }
  },
);

test(
  "pip import guards end with dependency phase before a fresh probe",
  { timeout: 15000 },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), "krouter-extras-pip-guard-"));
    t.after(() => rm(home, { recursive: true, force: true }));
    const extrasRoot = join(home, "memory", "extras");
    await mkdir(extrasRoot, { recursive: true });
    const fakePip = `import os,sys
from pathlib import Path
site=Path(os.environ['HUILIMA_KROUTER_EXTRAS_HOME'])/'site-packages'
(site/'fastembed'/'rerank').mkdir(parents=True,exist_ok=True)
for name in ['fastembed/__init__.py','fastembed/rerank/__init__.py','fastembed/rerank/cross_encoder.py','numpy.py']:
 (site/name).write_text('',encoding='utf-8')
class PipGuard:
 def find_spec(self,fullname,*args):
  if fullname.startswith(('fastembed','numpy')): raise RuntimeError('Blocked import after pip install')
sys.meta_path.insert(0,PipGuard())
`;
    await writeFile(join(extrasRoot, "pip.pyz"), fakePip + "#".repeat(100001));
    const helper = resolve("company/gateway/memory/krouter-extras.py");
    const bootstrap =
      "import runpy,sys; vendor,site,helper=sys.argv[1:4]; sys.path[:0]=[vendor,site]; sys.argv=[helper,*sys.argv[4:]]; runpy.run_path(helper,run_name='__main__')";
    async function run(operation) {
      const child = spawn(
        python,
        [
          "-I",
          "-X",
          "utf8",
          "-c",
          bootstrap,
          scripts,
          join(extrasRoot, "site-packages"),
          helper,
          operation,
          '{"vaults":[]}',
        ],
        {
          env: { ...process.env, HUILIMA_KROUTER_EXTRAS_HOME: extrasRoot },
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let output = "";
      child.stdout.on("data", (chunk) => {
        output += chunk;
      });
      child.stderr.on("data", (chunk) => {
        output += chunk;
      });
      const [code] = await once(child, "close");
      assert.equal(code, 0, output);
      return output;
    }
    assert.match(await run("dependencies"), /KROUTER_EXTRAS_PROGRESS:dependency:5/);
    const probe = await run("probe");
    assert.match(probe, /"fastembed":true/);
    assert.match(probe, /"numpy":true/);
    assert.match(probe, /"crossEncoder":true/);
  },
);

test(
  "MCP subprocess wrapper preserves the Popen class required by Windows asyncio",
  { timeout: 15000 },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), "krouter-extras-popen-"));
    t.after(() => rm(home, { recursive: true, force: true }));
    const entry = join(home, "popen-check.py");
    await writeFile(
      entry,
      "import subprocess,asyncio\nclass Derived(subprocess.Popen): pass\nassert isinstance(subprocess.Popen,type)\nprint('Popen-class-compatible')\n",
    );
    const extras = createKRouterExtras({ home, pythonBinary: python });
    await extras.load();
    const launch = extras.bootstrap([entry, "--vault", home]);
    const child = spawn(launch.pythonBinary, launch.args, {
      env: launch.env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    const [code] = await once(child, "close");
    assert.equal(code, 0, output);
    assert.match(output, /Popen-class-compatible/);
  },
);

for (const action of ["cancel", "close"]) {
  test(
    `${action} during final dependency probe never enables extras or restarts MCP`,
    { timeout: 15000 },
    async (t) => {
      const { createMemoryAdminFixture } =
        await import("../test/automatic-memory-browser-smoke.mjs");
      const fixture = await createMemoryAdminFixture();
      t.after(() => fixture.close());
      await writeFile(
        join(fixture.root, "site-packages", "fastembed", "__init__.py"),
        [
          "import os,time",
          "from pathlib import Path",
          "root=Path(os.environ['HUILIMA_KROUTER_EXTRAS_HOME'])",
          "if (root/'cache'/'krouter'/'models'/'jina-reranker-v2-base-multilingual-q'/'onnx'/'model.onnx').exists():",
          " (root/'probe-entered').write_text('1')",
          " for _ in range(200):",
          "  if (root/'probe-release').exists(): break",
          "  time.sleep(0.025)",
        ].join("\n") + "\n",
      );
      await fixture.extras.start("install");
      await waitFor(async () => {
        try {
          return await readFile(join(fixture.root, "probe-entered"), "utf8");
        } catch {
          return false;
        }
      });
      const stopped = fixture.extras[action]();
      await writeFile(join(fixture.root, "probe-release"), "1");
      await stopped;
      const state = await waitFor(async () => {
        const status = await fixture.extras.status();
        return status.running ? false : status;
      });
      assert.equal(state.error, "cancelled");
      assert.deepEqual(state.settings, { semantic: false, rerank: false });
      assert.equal(fixture.restarts(), 0);
    },
  );
}
