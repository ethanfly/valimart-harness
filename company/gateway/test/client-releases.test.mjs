import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { prepareClientRelease, publishClientRelease } from "../client-releases.mjs";
import { gatewayFixture } from "./fixture.mjs";

test("gateway serves the signed current manifest and immutable installer, preserving latest on errors", async (t) => {
  const fixture = await gatewayFixture();
  t.after(() => fixture.close());
  const work = await mkdtemp(join(tmpdir(), "client-release-test-"));
  t.after(() => rm(work, { recursive: true, force: true }));
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const releaseKey = publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const installer = "fixture-installer.exe";
  const bytes = Buffer.from("fictional Windows installer");
  const sha512 = createHash("sha512").update(bytes).digest("base64");
  await writeFile(join(work, installer), bytes);

  async function stage(version) {
    await writeFile(
      join(work, "latest.yml"),
      JSON.stringify({ version, files: [{ url: installer, size: bytes.length, sha512 }] }),
    );
    const output = join(work, version);
    await prepareClientRelease(work, output, privateKey);
    return output;
  }
  const base = fixture.origin + "/client-releases/windows/x64/";
  assert.equal((await fetch(base + "latest.json")).status, 404);
  const original = await stage("4.1.0");
  assert.equal(await publishClientRelease(fixture.root, original, releaseKey), "4.1.0");
  const manifest = await fetch(base + "latest.json");
  assert.equal(manifest.headers.get("cache-control"), "no-store");
  const envelope = await manifest.text();
  const file = JSON.parse(JSON.parse(envelope).manifest).files[0].url;
  assert.deepEqual(Buffer.from(await (await fetch(base + file)).arrayBuffer()), bytes);
  assert.equal(
    (await fetch(base + file, { method: "HEAD" })).headers.get("content-length"),
    String(bytes.length),
  );
  assert.equal((await fetch(base + "employees.sqlite")).status, 404);
  const old = await stage("4.0.9");
  await assert.rejects(publishClientRelease(fixture.root, old, releaseKey), /newer/);
  const next = await stage("4.1.1");
  const nextManifest = JSON.parse(await readFile(join(next, "latest.json"), "utf8"));
  const nextInstaller = JSON.parse(nextManifest.manifest).files[0].url;
  await writeFile(join(next, nextInstaller), Buffer.alloc(bytes.length));
  await assert.rejects(publishClientRelease(fixture.root, next, releaseKey), /SHA-512/);
  await writeFile(join(next, "latest.json"), JSON.stringify({ ...nextManifest, manifest: "{}" }));
  await assert.rejects(publishClientRelease(fixture.root, next, releaseKey), /signature/);
  assert.equal(await (await fetch(base + "latest.json")).text(), envelope);
});
