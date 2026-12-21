import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

// Resolve against the staged artifact outside the checkout. A workspace install can hide missing packages.
const entry = pathToFileURL(resolve(process.argv[2], "company/gateway/server.mjs"))
const require = createRequire(entry)
for (const dep of ["ws", "mysql2/promise", "yaml"]) require(dep)
const { startGateway } = await import(entry.href)
const home = await mkdtemp(join(tmpdir(), "valimart-smoke-"))
try {
  const gateway = await startGateway({ home, tenantId: "smoke", port: 0 })
  try {
    const response = await fetch("http://127.0.0.1:" + gateway.port + "/healthz", { signal: AbortSignal.timeout(5000) })
    assert.equal(response.status, 200)
    assert.equal(await response.text(), "ok")
    console.log("Packaged gateway health check passed")
  } finally {
    await gateway.close()
  }
  // 仅检查进程存活无法发现漏打包的 Python 模块。用隔离员工验证实际交付包的写入和查询。
  const { embeddedKRouter } = await import(new URL("./memory/embedded.mjs", entry).href)
  const { bankFor, companyMemory } = await import(new URL("./memory/memory.mjs", entry).href)
  const principal = { tenantId: "sample", employeeId: "vt01", roleId: "dev", writableScopes: ["personal"] }
  const engine = embeddedKRouter({ home })
  try {
    await engine.provision(principal.employeeId, [bankFor(principal, "personal")])
    const memory = companyMemory({
      resolveOrigin: () => engine.ensureStarted(),
      tokenFor: async () => (await readFile(engine.tokenFileFor(principal.employeeId), "utf8")).trim(),
    })
    const text = "发行包便笺读写检查"
    const { run } = await memory.remember(principal, "personal", text)
    assert.ok((await memory.overview(principal, "personal")).overview.includes(run))
    for (const query of [run, "读写检查"]) assert.equal((await memory.recall(principal, "personal", query)).how, text)
    console.log("Packaged memory readback passed")
  } finally {
    await engine.close()
  }
} finally {
  await rm(home, { recursive: true, force: true })
}
