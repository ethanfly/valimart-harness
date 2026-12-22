import { expect, test } from "bun:test"
import { generateKeyPairSync, sign } from "node:crypto"
import { parseTarget, targetFor, matchesBinaryVersion } from "../src/services/managed-update"
import { Effect } from "effect"
import { Updater } from "../src/services/updater"
import { gatewayTls } from "@opencode/util/valimart-gateway"

test("company TLS trust is limited to the exact HTTPS gateway, including port", () => {
  const origin = "https://gateway.example.com:8443"
  expect(gatewayTls(origin + "/client-releases/v5/tui.json", origin, "public-ca")).toEqual({ ca: "public-ca" })
  for (const url of [
    "https://gateway.example.com",
    "http://gateway.example.com:8443",
    origin + "0",
    origin + "@elsewhere.example",
    "https://elsewhere.example",
  ]) {
    expect(gatewayTls(url, origin, "public-ca")).toBeUndefined()
  }
  expect(gatewayTls(origin, origin, "")).toBeUndefined()
})

test("portable Valimart builds never manage an upstream installation", async () => {
  const updater = await Effect.runPromise(Updater.Service.pipe(Effect.provide(Updater.portable)))
  expect(await Effect.runPromise(updater.run())).toBeUndefined()
  expect(await Effect.runPromise(updater.method())).toBeUndefined()
  expect(updater.removal("npm")).toBeUndefined()
  const check = await Effect.runPromise(updater.check())
  expect(check?.type).toBe("unavailable")
  if (check?.type === "unavailable") expect(check.message).toContain("ethanfly/valimart-harness/releases")
  expect(await Effect.runPromise(Effect.flip(updater.upgrade("npm", "9.9.9")))).toBeInstanceOf(Error)
})

test("version checks accept the actual release banner and reject foreign programs", () => {
  expect(matchesBinaryVersion("valimart v5.0.5\r\n", "5.0.5")).toBe(true)
  expect(matchesBinaryVersion("valimart v5.0.5", "5.0.7")).toBe(false)
  expect(matchesBinaryVersion("5.0.5", "5.0.5")).toBe(false)
})

test("managed terminal accepts only the signed newer release for this exact platform", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519")
  const version = "5.0.7"
  const key = "win-x64"
  const sequence = 5 * 2 ** 32 + 7
  const sha256 = "a".repeat(64)
  const data = [
    "rune-update-v1",
    "target",
    "valimart-harness",
    "tui",
    "stable",
    sequence,
    version,
    key,
    14,
    "sha256:" + sha256,
    "",
  ].join("\0")
  const entry = {
    url: "Valimart-TUI-5.0.7-win-x64.zip",
    sha256,
    size: 14,
    signature: sign(null, Buffer.from(data), privateKey).toString("base64"),
  }
  const manifest = {
    schema: 1,
    app: "valimart-harness",
    artifact: "tui",
    channel: "stable",
    sequence,
    release: { version, targets: { [key]: entry } },
  }
  expect(parseTarget(manifest, key, "5.0.6", publicKey)?.version).toBe(version)
  expect(parseTarget(manifest, key, "5.0.7", publicKey)).toBeUndefined()
  expect(parseTarget(manifest, key, "5.0.8", publicKey)).toBeUndefined()
  expect(() => parseTarget(manifest, key, "5.0.6")).toThrow()
  expect(() => parseTarget(manifest, "linux-x64", "5.0.6", publicKey)).toThrow()
  entry.size++
  expect(() => parseTarget(manifest, key, "5.0.6", publicKey)).toThrow()
  entry.url = "https://example.invalid/foreign.zip"
  expect(() => parseTarget(manifest, key, "5.0.6", publicKey)).toThrow()
  expect(targetFor("opencode-cli.exe", "win32", "x64")).toBeUndefined()
  expect(targetFor("valimart.exe", "win32", "x64")).toBe("win-x64")
  expect(targetFor("valimart", "darwin", "arm64")).toBe("macos-arm64")
  expect(targetFor("valimart", "linux", "x64")).toBe("linux-x64")
})
