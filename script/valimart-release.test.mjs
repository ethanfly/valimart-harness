import assert from "node:assert/strict"
import { test } from "node:test"
import { execFileSync } from "node:child_process"
import { readFile } from "node:fs/promises"
import { releaseVersion } from "./valimart-release.mjs"

test("a run has one stable desktop and gateway version, including retries", () => {
  assert.equal(releaseVersion("5.0.0", "1"), "5.0.1")
  assert.equal(releaseVersion("5.1.2", "42"), "5.1.44")
  assert.equal(releaseVersion("5.1.2", "42"), releaseVersion("5.1.2", "42"))
  for (const [base, run] of [["5.0.0-beta", "2"], ["05.0.0", "2"], ["5.0.0", "0"], ["5.0.0", "-1"], ["5.0.1", "65535"], ["65536.0.0", "2"]]) {
    assert.throws(() => releaseVersion(base, run))
  }
})

test("gateway reports the version without database or origin settings", async () => {
  const { version } = JSON.parse(await readFile("package.json", "utf8"))
  const value = execFileSync(process.execPath, ["company/gateway/server.mjs", "--version"], { encoding: "utf8" })
  assert.equal(value.trim(), version)
})
