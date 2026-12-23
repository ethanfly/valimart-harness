import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { portalHandler } from "../handler.mjs";
import { bankFor, companyMemory } from "./memory.mjs";

const principal = { tenantId: "fixture", employeeId: "alice", roleId: "staff" };
const token = "fixture-credential-do-not-display-76543210";

async function upstream(t, options = {}) {
  const calls = [];
  const server = createServer(async (req, res) => {
    assert.equal(req.url, `/mcp/${bankFor(principal, "personal")}`);
    assert.equal(req.headers.authorization, `Bearer ${token}`);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const message = JSON.parse(Buffer.concat(chunks).toString());
    calls.push(message);
    if (!Object.hasOwn(message, "id")) {
      res.writeHead(202).end();
      return;
    }
    let result = {};
    if (message.method === "initialize")
      result = {
        protocolVersion: "2025-06-18",
        capabilities: {},
        serverInfo: { name: "fixture", version: "0" },
      };
    else if (message.method === "tools/list")
      result = { tools: options.disabled ? [] : [{ name: "krouter_topics" }] };
    else if (message.method === "tools/call") {
      assert.deepEqual(message.params, { name: "krouter_topics", arguments: {} });
      if (options.oversize) {
        res.writeHead(200, { "content-type": "application/json" }).end("x".repeat(1024 * 1024 + 1));
        return;
      }
      result = options.result;
    } else assert.fail(`unexpected ${message.method}`);
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((done) => server.close(done)));
  return {
    calls,
    memory: companyMemory({
      origin: `http://127.0.0.1:${server.address().port}`,
      tokenFor: () => token,
    }),
  };
}

async function http(t, memory) {
  let handler;
  const server = createServer((req, res) => handler(req, res)).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((done) => server.close(done)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  handler = portalHandler({ origin, memory, directory: { session: () => principal } });
  return () => fetch(`${origin}/desk/memory?scope=personal`);
}

test("an expired memory read is distinct from an empty result or an unavailable bank", async (t) => {
  const request = await http(t, { overview: async () => { throw new DOMException("expired", "TimeoutError"); } });
  const response = await request();
  assert.equal(response.status, 504);
  assert.match(await response.text(), /超时/);
});

test("external KRouter without topics fails closed, never substitutes recall", async (t) => {
  const { memory, calls } = await upstream(t, { disabled: true });
  const request = await http(t, memory);
  const response = await request();
  assert.equal(response.status, 503);
  assert.equal(await response.text(), "记忆服务暂不可用。");
  assert.ok(!calls.some((m) => m.method === "tools/call"));
});

test("an unfinished background index is reported separately from no hits or a timed out query", async (t) => {
  const request = await http(t, {
    overview: async () => { throw Object.assign(new Error("busy"), { code: "MEMORY_INDEX_REFRESHING" }); },
  });
  const response = await request();
  assert.equal(response.status, 503);
  assert.match(await response.text(), /记忆索引正在后台更新/);
});

test("overview strips local absolute paths and credentials while retaining relative pages", async (t) => {
  const text = [
    "topics: 11 in 1 groups",
    "- fixture [02 经验与方法/fixture.md]",
    `- ${token}`,
    "- Bearer unrelated-secret",
    "- password=another-secret",
    "- C:\\Users\\fixture\\secret folder\\vault.md",
    "- F:/Temp/private folder/vault.md",
    "- /var/lib/private folder/vault.md",
    "- \\\\server\\private folder\\vault.md",
    "- file:///Users/fixture/private.md",
    "- //network/private folder/vault.md",
    "- https://fixture-user:fixture-password@service.invalid/path",
  ].join("\n");
  const { memory } = await upstream(t, { result: { content: [{ type: "text", text }] } });
  const result = await memory.overview(principal, "personal");
  assert.equal(result.scope, "personal");
  assert.match(result.overview, /fixture \[02 经验与方法\/fixture.md\]/);
  for (const secret of [
    token,
    "unrelated-secret",
    "another-secret",
    "C:",
    "F:",
    "/var/lib",
    "server",
    "file://",
    "private folder",
    "network",
    "fixture-user",
    "fixture-password",
    "vault.md",
  ])
    assert.ok(!result.overview.includes(secret), `leaked ${secret}`);
});

test("malformed, rejected, oversized and unavailable topic replies use a fixed HTTP error", async (t) => {
  for (const options of [
    {
      result: { content: [{ type: "text", text: "C:/private/token-file: secret" }], isError: true },
    },
    { result: { content: [{ type: "image", data: "credential" }] } },
    { result: { content: [{ type: "text", text: "" }] } },
    { result: { content: [{ type: "text", text: "upstream error C:/private/vault" }] } },
    { result: { content: null } },
    { oversize: true },
  ]) {
    const { memory } = await upstream(t, options);
    const response = await (await http(t, memory))();
    assert.equal(response.status, 503);
    assert.equal(await response.text(), "记忆服务暂不可用。");
  }
  const memory = companyMemory({
    resolveOrigin: () => {
      throw new Error("C:/private/credentials");
    },
    tokenFor: () => token,
  });
  const response = await (await http(t, memory))();
  assert.equal(response.status, 503);
  assert.equal(await response.text(), "记忆服务暂不可用。");
});

test("invalid principal or scope never reaches the upstream credential lookup", async () => {
  const memory = companyMemory({
    origin: "https://memory.invalid",
    tokenFor: () => assert.fail("unexpected credential access"),
  });
  await assert.rejects(memory.overview(principal, "../personal"), /Invalid memory scope/);
  await assert.rejects(
    memory.overview({ ...principal, tenantId: "" }, "personal"),
    /Invalid memory scope/,
  );
  await assert.rejects(
    memory.overview({ ...principal, roleId: null }, "role"),
    /Missing membership/,
  );
});
