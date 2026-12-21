import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, mkdir, readdir, readFile, writeFile, rm, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { bankFor, companyMemory } from "./memory.mjs";

const alice = {
  tenantId: "company-a",
  roleId: "design",
  employeeId: "alice",
  writableScopes: ["personal", "role"],
};
const bob = { ...alice, employeeId: "bob", writableScopes: ["personal"] };

test("scopes derive from directory identity, not client paths or arbitrary ids", async () => {
  assert.equal(bankFor(alice, "role"), bankFor(bob, "role"));
  assert.notEqual(bankFor(alice, "personal"), bankFor(bob, "personal"));
  assert.notEqual(
    bankFor(alice, "personal"),
    bankFor({ ...alice, tenantId: "company-b" }, "personal"),
  );
  assert.throws(() => bankFor(alice, "../personal"));
  assert.throws(() => bankFor({ ...alice, roleId: null }, "role"));
  assert.throws(() => companyMemory({ origin: "http://example.com", tokenFor: () => "" }));
  const client = companyMemory({
    origin: "https://memory.invalid",
    tokenFor: () => assert.fail("unexpected credential lookup"),
  });
  await assert.rejects(client.remember(bob, "company", "denied"), /forbidden/);
});

test(
  "real KRouter: private writes, bank ACL, labelled recall, audit identity",
  { timeout: 60000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "huilima-krouter-test-"));
    const script = fileURLToPath(
      new URL("../../upstream/krouter/skill/krouter/scripts/mcp_server.py", import.meta.url),
    );
    const args = [script, "--http", "127.0.0.1:0", "--allow-write", "--workers", "1"];
    const users = join(root, "users");
    const bankA = bankFor(alice, "personal"),
      bankB = bankFor(bob, "personal"),
      shared = bankFor(alice, "role");
    for (const bank of [bankA, bankB, shared]) {
      await mkdir(join(root, bank));
      args.push("--bank", `${bank}=${join(root, bank)}`);
    }
    const fixture = fileURLToPath(new URL("../../upstream/krouter/template/", import.meta.url));
    await cp(fixture, join(root, shared), { recursive: true });
    const tokenA = randomBytes(32).toString("hex"),
      tokenB = randomBytes(32).toString("hex");
    const hash = (s) => createHash("sha256").update(s).digest("hex");
    await writeFile(
      users,
      `alice|sha256:${hash(tokenA)}|write|${bankA},${shared}\nbob|sha256:${hash(tokenB)}|write|${bankB},${shared}\n`,
    );
    const proc = spawn(
      process.env.KROUTER_PYTHON || (process.platform === "win32" ? "python" : "python3"),
      [...args, "--users", users],
      {
        stdio: ["ignore", "ignore", "pipe"],
        env: { ...process.env, PYTHONUTF8: "1", PYTHONDONTWRITEBYTECODE: "1" },
        windowsHide: true,
      },
    );
    const closed = once(proc, "close").catch(() => {});
    const lines = createInterface({ input: proc.stderr });
    t.after(async () => {
      lines.close();
      proc.kill();
      await closed;
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    });
    let origin;
    const timer = setTimeout(() => proc.kill(), 30000);
    try {
      for await (const line of lines) {
        if (line.startsWith("{")) {
          const address = JSON.parse(line).listening;
          if (address) {
            origin = new URL(address).origin;
            break;
          }
        }
      }
    } finally {
      clearTimeout(timer);
    }
    assert.ok(origin, "KRouter did not announce a listening address; verify KROUTER_PYTHON");
    const client = companyMemory({
      origin,
      tokenFor: (p) => (p.employeeId === "alice" ? tokenA : tokenB),
    });
    const privateNote = "huilima-personal-coral-27";
    const [receipt, roleReceipt] = await Promise.all([
      client.remember(alice, "personal", privateNote),
      client.remember(alice, "role", "role-shared-note"),
    ]);
    assert.ok(receipt.run);
    assert.ok(roleReceipt.run);
    const files = await readdir(join(root, bankA), { recursive: true });
    const documents = await Promise.all(
      files.filter((f) => f.endsWith(".md")).map((f) => readFile(join(root, bankA, f), "utf8")),
    );
    assert.ok(documents.some((s) => s.includes(privateNote) && s.includes("alice")));
    const strangerFiles = await readdir(join(root, bankB), { recursive: true });
    for (const f of strangerFiles.filter((f) => f.endsWith(".md")))
      assert.ok(!(await readFile(join(root, bankB, f), "utf8")).includes(privateNote));
    const lookup = await client.recall(bob, "personal", privateNote);
    assert.equal(lookup.refused, true);
    const known = await client.recall(bob, "role", "Seal the day from the log file");
    assert.equal(known.refused, false);
    assert.match(known.page, /Seal the day from the log file/i);
    const wrongToken = companyMemory({ origin, tokenFor: () => tokenB });
    await assert.rejects(wrongToken.remember(alice, "personal", "not allowed"), /HTTP 403/);
  },
);
