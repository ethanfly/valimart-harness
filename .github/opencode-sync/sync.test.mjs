import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import test from "node:test"
import { choose, plan, prepare } from "./sync.mjs"

const tag = "v2.6.6"
const commit = "1".repeat(40)
const base = "2".repeat(40)
const sha = "3".repeat(40)
const releases = (...tags) => tags.map((tag_name) => ({ tag_name, prerelease: false, draft: false }))

test("selects the highest stable OpenCode release, never components, previews, drafts or downgrades", () => {
  assert.equal(choose([
    ...releases("v2.6.10", "cli-rs-v4.0.0", "v2.7.0-dev", "v2.6.9", "v2.6.99+foo", "v2.07.0"),
    { ...releases("v3.0.0")[0], prerelease: true },
    { ...releases("v4.0.0")[0], draft: true },
  ], tag), "v2.6.10")
  assert.equal(choose(releases(tag, "v2.6.5"), tag), tag)
  assert.equal(choose(releases("v2.5.0"), tag), tag)
  assert.throws(() => choose(releases("process-daemon-v3.0.1"), tag))
})

test("same release does nothing, moved tags and divergent history are rejected", async () => {
  const api = (p) => p.startsWith("releases?") ? releases(tag) : { sha: commit }
  assert.equal(await plan({ tag, commit, base }, api), undefined)
  await assert.rejects(plan({ tag, commit: sha, base }, api), /moved/)
  const next = (status) => (p) => {
    if (p.startsWith("releases?")) return releases("v2.7.0")
    if (p.startsWith("compare/")) return { status }
    return p === "commits/" + tag ? { sha: commit, parents: [{ sha: base }] } : { sha }
  }
  await assert.rejects(plan({ tag, commit, base }, next("diverged")), /history/)
  assert.deepEqual(await plan({ tag, commit, base }, next("ahead")), { tag: "v2.7.0", commit: sha, base: sha })
})

async function repo(t, conflict) {
  const path = await mkdtemp(join(tmpdir(), "opencode-sync-"))
  t.after(() => rm(path, { recursive: true, force: true }))
  const git = (...args) => execFileSync("git", args, { cwd: path, encoding: "utf8" }).trim()
  const put = async (file, value) => {
    await mkdir(dirname(join(path, file)), { recursive: true })
    await writeFile(join(path, file), value + "\n")
  }
  const save = (message) => {
    git("add", "-A")
    git("commit", "-qm", message)
    return git("rev-parse", "HEAD")
  }
  const pkg = (name, version, extra = {}) => JSON.stringify({ name, version, description: name, ...extra }, null, 2)
  git("init", "-q", "-b", "main")
  git("config", "user.name", "Fixture")
  git("config", "user.email", "fixture@example.invalid")
  git("config", "core.autocrlf", "false")
  await put("package.json", pkg("opencode", "2.6.6"))
  await put("shared", "A\n2\n3\n4\n5\n6\nZ")
  await put("obsolete", "remove")
  const old = save("import point")
  await put("package.json", pkg("opencode", "2.7.0", { dependency: "new" }))
  await put("shared", "A\n2\n3\n4\n5\n6\nnew")
  await put("new", "new file")
  await put(".github/workflows/new.yml", "foreign workflow")
  await put("README.md", "upstream docs")
  await put("company/gateway/index.js", "upstream file")
  git("rm", "-q", "obsolete")
  const target = save("new release")
  git("checkout", "-q", "--orphan", "product", old)
  await put("package.json", pkg("valimart-harness", "5.0.0"))
  await put("shared", "custom\n2\n3\n4\n5\n6\n" + (conflict ? "conflict" : "Z"))
  await put("README.md", "company docs")
  await put("company/gateway/index.js", "gateway")
  await put(".github/opencode-sync/upstream.json", JSON.stringify({ tag, commit, base: old }))
  await put("packages/desktop/features/settings/src/pages/about.rs", "rune.settings.about.thanks https://github.com/anomalyco/opencode")
  await put("packages/cli/package.json", JSON.stringify({ bin: { valimart: "./src/index.ts" } }))
  const head = save("product snapshot")
  return { path, git, head, current: { tag, commit, base: old }, next: { tag: "v2.7.0", commit: target, base: target } }
}

test("unrelated snapshot gets a reproducible merged tree without modifying the current checkout", async (t) => {
  const { path, git, head, current, next } = await repo(t, false)
  const tree = await prepare(path, current, next)
  assert.equal(await prepare(path, current, next), tree)
  const show = (file) => git("show", tree + ":" + file)
  assert.equal(show("shared"), "custom\n2\n3\n4\n5\n6\nnew")
  assert.equal(show("README.md"), "company docs")
  assert.equal(show("company/gateway/index.js"), "gateway")
  assert.equal(show("new"), "new file")
  assert.equal(git("ls-tree", tree, "obsolete", ".github/workflows/new.yml"), "")
  assert.deepEqual(JSON.parse(show("package.json")), {
    name: "valimart-harness", version: "5.0.0", description: "valimart-harness", dependency: "new",
  })
  assert.deepEqual(JSON.parse(show(".github/opencode-sync/upstream.json")), next)
  assert.equal(git("rev-parse", "HEAD"), head)
  assert.equal(git("status", "--porcelain"), "")
  assert.ok((await readFile(join(path, "shared"), "utf8")).endsWith("Z\n"))
})

test("overlapping changes fail without mutating HEAD, files or the index", async (t) => {
  const { path, git, head, current, next } = await repo(t, true)
  await assert.rejects(prepare(path, current, next), /shared/)
  assert.equal(git("rev-parse", "HEAD"), head)
  assert.equal(git("status", "--porcelain"), "")
})
