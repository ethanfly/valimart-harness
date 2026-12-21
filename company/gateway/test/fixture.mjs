import { mkdtemp, mkdir, cp, writeFile, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { randomBytes, createHash } from "node:crypto";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { bankFor } from "../memory/memory.mjs";
import { employeeDirectory } from "../employees.mjs";
import { startGateway } from "../server.mjs";
import { startZenTaoFixture } from "./zentao-fixture.mjs";

export async function gatewayFixture({
  cpaOrigin,
  cpaKeyFile,
  cpaManagementKeyFile,
  tasks = false,
  zentaoWebRequestType,
  zentaoPrebound,
} = {}) {
  const root = await mkdtemp(join(tmpdir(), "huilima-portal-test-"));
  const tenantId = "sample-company";
  const staff = {
    tenantId,
    employeeId: "test.employee",
    roleId: "design",
    displayName: "演示员工",
    password: randomBytes(20).toString("hex"),
    writableScopes: ["personal"],
  };
  const db = employeeDirectory(join(root, "employees.sqlite"), tenantId);
  const peer = { ...staff, employeeId: "test.peer", password: randomBytes(20).toString("hex") };
  try {
    await db.provision(staff);
    if (cpaManagementKeyFile) await db.provision(peer);
  } finally {
    db.close();
  }
  const token = randomBytes(32).toString("hex");
  const tokenDir = join(root, "tokens");
  await mkdir(tokenDir);
  await writeFile(join(tokenDir, `${bankFor(staff, "personal")}.token`), token, { mode: 0o600 });
  const users = join(root, "users");
  const vaults = ["company", "role", "personal"].map((scope) => bankFor(staff, scope));
  await writeFile(
    users,
    `${staff.employeeId}|sha256:${createHash("sha256").update(token).digest("hex")}|write|${vaults.join(",")}\n`,
  );
  const script = fileURLToPath(
    new URL("../../upstream/krouter/skill/krouter/scripts/mcp_server.py", import.meta.url),
  );
  const args = [
    script,
    "--http",
    "127.0.0.1:0",
    "--allow-write",
    "--workers",
    "1",
    "--users",
    users,
  ];
  for (const v of vaults) {
    const dir = join(root, v);
    await mkdir(dir);
    if (v === bankFor(staff, "role"))
      await cp(resolve(script, "../../../../template"), dir, { recursive: true });
    args.push("--bank", `${v}=${dir}`);
  }
  const python =
    process.env.KROUTER_PYTHON || (process.platform === "win32" ? "python" : "python3");
  const child = spawn(python, args, {
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide: true,
    env: { ...process.env, PYTHONUTF8: "1", PYTHONDONTWRITEBYTECODE: "1" },
  });
  const ended = once(child, "close").catch(() => {});
  const lines = createInterface({ input: child.stderr });
  let gateway;
  let zentao;
  const close = async () => {
    try {
      await gateway?.close();
    } finally {
      lines.close();
      child.kill();
      try {
        await Promise.all([ended, zentao?.close()]);
      } finally {
        await rm(root, { recursive: true, force: true, maxRetries: 3 });
      }
    }
  };
  try {
    let krouterOrigin;
    const timer = setTimeout(() => child.kill(), 20000);
    try {
      for await (const line of lines) {
        if (line.startsWith("{")) {
          const listening = JSON.parse(line).listening;
          if (listening) {
            krouterOrigin = new URL(listening).origin;
            break;
          }
        }
      }
    } finally {
      clearTimeout(timer);
    }
    if (!krouterOrigin) throw new Error("KRouter fixture did not start");
    if (tasks) zentao = await startZenTaoFixture(root, staff, zentaoWebRequestType, zentaoPrebound);
    gateway = await startGateway({
      home: root,
      tenantId,
      krouterOrigin,
      cpaOrigin,
      cpaKeyFile,
      cpaManagementKeyFile,
      settingsAdmin: staff.employeeId,
      ...(zentao && { zentaoBase: zentao.base, zentaoWebRequestType }),
      port: 0,
    });
    return { root, staff, peer, origin: gateway.origin, nativeChecks: zentao?.nativeChecks, close };
  } catch (error) {
    await close();
    throw error;
  }
}
