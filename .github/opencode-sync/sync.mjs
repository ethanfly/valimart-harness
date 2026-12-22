import { execFile } from "node:child_process"
import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"

const exec = promisify(execFile)
const upstream = "anomalyco/opencode"
const state = ".github/opencode-sync/upstream.json"
const stable = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const digest = /^[a-f0-9]{40}$/
const identity = ["-c", "user.name=github-actions[bot]", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com"]

function verify(pin) {
  if (!stable.test(pin.tag) || !digest.test(pin.commit) || !digest.test(pin.base)) throw Error("Invalid OpenCode pin")
}

function newer(a, b) {
  const left = a.slice(1).split(".").map(BigInt)
  const right = b.slice(1).split(".").map(BigInt)
  const i = left.findIndex((n, i) => n !== right[i])
  return i !== -1 && left[i] > right[i]
}

// /releases/latest 也可能指向独立组件，不能拿它的版本号和产品比较。
export function choose(releases, current) {
  const tags = releases.filter((r) => r.draft === false && r.prerelease === false && stable.test(r.tag_name))
  if (!tags.length) throw Error("No stable OpenCode release found")
  return tags.reduce((best, r) => newer(r.tag_name, best) ? r.tag_name : best, current)
}

async function github(path) {
  const result = await exec("gh", ["api", "repos/" + upstream + "/" + path], { maxBuffer: 32 * 1024 * 1024 })
  return JSON.parse(result.stdout)
}

export async function plan(pin, api = github) {
  verify(pin)
  const tag = choose(await api("releases?per_page=100"), pin.tag)
  const old = await api("commits/" + pin.tag)
  if (old.sha !== pin.commit) throw Error("Upstream tag moved: " + pin.tag)
  if (tag === pin.tag) return
  const { sha } = await api("commits/" + tag)
  const next = { tag, commit: sha, base: sha }
  verify(next)
  // OpenCode 在 dev 之外打标，回合时会压缩提交。检查打标前的共同源码，实际合并仍用正式版树。
  const base = pin.base === pin.commit ? old.parents[0]?.sha : pin.base
  if (!digest.test(base)) throw Error("Missing source ancestry")
  const comparison = await api("compare/" + base + "..." + sha + "?per_page=1")
  if (comparison.status !== "ahead") throw Error("Unexpected upstream history: " + comparison.status)
  return next
}

const exclude = [
  ".github", ".husky", ".opencode", "company", "docs/intro", "specs/valimart-harness", "AGENTS.md", "README*.md",
  "script/*valimart*", "packages/desktop/plugins/valimart", "packages/core/src/plugin/valimart",
  "packages/tui/src/feature-plugins/valimart", "packages/cli/src/services/managed-update.ts",
]

function commands(cwd, env = process.env) {
  return async (...args) => {
    const result = await exec("git", [...identity, ...args], { cwd, env, maxBuffer: 16 * 1024 * 1024 })
    return result.stdout.trimEnd()
  }
}

export async function prepare(cwd, pin, next) {
  verify(pin)
  verify(next)
  if (!newer(next.tag, pin.tag) || next.base !== next.commit) throw Error("Not a new release")
  const temp = await mkdtemp(join(tmpdir(), "valimart-merge-"))
  try {
    const git = commands(cwd, { ...process.env, GIT_INDEX_FILE: join(temp, "index") })
    const put = async (path, text) => {
      const input = join(temp, "blob")
      await writeFile(input, text)
      const oid = await git("hash-object", "-w", "--no-filters", input)
      await git("update-index", "--add", "--cacheinfo", "100644," + oid + "," + path)
    }
    const json = async (ref, file) => JSON.parse(await git("show", ref + ":" + file))
    const original = await json(pin.base, "package.json")
    const target = await json(next.commit, "package.json")
    const product = await json("HEAD", "package.json")
    if (target.name !== "opencode" || "v" + target.version !== next.tag) throw Error("Release package mismatch")
    // 在基线和目标中先统一产品字段，避免字段旁新增的依赖或逗号与本地版本号产生假冲突。
    for (const key of ["name", "description", "version"]) {
      original[key] = product[key]
      target[key] = product[key]
    }
    // 5.0 导入的是源码快照，main 与上游没有共同 Git 父提交。用显式基线和临时索引归并。
    await git("read-tree", pin.base)
    await put("package.json", JSON.stringify(original, null, 2) + "\n")
    const base = await git("commit-tree", await git("write-tree"), "-m", pin.tag)
    await git("restore", "--staged", "--source=" + next.commit, "--", ".", ...exclude.map((p) => ":(top,exclude)" + p))
    await put("package.json", JSON.stringify(target, null, 2) + "\n")
    const filtered = await git("commit-tree", await git("write-tree"), "-p", base, "-m", next.tag)
    const tree = await git("merge-tree", "--write-tree", "--merge-base=" + base, "HEAD", filtered).catch((error) => {
      if (error.code !== 1) throw error
      throw Error("OpenCode merge conflict\n" + error.stdout.slice(0, 4000))
    })
    if (await git("diff", "--name-only", "HEAD", tree, "--", ...exclude)) throw Error("Protected Valimart files changed")
    const pkg = await json(tree, "package.json")
    const cli = await json(tree, "packages/cli/package.json")
    const about = await git("show", tree + ":packages/desktop/features/settings/src/pages/about.rs")
    if (pkg.name !== "valimart-harness" || pkg.version !== product.version || pkg.description !== product.description ||
        !cli.bin.valimart || !about.includes("rune.settings.about.thanks") || !about.includes("https://github.com/" + upstream)) {
      throw Error("Valimart product check failed")
    }
    await git("read-tree", tree)
    await put(state, JSON.stringify(next, null, 2) + "\n")
    return await git("write-tree")
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

async function output(key, value) {
  console.log(key + "=" + value)
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, key + "=" + value + "\n")
}

async function main(mode) {
  const pin = JSON.parse(await readFile(state, "utf8"))
  if (mode === "check") {
    const next = await plan(pin)
    const tag = next?.tag ?? pin.tag
    const message = next ? "发现新版 " + pin.tag + " → " + tag : "已同步至 " + tag
    console.log(message)
    if (process.env.GITHUB_STEP_SUMMARY) {
      await appendFile(process.env.GITHUB_STEP_SUMMARY, "[OpenCode " + message + "](https://github.com/" + upstream + "/releases/tag/" + tag + ")\n")
    }
    if (next) {
      await output("tag", tag)
      await output("commit", next.commit)
    }
    return
  }
  if (!["stage", "publish"].includes(mode)) throw Error("Expected check, stage or publish")
  const git = commands(process.cwd())
  const next = { tag: process.env.UPSTREAM_TAG, commit: process.env.UPSTREAM_SHA, base: process.env.UPSTREAM_SHA }
  verify(pin)
  verify(next)
  const head = await git("rev-parse", "HEAD")
  if (process.env.GITHUB_SHA !== head || process.env.GITHUB_REPOSITORY !== "ethanfly/valimart-harness" ||
      process.env.GITHUB_REF !== "refs/heads/main" || await git("status", "--porcelain")) throw Error("Expected a clean main checkout")
  await git("fetch", "--no-tags", "--depth=1", "https://github.com/" + upstream + ".git", pin.base, "refs/tags/" + next.tag + ":refs/opencode-sync/incoming")
  if (await git("rev-parse", "refs/opencode-sync/incoming^{commit}") !== next.commit) throw Error("Upstream tag moved")
  const tree = await prepare(process.cwd(), pin, next)
  if (mode === "stage") {
    await git("read-tree", "-m", "-u", "HEAD", tree)
    if (await git("write-tree") !== tree) throw Error("Candidate checkout mismatch")
    return output("tree", tree)
  }
  // 写入作业仅使用原主线工具，不检出或执行待合入的代码，禁止强制推送。
  if (process.env.TESTED_TREE !== tree) throw Error("Candidate changed after verification")
  // 开发者的 origin 可能指向上游，写入前独立核对目标仓库。
  const remote = await git("remote", "get-url", "--push", "origin")
  const expected = "https://github.com/ethanfly/valimart-harness"
  if (remote !== expected && remote !== expected + ".git") throw Error("Unexpected destination")
  const commit = await git("commit-tree", tree, "-p", head, "-m", "feat(upstream): sync OpenCode " + next.tag, "-m", next.commit)
  await git("push", "origin", commit + ":refs/heads/main")
  await output("published", commit)
}

if (import.meta.main) await main(process.argv[2] ?? "check")
