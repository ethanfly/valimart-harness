import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { employeeDirectory } from "../employees.mjs";
import {
  Fault,
  SharedManagementFault,
  renderSkillManagement,
  renderMcpManagement,
  saveSharedManagement,
} from "../share-management.mjs";
import { shareManagementScript } from "../share-management-script.mjs";

const skill = { name: "guidelines", content: "# Company\nUse good judgement." };
const server = { name: "docs", type: "http", url: "https://example.test/mcp", headers: {} };
const config = () => ({ skills: [skill], mcpServers: [server] });
const revisionFrom = (html) => html.match(/name="revision" value="([a-f0-9]{64})"/)[1];
async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), "share-management-"));
  const path = join(home, "employees.sqlite");
  const directory = employeeDirectory(path, "fixture");
  t.after(async () => {
    directory.close();
    await rm(home, { recursive: true, force: true });
  });
  const options = { directory, admitted: () => true };
  const revision = () =>
    revisionFrom(renderSkillManagement({ shareConfig: directory.shareConfig() }));
  const submit = (kind, fields) =>
    saveSharedManagement(new URLSearchParams({ revision: revision(), ...fields }), options, kind);
  return { directory, options, submit, revision, path };
}
const expectFault = (fn, status) =>
  assert.throws(fn, (error) => error instanceof Fault && error.status === status);

