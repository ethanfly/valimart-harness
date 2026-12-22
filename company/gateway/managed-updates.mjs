import { createHash, createPublicKey, randomUUID, sign, verify } from "node:crypto"
import { createReadStream, createWriteStream } from "node:fs"
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { pipeline } from "node:stream/promises"

export const updatePath = "/client-releases/v5/"
const publicKey = createPublicKey({
  format: "jwk",
  key: { kty: "OKP", crv: "Ed25519", x: "XAvMocNlTQJgpw3qv3WwIxwQMCPjL8jvkgjxRmsZaTg" },
})
const repo = "ethanfly/valimart-harness"
const app = "valimart-harness"
const channel = "stable"
const limit = 1024 ** 3
const root = (home) => join(home, "client-releases", "v5")
const file = (home, version, name) => join(root(home), version, name)
const read = async (path) => JSON.parse(await readFile(path, "utf8"))
function ensure(ok) {
  if (!ok) throw new Error("Invalid Valimart release")
}
function sequence(version) {
  ensure(typeof version === "string" && /^5\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/.test(version))
  const [major, minor, patch] = version.split(".").map(Number)
  ensure(minor < 65536 && patch < 65536)
  return major * 2 ** 32 + minor * 65536 + patch
}
function names(version) {
  sequence(version)
  const desktop = "Valimart-Harness-" + version + "-"
  const tui = "Valimart-TUI-" + version + "-"
  return {
    desktop: {
      "windows-x64": desktop + "win-x64.zip",
      "macos-arm64": desktop + "macos-arm64.zip",
      "linux-x64-zst": desktop + "linux-x64.tar.zst",
      "linux-x64-appimage": desktop + "linux-x64.AppImage",
      "windows-setup": desktop + "win-x64.exe",
    },
    tui: {
      "win-x64": tui + "win-x64.zip",
      "macos-arm64": tui + "macos-arm64.tar.gz",
      "linux-x64": tui + "linux-x64.tar.gz",
    },
  }
}
function tuple(artifact, version, key, entry) {
  return Buffer.from(
    [
      "rune-update-v1",
      "target",
      app,
      artifact,
      channel,
      sequence(version),
      version,
      key,
      entry.size,
      "sha256:" + entry.sha256,
      "",
    ].join("\0"),
  )
}
function feed(artifact, version, targets) {
  return {
    schema: 1,
    app,
    artifact,
    channel,
    sequence: sequence(version),
    release: { version, rollout_percent: 100, required: false, targets },
  }
}
export async function createIndex(version, privateKey, load) {
  const index = { version }
  for (const [artifact, files] of Object.entries(names(version))) {
    const targets = {}
    for (const [key, url] of Object.entries(files)) {
      const hash = createHash("sha256")
      let size = 0
      for await (const chunk of await load(url)) {
        size += chunk.length
        ensure(size <= limit)
        hash.update(chunk)
      }
      ensure(size > 0)
      const entry = { url, size, sha256: hash.digest("hex") }
      targets[key] = {
        ...entry,
        signature: sign(null, tuple(artifact, version, key, entry), privateKey).toString("base64"),
      }
    }
    index[artifact] = feed(artifact, version, targets)
  }
  return index
}
// 重建白名单清单，避免把未签名的跳转链接、补丁或版本策略从外部透传给员工。
export function validateIndex(index, key = publicKey) {
  const { version } = index
  const clean = { version }
  for (const [artifact, files] of Object.entries(names(version))) {
    const targets = {}
    for (const [target, url] of Object.entries(files)) {
      const entry = index[artifact].release.targets[target]
      ensure(
        entry.url === url &&
          Number.isSafeInteger(entry.size) &&
          entry.size > 0 &&
          entry.size <= limit &&
          /^[a-f0-9]{64}$/.test(entry.sha256),
      )
      ensure(verify(null, tuple(artifact, version, target, entry), key, Buffer.from(entry.signature, "base64")))
      const { size, sha256, signature } = entry
      targets[target] = { url, size, sha256, signature }
    }
    clean[artifact] = feed(artifact, version, targets)
  }
  ensure(JSON.stringify(clean) === JSON.stringify(index))
  return clean
}
const assets = (index) => [...Object.values(index.desktop.release.targets), ...Object.values(index.tui.release.targets)]
async function* checked(chunks, entry) {
  const hash = createHash("sha256")
  let size = 0
  for await (const chunk of chunks) {
    size += chunk.length
    ensure(size <= entry.size)
    hash.update(chunk)
    yield chunk
  }
  ensure(size === entry.size && hash.digest("hex") === entry.sha256)
}
async function current(home) {
  try {
    const state = await read(join(root(home), "current.json"))
    sequence(state.version)
    return state
  } catch (e) {
    if (e.code !== "ENOENT") throw e
  }
}
async function activate(home, version, required, pinned) {
  const tmp = join(root(home), randomUUID() + ".tmp")
  await writeFile(tmp, JSON.stringify({ version, required, pinned }), { flag: "wx", mode: 0o600 })
  await rename(tmp, join(root(home), "current.json"))
}
async function verifyCache(home, version, key) {
  sequence(version)
  const index = validateIndex(await read(file(home, version, "index.json")), key)
  ensure(version === index.version)
  for (const entry of assets(index)) {
    for await (const _ of checked(createReadStream(file(home, version, entry.url)), entry)) {
      /* digest only */
    }
  }
}
export async function selectVersion(home, version, required = false, key = publicKey) {
  await verifyCache(home, version, key)
  await activate(home, version, required, true)
}
export async function requireCurrent(home, version, key = publicKey) {
  const prior = await current(home)
  ensure(prior?.version === version && !prior.pinned)
  await verifyCache(home, version, key)
  ensure(JSON.stringify(await current(home)) === JSON.stringify(prior))
  // 必需标记只跟随当前版本，同版本同步保留标记，下一版仍可正常自动发布。
  await activate(home, version, true, false)
}
export async function mirror(home, raw, load, key = publicKey, resume = false) {
  const index = validateIndex(raw, key)
  const version = index.version
  const prior = await current(home)
  if (prior) {
    if (prior.pinned && !resume) return prior.version
    ensure(sequence(prior.version) <= sequence(version))
  }
  await mkdir(root(home), { recursive: true, mode: 0o700 })
  const tmp = await mkdtemp(join(root(home), ".sync-"))
  try {
    const path = file(home, version, "index.json")
    const cached = await read(path).catch((e) => {
      if (e.code !== "ENOENT") throw e
    })
    if (cached) {
      ensure(JSON.stringify(cached) === JSON.stringify(index))
    } else {
      for (const entry of assets(index)) {
        await pipeline(
          checked(await load(entry.url), entry),
          createWriteStream(join(tmp, entry.url), { flags: "wx", mode: 0o600 }),
        )
      }
      await writeFile(join(tmp, "index.json"), JSON.stringify(index), { flag: "wx", mode: 0o600 })
      await rename(tmp, join(root(home), version))
    }
    // 下载期间若管理员切换版本，保留新的选择。
    ensure(JSON.stringify(await current(home)) === JSON.stringify(prior))
    if (prior?.version !== version || resume) await activate(home, version, false, false)
    return version
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}
async function github(url, signal) {
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(900000)])
  for (let hop = 0; hop < 5; hop++) {
    const dest = new URL(url)
    ensure(
      dest.protocol === "https:" &&
        !dest.username &&
        !dest.password &&
        [
          "github.com",
          "api.github.com",
          "release-assets.githubusercontent.com",
          "objects.githubusercontent.com",
        ].includes(dest.host),
    )
    const res = await fetch(dest, {
      redirect: "manual",
      signal: timeout,
      headers: { "User-Agent": "Valimart-Gateway" },
    })
    if (res.status === 200) return res.body
    await res.body?.cancel()
    ensure([301, 302, 303, 307, 308].includes(res.status))
    url = new URL(res.headers.get("location"), dest)
  }
  throw new Error("Too many release redirects")
}
async function json(url, signal) {
  let text = ""
  for await (const chunk of await github(url, signal)) {
    text += Buffer.from(chunk).toString("utf8")
    ensure(text.length <= 1024 * 1024)
  }
  return JSON.parse(text)
}
export async function sync(home, signal = new AbortController().signal, resume = false) {
  const state = await current(home)
  if (state?.pinned && !resume) return state.version
  const release = await json("https://api.github.com/repos/" + repo + "/releases/latest", signal)
  const version = release.tag_name.slice(1)
  sequence(version)
  ensure(release.tag_name === "v" + version && !release.draft && !release.prerelease)
  const prefix = "https://github.com/" + repo + "/releases/download/v" + version + "/"
  const index = await json(prefix + "Valimart-Updates-" + version + ".json", signal)
  ensure(index.version === version)
  return mirror(home, index, (name) => github(prefix + name, signal), publicKey, resume)
}
export function scheduleSync(home, signal) {
  const tick = async () => {
    try {
      await sync(home, signal)
    } catch {
      if (!signal.aborted) console.warn("Valimart update sync failed. Keeping the prior release.")
    }
    if (!signal.aborted) setTimeout(tick, 3600000).unref()
  }
  void tick()
}
export async function serveUpdate(home, req, res, name, key = publicKey) {
  const stop = (status) => {
    res.writeHead(status, { "Cache-Control": "no-store" })
    res.end()
  }
  if (!["GET", "HEAD"].includes(req.method)) return stop(405)
  try {
    const state = await current(home)
    if (!state) return stop(404)
    if (name === "desktop.json" || name === "tui.json") {
      const index = validateIndex(await read(file(home, state.version, "index.json")), key)
      ensure(index.version === state.version)
      const manifest = index[name.split(".")[0]]
      manifest.release.required = state.required === true
      const body = JSON.stringify(manifest)
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "Content-Length": Buffer.byteLength(body),
      })
      return res.end(req.method === "HEAD" ? undefined : body)
    }
    const version = /^Valimart-(?:Harness|TUI)-(5\.\d{1,5}\.\d{1,5})-/.exec(name)?.[1]
    if (!version || !Object.values(names(version)).some((map) => Object.values(map).includes(name))) return stop(404)
    const path = file(home, version, name)
    const info = await stat(path)
    ensure(info.isFile())
    res.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Length": info.size,
      "X-Content-Type-Options": "nosniff",
    })
    if (req.method === "HEAD") return res.end()
    await pipeline(createReadStream(path), res)
  } catch (e) {
    if (!res.headersSent) stop(e.code === "ENOENT" ? 404 : 503)
    else res.destroy()
  }
}
