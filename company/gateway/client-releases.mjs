import { createHash, createPublicKey, sign, verify } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import {
  copyFile,
  link,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { validateIndex } from "./managed-updates.mjs";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";

export const clientReleasePath = "/client-releases/windows/x64/";
const latest = "latest.json";
const versionPattern = /^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/;
const installerPattern = /^Valimart-Harness-\d{1,5}\.\d{1,5}\.\d{1,5}-win-x64\.exe$/;
const shaPattern = /^[A-Za-z0-9+/]{85}[AQgw]==$/;
const releaseDirectory = (home) => join(home, "client-releases", "windows", "x64");
const installerName = (version) => `Valimart-Harness-${version}-win-x64.exe`;

function parseManifest(raw) {
  const document = JSON.parse(raw);
  if (
    typeof document?.version !== "string" ||
    !versionPattern.test(document.version) ||
    document.version.split(".").some((part) => Number(part) > 65535)
  ) {
    throw new Error("Expected a stable Windows release version");
  }
  const [file] = Array.isArray(document.files) ? document.files : [];
  if (
    document.files?.length !== 1 ||
    file?.url !== installerName(document.version) ||
    typeof file.sha512 !== "string" ||
    !shaPattern.test(file.sha512) ||
    !Number.isSafeInteger(file.size) ||
    file.size <= 0 ||
    file.size > 2 ** 31
  ) {
    throw new Error("Expected one Windows x64 installer with its SHA-512 and byte length");
  }
  return { version: document.version, file };
}

function verifyEnvelope(raw, releaseKey) {
  const key = createPublicKey({
    key: Buffer.from(releaseKey.trim(), "base64"),
    type: "spki",
    format: "der",
  });
  const envelope = raw.length <= 128 * 1024 ? JSON.parse(raw) : null;
  if (
    key.asymmetricKeyType !== "ed25519" ||
    typeof envelope?.manifest !== "string" ||
    typeof envelope.signature !== "string" ||
    !shaPattern.test(envelope.signature) ||
    !verify(null, Buffer.from(envelope.manifest), key, Buffer.from(envelope.signature, "base64"))
  ) {
    throw new Error("Invalid release manifest signature");
  }
  return parseManifest(envelope.manifest);
}

async function verifyInstaller(path, file) {
  const hash = createHash("sha512");
  let size = 0;
  for await (const bytes of createReadStream(path)) {
    size += bytes.length;
    if (size > file.size) throw new Error("Installer size mismatch");
    hash.update(bytes);
  }
  if (size !== file.size) throw new Error("Installer size mismatch");
  if (hash.digest("base64") !== file.sha512) throw new Error("Installer SHA-512 mismatch");
}

export async function prepareClientRelease(build, output, privateKey) {
  const { parse } = await import("yaml");
  const metadata = parse(await readFile(join(build, "latest.yml"), "utf8"));
  const [source] = Array.isArray(metadata?.files) ? metadata.files : [];
  if (
    metadata?.files?.length !== 1 ||
    typeof source?.url !== "string" ||
    !/^[\w. -]+\.exe$/i.test(source.url)
  ) {
    throw new Error("Expected an electron-builder Windows x64 installer");
  }
  return stageRelease(build, output, privateKey, metadata, source);
}

// 旧 Electron 只识别原发布公钥和 SHA-512。仅在本地验证新版签名、大小和哈希后，才允许用旧钥生成过渡清单。
export async function prepareBridge(indexPath, output, privateKey, releaseKey) {
  const index = validateIndex(JSON.parse(await readFile(indexPath, "utf8")), releaseKey);
  const entry = index.desktop.release.targets["windows-setup"];
  const build = dirname(indexPath);
  const digest = createHash("sha256");
  const legacy = createHash("sha512");
  let size = 0;
  for await (const chunk of createReadStream(join(build, entry.url))) {
    size += chunk.length;
    if (size > entry.size) throw new Error("Windows installer oversized");
    digest.update(chunk);
    legacy.update(chunk);
  }
  if (size !== entry.size || digest.digest("hex") !== entry.sha256)
    throw new Error("Windows installer verification failed");
  return stageRelease(build, output, privateKey, index, { url: entry.url, size, sha512: legacy.digest("base64") });
}

async function stageRelease(build, output, privateKey, metadata, source) {
  const manifest = JSON.stringify({
    version: metadata.version,
    files: [{ url: installerName(metadata.version), sha512: source.sha512, size: source.size }],
    releaseDate: metadata.releaseDate ?? new Date().toISOString(),
  });
  const { version, file } = parseManifest(manifest);
  const sourcePath = join(build, source.url);
  await verifyInstaller(sourcePath, file);
  const signature = sign(null, Buffer.from(manifest), privateKey).toString("base64");
  await mkdir(output, { mode: 0o750 });
  await copyFile(sourcePath, join(output, file.url), constants.COPYFILE_EXCL);
  await writeFile(join(output, latest), JSON.stringify({ manifest, signature }), { flag: "wx" });
  return version;
}

function isNewer(version, current) {
  const parts = version.split(".").map(Number);
  const previous = current.split(".").map(Number);
  const changed = parts.findIndex((value, index) => value !== previous[index]);
  return changed !== -1 && parts[changed] > previous[changed];
}

export async function publishClientRelease(home, staged, releaseKey) {
  const target = releaseDirectory(home);
  const raw = await readFile(join(staged, latest), "utf8");
  const { version, file } = verifyEnvelope(raw, releaseKey);
  await mkdir(target, { recursive: true, mode: 0o750 });
  const publishLock = join(target, ".publish.lock");
  await mkdir(publishLock, { mode: 0o700 });
  let work;
  try {
    const currentPath = join(target, latest);
    const current = await readFile(currentPath, "utf8").catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    const destination = join(target, file.url);
    if (current === raw) {
      await verifyInstaller(destination, file);
      return version;
    }
    if (current && !isNewer(version, verifyEnvelope(current, releaseKey).version)) {
      throw new Error("Release version must be newer than the published version");
    }
    work = await mkdtemp(join(target, ".staged-"));
    const installer = join(work, file.url);
    await copyFile(join(staged, file.url), installer, constants.COPYFILE_EXCL);
    await verifyInstaller(installer, file);
    await link(installer, destination).catch(async (error) => {
      if (error.code !== "EEXIST") throw error;
      await verifyInstaller(destination, file);
    });
    const manifest = join(work, latest);
    await writeFile(manifest, raw, { flag: "wx" });
    await rename(manifest, currentPath);
    return version;
  } finally {
    try {
      if (work) await rm(work, { recursive: true, force: true });
    } finally {
      await rm(publishLock, { recursive: true, force: true });
    }
  }
}

export async function serveClientRelease(home, req, res, name) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD" }).end();
    return;
  }
  const isManifest = name === latest;
  if (!isManifest && !installerPattern.test(name)) {
    res.writeHead(404).end();
    return;
  }
  let file;
  try {
    file = await open(
      join(releaseDirectory(home), name),
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
    );
    const { size } = await file.stat();
    if (size <= 0 || (isManifest && size > 128 * 1024)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": isManifest ? "application/json; charset=utf-8" : "application/octet-stream",
      "Content-Length": size,
      "Cache-Control": isManifest ? "no-store" : "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      ...(isManifest ? {} : { "Content-Disposition": `attachment; filename="${name}"` }),
    });
    if (req.method === "HEAD") res.end();
    else await pipeline(file.createReadStream({ autoClose: false }), res);
  } catch (error) {
    if (res.destroyed) return;
    if (res.headersSent) res.destroy();
    else res.writeHead(error.code === "ENOENT" ? 404 : 500, { "Cache-Control": "no-store" }).end();
  } finally {
    await file?.close();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [command, source, destination, keyFile] = process.argv.slice(2);
  if (!["prepare", "bridge", "publish"].includes(command) || !source || !destination || !keyFile) {
    throw new Error(
      "Usage: client-releases.mjs prepare <builder-output> <staging> <private-key-file> or bridge <signed-5.x-index> <staging> <4.x-private-key-file> or publish <staging> <gateway-home> <public-key-file>",
    );
  }
  const key = await readFile(keyFile, "utf8");
  const version =
    command === "prepare"
      ? await prepareClientRelease(source, destination, key)
      : command === "bridge"
        ? await prepareBridge(source, destination, key)
        : await publishClientRelease(destination, source, key);
  console.log(`${command}: Windows x64 ${version}`);
}