test("independent lists render escaped content, forms, limits and external-only script", () => {
  const data = {
    shareConfig: {
      skills: [{ name: "safe", content: '</textarea><script>alert("x")</script>' }],
      mcpServers: [server],
    },
  };
  assert.equal(Fault, SharedManagementFault);
  const skills = renderSkillManagement(data);
  const mcp = renderMcpManagement(data);
  assert.match(skills, /action="\/admin\/settings\/skills"/);
  assert.match(skills, /&lt;\/textarea&gt;&lt;script&gt;/);
  assert.doesNotMatch(skills, /<script>alert|onchange=|onclick=/);
  assert.match(skills, /accept="\.md/);
  assert.match(skills, /maxlength="32768"/);
  assert.match(mcp, /action="\/admin\/settings\/mcp"/);
  assert.match(mcp, /Raw JSON/);
  assert.match(mcp, /stdio/);
  assert.match(mcp, /name="payload"/);
  assert.doesNotMatch(skills, /<script/);
  assert.doesNotMatch(mcp, /<script/);
  assert.doesNotMatch(skills + mcp, /<form class="form-grid"/);
  assert.match(skills, /<form class="fields"/);
  assert.match(mcp, /<form class="fields"/);
  assert.match(skills, /<div class="form-grid">/);
  assert.equal(revisionFrom(skills), revisionFrom(mcp));
  assert.match(renderSkillManagement(), /还没有共享技能/);
  assert.match(renderMcpManagement(), /还没有共享 MCP/);
  assert.doesNotThrow(() => new Function(shareManagementScript));
});

test("real directory skill CRUD and rename preserve MCP, reopen persists", async (t) => {
  const f = await fixture(t);
  f.directory.saveShareConfig(config());
  f.submit("skills", { action: "upsert", name: "review", content: "# Review" });
  assert.deepEqual(f.directory.shareConfig().mcpServers, [server]);
  f.submit("skills", {
    action: "upsert",
    originalName: "review",
    name: "review-2",
    content: "# Revised",
  });
  assert.deepEqual(f.directory.shareConfig().skills[1], { name: "review-2", content: "# Revised" });
  f.submit("skills", { action: "delete", originalName: "guidelines" });
  const reopened = employeeDirectory(f.path, "fixture");
  try {
    assert.deepEqual(
      reopened.shareConfig().skills.map((s) => s.name),
      ["review-2"],
    );
  } finally {
    reopened.close();
  }
  f.submit("skills", { action: "delete", originalName: "review-2" });
  assert.deepEqual(f.directory.shareConfig(), { skills: [], mcpServers: [server] });
});

test("structured MCP CRUD preserves skills and normalizes HTTP alias", async (t) => {
  const f = await fixture(t);
  f.directory.saveShareConfig(config());
  f.submit("mcp", {
    action: "upsert",
    name: "search",
    type: "streamableHttp",
    url: "https://example.test/search",
    headers: '{"X-Tenant":"fixture"}',
  });
  assert.deepEqual(f.directory.shareConfig().skills, [skill]);
  assert.equal(f.directory.shareConfig().mcpServers[1].type, "http");
  f.submit("mcp", {
    action: "upsert",
    originalName: "search",
    name: "search-v2",
    type: "sse",
    url: "https://example.test/sse",
  });
  assert.equal(f.directory.shareConfig().mcpServers[1].type, "sse");
  f.submit("mcp", { action: "delete", originalName: "docs" });
  assert.equal(f.directory.shareConfig().mcpServers.length, 1);
  assert.deepEqual(f.directory.shareConfig().skills, [skill]);
});

test("raw MCP supports conventional map, current wrapper and direct arrays; preserves skills", async (t) => {
  const f = await fixture(t);
  f.directory.saveShareConfig(config());
  for (const raw of [
    { mcpServers: { search: { url: "https://example.test/mcp" } } },
    { mcpServers: [{ ...server, name: "search" }] },
    [{ ...server, name: "search" }],
  ]) {
    f.submit("mcp", { action: "import", payload: JSON.stringify(raw) });
    assert.equal(f.directory.shareConfig().mcpServers[0].name, "search");
    assert.equal(f.directory.shareConfig().mcpServers[0].type, "http");
    assert.deepEqual(f.directory.shareConfig().skills, [skill]);
  }
  f.submit("mcp", { action: "import", payload: '{"mcpServers":[],"skills":[]}' });
  assert.deepEqual(f.directory.shareConfig(), { skills: [skill], mcpServers: [] });
});

test("whole-config stale and missing revisions return 409 without losing cross-page edits", async (t) => {
  const f = await fixture(t);
  const original = f.revision();
  f.submit("skills", { action: "upsert", name: "first", content: "new" });
  const snapshot = f.directory.shareConfig();
  for (const revision of [original, "", "invalid"]) {
    expectFault(() => f.submit("mcp", { revision, action: "import", payload: "[]" }), 409);
    assert.deepEqual(f.directory.shareConfig(), snapshot);
  }
  const other = employeeDirectory(f.path, "fixture");
  const token = f.revision();
  try {
    other.saveShareConfig(config());
  } finally {
    other.close();
  }
  expectFault(
    () => f.submit("skills", { revision: token, action: "delete", originalName: "first" }),
    409,
  );
  assert.deepEqual(f.directory.shareConfig(), config());
});

test("duplicates, rename conflicts and disappeared targets do not mutate either list", async (t) => {
  const f = await fixture(t);
  f.directory.saveShareConfig({
    skills: [skill, { name: "review", content: "review" }],
    mcpServers: [server],
  });
  const before = f.directory.shareConfig();
  for (const [kind, fields, status] of [
    ["skills", { action: "upsert", name: "guidelines", content: "overwrite" }, 400],
    [
      "skills",
      { action: "upsert", originalName: "review", name: "guidelines", content: "overwrite" },
      400,
    ],
    ["mcp", { action: "upsert", name: "docs", type: "http", url: server.url }, 400],
    ["mcp", { action: "import", payload: JSON.stringify([server, server]) }, 400],
    ["skills", { action: "delete", originalName: "gone" }, 409],
    [
      "mcp",
      { action: "upsert", originalName: "gone", name: "new", type: "http", url: server.url },
      409,
    ],
    ["skills", { action: "import", payload: "[]" }, 400],
    ["skills", { action: "unknown" }, 400],
  ]) {
    expectFault(() => f.submit(kind, fields), status);
    assert.deepEqual(f.directory.shareConfig(), before);
  }
});

test("raw and structured MCP reject stdio, commands, credentials, invalid URL/header/shape", async (t) => {
  const f = await fixture(t);
  f.directory.saveShareConfig(config());
  for (const raw of [
    { mcpServers: { local: { command: "node", args: ["server.js"] } } },
    [{ ...server, type: "stdio", command: "node" }],
    [{ ...server, type: null }],
    [{ ...server, type: "http", env: {} }],
    [{ ...server, url: "file:///tmp/server" }],
    [{ ...server, headers: { Authorization: "Bearer fixture" } }],
    [{ ...server, headers: { "X-Test": "value\r\nInjected" } }],
    { mcpServers: { docs: { ...server, name: "mismatch" } } },
    { mcpServers: null },
    {},
    5,
  ])
    expectFault(() => f.submit("mcp", { action: "import", payload: JSON.stringify(raw) }), 400);
  for (const headers of ["not-json", "[]", "null", '{"Host":"other.test"}'])
    expectFault(
      () =>
        f.submit("mcp", { action: "upsert", name: "new", type: "http", url: server.url, headers }),
      400,
    );
  expectFault(() => f.submit("mcp", { action: "import", payload: "{" }), 400);
  assert.deepEqual(f.directory.shareConfig(), config());
});

test("skill Unicode character limits and resource count limits reuse schema", async (t) => {
  const f = await fixture(t);
  const text = "记".repeat(32768);
  f.submit("skills", { action: "upsert", name: "unicode", content: text });
  assert.equal(f.directory.shareConfig().skills[0].content, text);
  for (const content of [text + "忆", " "])
    expectFault(
      () =>
        f.submit("skills", { action: "upsert", originalName: "unicode", name: "unicode", content }),
      400,
    );
  expectFault(() => f.submit("skills", { action: "upsert", name: "../bad", content: "text" }), 400);
  const max = Array.from({ length: 64 }, (_, i) => ({ name: `skill-${i}`, content: "x" }));
  f.directory.saveShareConfig({ skills: max, mcpServers: [] });
  expectFault(() => f.submit("skills", { action: "upsert", name: "extra", content: "x" }), 400);
  const many = Array.from({ length: 33 }, (_, i) => ({ ...server, name: `mcp-${i}` }));
  expectFault(() => f.submit("mcp", { action: "import", payload: JSON.stringify(many) }), 400);
  assert.equal(f.directory.shareConfig().skills.length, 64);
});

test("revoked admission, disabled storage and invalid stored config fail closed", async (t) => {
  const f = await fixture(t);
  const data = new URLSearchParams({
    revision: f.revision(),
    action: "upsert",
    name: "new",
    content: "text",
  });
  expectFault(
    () => saveSharedManagement(data, { ...f.options, admitted: () => false }, "skills"),
    401,
  );
  let checks = 0;
  expectFault(
    () => saveSharedManagement(data, { ...f.options, admitted: () => ++checks === 1 }, "skills"),
    401,
  );
  expectFault(
    () => saveSharedManagement(data, { directory: {}, admitted: () => true }, "skills"),
    503,
  );
  expectFault(() => saveSharedManagement(data, f.options, "bad"), 400);
  assert.equal(f.directory.shareConfig(), null);
  f.directory.saveShareConfig({ skills: [{ name: "invalid", content: "" }], mcpServers: [] });
  expectFault(() => saveSharedManagement(data, f.options, "skills"), 503);
  f.directory.saveShareConfig({ skills: [skill], mcpServers: { broken: server } });
  expectFault(() => saveSharedManagement(data, f.options, "mcp"), 503);
  expectFault(() => renderSkillManagement({ shareConfig: f.directory.shareConfig() }), 503);
});

test("failed writes roll back whole transaction", async (t) => {
  const f = await fixture(t);
  f.directory.saveShareConfig(config());
  const save = f.directory.saveShareConfig;
  f.directory.saveShareConfig = (next) => {
    save(next);
    throw new Error("fixture disk failure");
  };
  assert.throws(
    () => f.submit("skills", { action: "delete", originalName: skill.name }),
    /fixture disk failure/,
  );
  f.directory.saveShareConfig = save;
  assert.deepEqual(f.directory.shareConfig(), config());
});

test("File API script validates uploads, avoids stale reads and allows manual recovery", async () => {
  const listeners = new Map();
  const formListeners = new Map();
  const contentListeners = new Map();
  const input = {
    files: [],
    value: "",
    addEventListener: (event, callback) => listeners.set(event, callback),
  };
  const content = {
    value: "original",
    addEventListener: (event, callback) => contentListeners.set(event, callback),
  };
  const name = { value: "" };
  const status = { textContent: "" };
  const submit = { disabled: false };
  const form = {
    elements: { namedItem: (key) => (key === "content" ? content : name) },
    querySelector: (selector) =>
      selector === "[data-skill-file]"
        ? input
        : selector === "[data-file-status]"
          ? status
          : submit,
    addEventListener: (event, callback) => formListeners.set(event, callback),
  };
  runInNewContext(shareManagementScript, {
    document: { querySelectorAll: () => [form] },
    TextDecoder,
  });
  const change = async (file) => {
    input.files = file ? [file] : [];
    await listeners.get("change")();
  };
  const upload = (filename, bytes) => ({
    name: filename,
    size: bytes.byteLength,
    arrayBuffer: async () => bytes,
  });
  await change(upload("review.md", Buffer.from("# 审核内容")));
  assert.equal(content.value, "# 审核内容");
  assert.equal(name.value, "review");
  assert.equal(submit.disabled, false);
  await change(upload("too-large.md", Buffer.alloc(128 * 1024 + 1)));
  assert.equal(submit.disabled, true);
  assert.match(status.textContent, /128 KiB/);
  let prevented = false;
  formListeners.get("submit")({
    preventDefault: () => {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  contentListeners.get("input")();
  assert.equal(submit.disabled, false);
  await change(upload("not-utf8.md", Buffer.from([0xff, 0xfe])));
  assert.match(status.textContent, /UTF-8/);
  assert.equal(content.value, "# 审核内容");
  await change(upload("long.md", Buffer.from("记".repeat(32769))));
  assert.match(status.textContent, /32,768/);
  await change(upload("blank.md", Buffer.from(" ")));
  assert.match(status.textContent, /不能为空/);
  await change(upload("wrong.txt", Buffer.from("x")));
  assert.equal(submit.disabled, true);
  await change(undefined);
  assert.equal(submit.disabled, false);
  let release;
  const pending = change({
    name: "stale.md",
    size: 3,
    arrayBuffer: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  });
  await change(upload("current.md", Buffer.from("current")));
  release(Buffer.from("old"));
  await pending;
  assert.equal(content.value, "current");
  let releaseManual;
  const pendingManual = change({
    name: "manual.md",
    size: 3,
    arrayBuffer: () =>
      new Promise((resolve) => {
        releaseManual = resolve;
      }),
  });
  content.value = "manual";
  contentListeners.get("input")();
  releaseManual(Buffer.from("old"));
  await pendingManual;
  assert.equal(content.value, "manual");
  assert.equal(submit.disabled, false);
});
