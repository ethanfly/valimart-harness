import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, rmdir, stat, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { embeddedKRouter } from "./embedded.mjs";
import { createKRouterExtras } from "./krouter-extras.mjs";
import { employeeDirectory } from "../employees.mjs";
import { bankFor } from "./memory.mjs";

const python = process.env.KROUTER_PYTHON || (process.platform === "win32" ? "python" : "python3");

test("embedded membership sync batches employees, handles both SQLite writers and retries failed publication", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "huilima-members-"));
  const file = join(home, "employees.sqlite");
  const tenantId = "fixture";
  const directory = employeeDirectory(file, tenantId);
  const other = employeeDirectory(file, tenantId);
  let snapshots = 0;
  const engine = embeddedKRouter({
    home,
    readMembersSince(revision) {
      const result = directory.memoryMembersSince(revision);
      if (result) snapshots++;
      return result;
    },
  });
  t.after(async () => {
    await engine.close();
    directory.close();
    other.close();
    await rm(home, { recursive: true, force: true, maxRetries: 3 });
  });
  const add = directory.db.prepare("INSERT INTO employees VALUES(?,?,?,?,?,?,?)");
  directory.writeTransaction(() => {
    for (let i = 0; i < 110; i++)
      add.run(tenantId, `member${i}`, "ops", "fixture", "[]", "unused", "unused");
    add.run("another", "outside", "other", "fixture", "[]", "unused", "unused");
  });
  const users = join(home, "memory", "users");
  // 模拟替换文件失败。此时版本和内存登记均不能提前生效。
  await mkdir(users, { recursive: true });
  await assert.rejects(async () => engine.vaults());
  await rmdir(users);
  const member = { tenantId, employeeId: "member109", roleId: "ops" };
  const bank = bankFor(member, "personal");
  const [vaults, vault, again] = await Promise.all([
    engine.vaults(),
    engine.vaultFor(bank),
    engine.vaults(),
  ]);
  assert.equal(snapshots, 2);
  assert.equal(vaults.length, 112);
  assert.deepEqual(again, vaults);
  assert.equal(vault, join(home, "memory", "vaults", bank));
  assert.equal(engine.running, false);
  const lines = (await readFile(users, "utf8")).trim().split("\n");
  assert.equal(lines.length, 110);
  assert.ok(lines.every((line) => line.startsWith("member")));
  const original = await stat(users);
  directory.setTaskChannel("off");
  await engine.vaults();
  assert.equal((await stat(users)).ino, original.ino);
  const token = await readFile(engine.tokenFileFor(member.employeeId));
  const profile = other.profile(member.employeeId);
  assert.equal(
    other.updateProfile(member.employeeId, { ...profile, roleId: "new" }, () => true),
    "saved",
  );
  const newRole = bankFor({ ...member, roleId: "new" }, "role");
  assert.ok((await engine.vaults()).includes(join(home, "memory", "vaults", newRole)));
  assert.ok((await readFile(users, "utf8")).includes(newRole));
  assert.deepEqual(await readFile(engine.tokenFileFor(member.employeeId)), token);
  assert.equal(
    directory.deleteEmployee(member.employeeId, "admin", member.employeeId, () => true),
    "saved",
  );
  await assert.rejects(engine.vaultFor(bank), /Unregistered/);
  assert.ok(!(await readFile(users, "utf8")).includes(member.employeeId));
});

for (const duringStartup of [false, true]) {
  test(
    `close prevents ${duringStartup ? "in-flight" : "queued"} embedded startup from surviving shutdown`,
    { timeout: 5000 },
    async (t) => {
      const home = await mkdtemp(join(tmpdir(), "huilima-engine-close-"));
      const launching = Promise.withResolvers();
      const engine = embeddedKRouter({
        home,
        extras: {
          bootstrap() {
            launching.resolve();
            return {
              pythonBinary: process.execPath,
              args: [
                "-e",
                `console.error(JSON.stringify({listening:'http://127.0.0.1:10001'}));setInterval(()=>{},60000)`,
              ],
            };
          },
        },
      });
      t.after(async () => {
        await engine.close();
        await rm(home, { recursive: true, force: true, maxRetries: 3 });
      });
      await engine.provision("fixture", ["personal-fixture"]);
      const pending = Promise.allSettled([engine.ensureStarted(), engine.restart()]);
      if (duringStartup) await launching.promise;
      const closing = engine.close();
      const results = await pending;
      await closing;
      assert.equal(engine.running, false);
      assert.deepEqual(
        results.map((result) => result.status),
        ["rejected", "rejected"],
      );
      assert.equal(engine.close(), closing);
      await assert.rejects(engine.ensureStarted(), /closed/);
      await assert.rejects(engine.restart(), /closed/);
    },
  );
}

