import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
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
} finally {
  await rm(home, { recursive: true, force: true })
}
