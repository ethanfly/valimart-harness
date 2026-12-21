import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";

function cpaConfig(home, { port, accessKey, managementKey }) {
  return {
    "config-version": 8,
    server: { host: "127.0.0.1", port, "shutdown-timeout": 15 },
    management: {
      "allow-remote": false,
      "secret-key": managementKey,
      "disable-control-panel": true,
    },
    access: { "api-keys": [accessKey] },
    oauth: { "auth-dir": join(home, "auth") },
  };
}
export async function initializeCPA(path, port = 8317) {
  if (!path || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("Specify a new private directory and a valid TCP port");
  const home = resolve(path);
  await mkdir(home, { mode: 0o700 }); // Never overwrite keys or an existing deployment.
  await mkdir(join(home, "auth"), { mode: 0o700 });
  const accessKey = randomBytes(32).toString("base64url"),
    managementKey = randomBytes(32).toString("base64url");
  for (const [file, data] of [
    ["service.key", accessKey],
    ["management.key", managementKey],
    ["config.yaml", JSON.stringify(cpaConfig(home, { port, accessKey, managementKey }), null, 2)],
  ])
    await writeFile(join(home, file), data + "\n", { mode: 0o600, flag: "wx" });
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await initializeCPA(process.argv[2], Number(process.argv[3] ?? 8317));
  console.info("Created private CPA configuration; secret values were not printed.");
}