async function rpc(origin, bank, token, id) {
  return fetch(`${origin}/mcp/${bank}`, {
    method: "POST",
    redirect: "error",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "0" },
      },
    }),
    signal: AbortSignal.timeout(5000),
  });
}

test(
  "embedded HTTP starts with more banks than a Windows command line can hold",
  { timeout: 30000 },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), "huilima-large-team-"));
    const extras = createKRouterExtras({ home, pythonBinary: python });
    const members = Array.from({ length: 230 }, (_, i) => ({
      tenantId: "fixture",
      employeeId: `member${i}`,
      roleId: "ops",
    }));
    const engine = embeddedKRouter({
      home,
      extras,
      readMembersSince: (revision) => (revision === 1 ? null : { revision: 1, members }),
    });
    t.after(async () => {
      await extras.close();
      await engine.close();
      await rm(home, { recursive: true, force: true, maxRetries: 3 });
    });
    await extras.load();
    const origin = await engine.ensureStarted();
    const last = members.at(-1);
    const bank = bankFor(last, "personal");
    const token = (await readFile(engine.tokenFileFor(last.employeeId), "utf8")).trim();
    const response = await rpc(origin, bank, token, 1);
    assert.equal(response.status, 200);
    await response.body.cancel();
  },
);

test(
  "embedded KRouter state machine: empty start, provision, isolation, restart",
  { timeout: 60000 },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), "huilima-embedded-"));
    const embedded = embeddedKRouter({ home, pythonBinary: python });
    t.after(async () => {
      await embedded.close().catch(() => {});
      await rm(home, { recursive: true, force: true, maxRetries: 3 });
    });

    // 空目录：ensureStarted 返回空串而不抛错，网关可先行启动。
    assert.equal(await embedded.ensureStarted(), "");

    await embedded.provision("mei", ["company-a", "role-b", "personal-c"]);
    const origin = await embedded.ensureStarted();
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(
      (await fetch(`${origin}/healthz`, { signal: AbortSignal.timeout(3000) })).status,
      200,
    );

    const token = (await readFile(join(home, "memory", "tokens", "mei.token"), "utf8")).trim();
    assert.equal((await rpc(origin, "personal-c", token, 1)).status, 200);
    assert.notEqual((await rpc(origin, "personal-c", "x".repeat(48), 2)).status, 200);

    // 引入新 bank 的员工触发重启；ensureStarted 后新 bank 可用。
    await embedded.provision("li", ["company-a", "role-b", "personal-d"]);
    const origin2 = await embedded.ensureStarted();
    const liToken = (await readFile(join(home, "memory", "tokens", "li.token"), "utf8")).trim();
    assert.equal((await rpc(origin2, "personal-d", liToken, 3)).status, 200);
    assert.equal(origin2, origin, "restart must reuse the port published by the first process");

    await embedded.stopChild();
    await unlink(join(home, "memory", "users"));
    const restored = await embedded.ensureStarted();
    assert.equal((await rpc(restored, "personal-d", liToken, 4)).status, 200);
    assert.notEqual((await rpc(restored, "personal-c", liToken, 5)).status, 200);

    await embedded.close();
    assert.equal(embedded.running, false);
  },
);

test("restart reuses tokens and vaults", { timeout: 60000 }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "huilima-embedded-restart-"));
  const first = embeddedKRouter({ home, pythonBinary: python });
  await first.provision("mei", ["company-a", "role-b", "personal-c"]);
  await first.ensureStarted();
  const token = (await readFile(join(home, "memory", "tokens", "mei.token"), "utf8")).trim();
  await first.close();

  const second = embeddedKRouter({ home, pythonBinary: python });
  t.after(async () => {
    await second.close().catch(() => {});
    await rm(home, { recursive: true, force: true, maxRetries: 3 });
  });
  await second.provision("mei", ["company-a", "role-b", "personal-c"]);
  const tokenAfter = (await readFile(join(home, "memory", "tokens", "mei.token"), "utf8")).trim();
  assert.equal(tokenAfter, token, "restart must reuse the existing employee token");
  const origin = await second.ensureStarted();
  assert.equal((await rpc(origin, "personal-c", tokenAfter, 9)).status, 200);
  await second.close();
});
