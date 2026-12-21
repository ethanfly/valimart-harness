import { readFile, writeFile } from "node:fs/promises"

// Keeping the run number independent of run_attempt makes retries deterministic.
export function releaseVersion(base, run) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(base) || !/^[1-9]\d*$/.test(run)) {
    throw new Error("Expected a stable version and a positive workflow run number")
  }
  const [major, minor, patch] = base.split(".").map(Number)
  const parts = [major, minor, patch + Number(run)]
  if (parts.some((part) => part > 65535)) throw new Error("Release version exceeds Windows version limits")
  return parts.join(".")
}

if (import.meta.main) {
  const pkg = JSON.parse(await readFile("package.json", "utf8"))
  const version = releaseVersion(pkg.version, process.env.GITHUB_RUN_NUMBER)
  if (process.argv[2] === "--stamp") {
    if (process.env.GITHUB_ACTIONS !== "true") throw new Error("Stamp only a disposable CI checkout")
    const plugin = "packages/desktop/plugins/valimart/plugin.toml"
    const manifest = await readFile(plugin, "utf8")
    if (!/^version = "[^"]+"/m.test(manifest)) throw new Error("Missing desktop plugin version")
    await writeFile(plugin, manifest.replace(/^version = "[^"]+"/m, 'version = "' + version + '"'))
    await writeFile("package.json", JSON.stringify({ ...pkg, version }, null, 2) + "\n")
  }
  console.log(version)
}
