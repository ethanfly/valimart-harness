import { createHash, createPublicKey, type KeyObject, verify } from "node:crypto"
import { execFile } from "node:child_process"
import { createWriteStream } from "node:fs"
import { lstat, mkdir, mkdtemp, rename, rm, rmdir } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { pipeline } from "node:stream/promises"
import { promisify } from "node:util"
import { Effect } from "effect"
import { gatewayTls } from "@opencode/util/valimart-gateway"
import { OPENCODE_LOCAL, OPENCODE_VERSION } from "../version"
import type { Interface, RunResult } from "./updater"

const execute = promisify(execFile)
const publicKey = createPublicKey({
  format: "jwk",
  key: { kty: "OKP", crv: "Ed25519", x: "XAvMocNlTQJgpw3qv3WwIxwQMCPjL8jvkgjxRmsZaTg" },
})
export function targetFor(name: string, os: string, arch: string) {
  if (name === "valimart.exe" && os === "win32" && arch === "x64") return "win-x64"
  if (name === "valimart" && os === "linux" && arch === "x64") return "linux-x64"
  if (name === "valimart" && os === "darwin" && arch === "arm64") return "macos-arm64"
}
function guard(ok: unknown): asserts ok {
  if (!ok) throw new Error("Valimart 更新包校验失败，已保留当前版本。")
}
function record(value: unknown): asserts value is Record<string, unknown> {
  guard(value && typeof value === "object" && !Array.isArray(value))
}
function releaseNumber(version: string) {
  guard(/^5\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/.test(version))
  const [major, minor, patch] = version.split(".").map(Number)
  guard(minor < 65536 && patch < 65536)
  return major * 2 ** 32 + minor * 65536 + patch
}
export function parseTarget(data: unknown, target: string, current: string, key: KeyObject = publicKey) {
  record(data)
  const { schema, app, artifact, channel, release, sequence } = data
  guard(schema === 1 && app === "valimart-harness" && artifact === "tui" && channel === "stable")
  record(release)
  const { version, targets } = release
  guard(typeof version === "string" && sequence === releaseNumber(version))
  record(targets)
  const entry = targets[target]
  record(entry)
  const { url, size, sha256, signature } = entry
  const suffix = target === "win-x64" ? ".zip" : ".tar.gz"
  guard(url === "Valimart-TUI-" + version + "-" + target + suffix)
  guard(typeof size === "number" && Number.isSafeInteger(size) && size > 0 && size <= 1024 ** 3)
  guard(
    typeof sha256 === "string" &&
      /^[0-9a-f]{64}$/.test(sha256) &&
      typeof signature === "string" &&
      signature.length === 88,
  )
  const payload = [
    "rune-update-v1",
    "target",
    app,
    artifact,
    channel,
    sequence,
    version,
    target,
    size,
    "sha256:" + sha256,
    "",
  ].join("\0")
  guard(verify(null, Buffer.from(payload), key, Buffer.from(signature, "base64")))
  if (sequence <= releaseNumber(current)) return
  return { version, url, size, sha256 }
}
async function request(url: URL, timeout: number) {
  const response = await fetch(url, {
    tls: gatewayTls(url.href),
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(timeout),
  })
  if (response.status !== 200 || !response.body) throw new Error("网关暂未提供可用的更新包。")
  return response.body
}
async function inspect(origin: string | undefined, target: string) {
  if (!origin) throw new Error("请先通过 /valimart 登录公司网关。")
  const base = new URL(origin)
  guard(base.protocol === "https:" && base.origin === origin.replace(/\/$/, ""))
  const url = new URL("/client-releases/v5/tui.json", base)
  const body = await request(url, 15000)
  const chunks: Buffer[] = []
  let size = 0
  for await (const bytes of body) {
    size += bytes.length
    guard(size <= 65536)
    chunks.push(Buffer.from(bytes))
  }
  const release = parseTarget(JSON.parse(Buffer.concat(chunks).toString("utf8")), target, OPENCODE_VERSION)
  if (release) return { ...release, url: new URL(release.url, url) }
}
// 正式包的 --version 包含命令名和 v 前缀，直接与裸版本号比较会拒绝所有正版更新。
export function matchesBinaryVersion(output: string, version: string) {
  return output.trim() === "valimart v" + version
}
async function install(item: NonNullable<Awaited<ReturnType<typeof inspect>>>) {
  const exe = process.execPath
  const dir = dirname(exe)
  const tmp = await mkdtemp(join(dir, ".valimart-update-"))
  const archive = join(tmp, "release.bin")
  const filename = basename(exe)
  const next = join(tmp, filename)
  const windows = process.platform === "win32"
  const tar = windows ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "/usr/bin/tar"
  try {
    const stream = await request(item.url, 600000)
    const hash = createHash("sha256")
    let size = 0
    async function* checked() {
      for await (const chunk of stream) {
        size += chunk.length
        guard(size <= item.size)
        hash.update(chunk)
        yield chunk
      }
    }
    await pipeline(checked(), createWriteStream(archive, { flags: "wx", mode: 0o600 }))
    guard(size === item.size && hash.digest("hex") === item.sha256)
    const options = { cwd: tmp, windowsHide: true, timeout: 90000, maxBuffer: 65536 }
    await execute(tar, ["-xf", archive, filename], options)
    guard((await lstat(next)).isFile())
    guard(matchesBinaryVersion((await execute(next, ["--version"], options)).stdout, item.version))
    // 两个会话可能同时确认更新。持锁后重读磁盘版本，禁止旧进程把已更新的文件降级。
    const lock = exe + ".update-lock"
    await mkdir(lock)
    try {
      guard(
        (await lstat(exe)).isFile() &&
          matchesBinaryVersion((await execute(exe, ["--version"], options)).stdout, OPENCODE_VERSION),
      )
      const backup = await mkdtemp(join(dir, ".valimart-" + OPENCODE_VERSION + "-"))
      const previous = join(backup, filename)
      await rename(exe, previous)
      try {
        await rename(next, exe)
      } catch (error) {
        await rename(previous, exe)
        throw error
      }
    } finally {
      await rmdir(lock)
    }
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}
export function managedUpdater(fallback: Interface, getOrigin: () => Promise<string | undefined>): Interface {
  const target = targetFor(basename(process.execPath), process.platform, process.arch)
  if (OPENCODE_LOCAL || !target || /^(1|true)$/i.test(process.env.OPENCODE_DISABLE_AUTOUPDATE ?? "")) return fallback
  let installed: string | undefined
  const failed = (e: unknown) => (e instanceof Error ? e : new Error(String(e)))
  const check = () =>
    Effect.tryPromise({
      try: async (): Promise<RunResult | undefined> => {
        if (installed) return { type: "installed", version: installed }
        const item = await inspect(await getOrigin(), target)
        if (item) return { type: "available", version: item.version }
      },
      catch: failed,
    })
  return {
    ...fallback,
    check,
    run: () => check().pipe(Effect.orElseSucceed(() => undefined)),
    apply: (version) =>
      Effect.tryPromise({
        try: async () => {
          const item = await inspect(await getOrigin(), target)
          guard(item && item.version === version && !installed)
          await install(item)
          installed = version
        },
        catch: failed,
      }),
  }
}
