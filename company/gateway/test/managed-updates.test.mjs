import { prepareBridge, publishClientRelease } from "../client-releases.mjs"
import { test } from "node:test"
import assert from "node:assert/strict"
import { generateKeyPairSync } from "node:crypto"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createServer } from "node:http"
import {
  createIndex,
  validateIndex,
  mirror,
  serveUpdate,
  updatePath,
  selectVersion,
  requireCurrent,
} from "../managed-updates.mjs"

const { publicKey, privateKey } = generateKeyPairSync("ed25519")
const bytes = (name) => Buffer.from("bin " + name)
const build = (version) => createIndex(version, privateKey, (name) => [bytes(name)])

test("signed release binds identity, version, platform, size and digest", async () => {
  const good = await build("5.1.23")
  assert.equal(validateIndex(good, publicKey).version, "5.1.23")
  assert.throws(() => validateIndex(good))
  for (const change of [
    (m) => (m.version = "5.1.24"),
    (m) => m.desktop.release.targets["windows-x64"].size++,
    (m) => (m.tui.release.targets["linux-x64"].url = "../bad"),
    (m) => delete m.tui.release.targets["win-x64"],
    (m) => (m.desktop.release.targets["windows-x64"].signature = m.tui.release.targets["win-x64"].signature),
  ]) {
    const value = structuredClone(good)
    change(value)
    assert.throws(() => validateIndex(value, publicKey))
  }
  await assert.rejects(build("5.0.2-dev"))
})

test("atomic mirror retains working release after corruption, blocks downgrade and serves only exact assets", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "vm-feed-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const server = createServer((req, res) => serveUpdate(dir, req, res, req.url.slice(updatePath.length), publicKey))
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  t.after(() => server.close())
  const get = (path, method = "GET") =>
    fetch("http://127.0.0.1:" + server.address().port + updatePath + path, { method })
  const load = (name) => [bytes(name)]
  const a = await build("5.0.7"),
    b = await build("5.0.8")
  assert.equal((await get("desktop.json")).status, 404)
  await mirror(dir, a, load, publicKey)
  await assert.rejects(mirror(dir, b, (name) => [Buffer.alloc(bytes(name).length)], publicKey))
  const m = await (await get("desktop.json")).json()
  assert.equal(m.release.version, "5.0.7")
  const name = m.release.targets["windows-x64"].url
  assert.deepEqual(Buffer.from(await (await get(name)).arrayBuffer()), bytes(name))
  assert.equal((await get(name, "HEAD")).headers.get("content-length"), String(bytes(name).length))
  assert.equal((await get("current.json")).status, 404)
  assert.equal((await get(name, "POST")).status, 405)
  await assert.rejects(requireCurrent(dir, "5.0.8", publicKey))
  await requireCurrent(dir, "5.0.7", publicKey)
  await mirror(dir, a, load, publicKey)
  assert.equal((await (await get("desktop.json")).json()).release.required, true)
  await mirror(dir, b, load, publicKey)
  assert.equal((await (await get("desktop.json")).json()).release.required, false)
  await assert.rejects(mirror(dir, a, load, publicKey))
  await selectVersion(dir, "5.0.7", true, publicKey)
  await assert.rejects(requireCurrent(dir, "5.0.7", publicKey))
  assert.equal((await (await get("tui.json")).json()).release.required, true)
  assert.equal((await (await get("tui.json")).json()).release.version, "5.0.7")
})

test("only a verified Windows setup can be re-signed for the independent 4.x channel", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "vm-bridge-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const legacy = generateKeyPairSync("ed25519")
  const index = await build("5.0.7")
  const url = index.desktop.release.targets["windows-setup"].url
  const output = join(dir, "staged")
  const path = join(dir, "index.json")
  await writeFile(path, JSON.stringify(index))
  await writeFile(join(dir, url), Buffer.from("other"))
  await assert.rejects(prepareBridge(path, output, legacy.privateKey, publicKey))
  await writeFile(join(dir, url), bytes(url))
  await assert.rejects(prepareBridge(path, output, legacy.privateKey))
  assert.equal(await prepareBridge(path, output, legacy.privateKey, publicKey), "5.0.7")
  const spki = (key) => key.export({ type: "spki", format: "der" }).toString("base64")
  await assert.rejects(publishClientRelease(dir, output, spki(publicKey)))
  assert.equal(await publishClientRelease(dir, output, spki(legacy.publicKey)), "5.0.7")
})
