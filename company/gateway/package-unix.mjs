import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

// Linux/macOS 使用系统 Python，保留与 Windows 发行包相同的目录结构和 KRouter 入口。
const root = fileURLToPath(new URL("../../", import.meta.url));
const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const args = process.argv.slice(2);
const option = (name, fallback) => args.find((value) => value.startsWith(name + "="))?.slice(name.length + 1) ?? fallback;
const output = resolve(option("--output", join(root, "dist-release/gateway-unix")));
const omit = (path) =>
  !/(?:^|[/\\\\])(?:test|tests|__pycache__|\\.git)(?:[/\\\\]|$)/.test(path) && !/\\.py[co]$|\\.test\\.mjs$/.test(path);

await mkdir(join(output, "company/upstream"), { recursive: true });
await cp(join(root, "company/gateway"), join(output, "company/gateway"), {
  recursive: true,
  filter: (path) => omit(path) && !path.endsWith("package-windows.mjs") && !path.endsWith("package-unix.mjs"),
});
await cp(join(root, "company/models"), join(output, "company/models"), { recursive: true, filter: omit });
await mkdir(join(output, "company/upstream/krouter"), { recursive: true });
for (const path of ["sdk", "skill", "template", "LICENSE"]) {
  await cp(join(root, "company/upstream/krouter", path), join(output, "company/upstream/krouter", path), { recursive: true, filter: omit });
}

async function copyRuntimeDependency(name, require, nodeModules) {
  let source = dirname(require.resolve(name));
  for (;;) {
    const manifest = join(source, "package.json");
    if (existsSync(manifest)) {
      const pkg = JSON.parse(await readFile(manifest, "utf8"));
      if (pkg.name === name) {
        const destination = join(nodeModules, name);
        await cp(source, destination, { recursive: true, filter: (path) => omit(path) && !/(?:^|[/\\\\])node_modules(?:[/\\\\]|$)/.test(path.slice(source.length)) });
        const requireDependency = createRequire(manifest);
        for (const dependency of Object.keys(pkg.dependencies ?? {})) await copyRuntimeDependency(dependency, requireDependency, join(destination, "node_modules"));
        return;
      }
    }
    const parent = dirname(source);
    if (parent === source) throw new Error("Missing package manifest for " + name);
    source = parent;
  }
}

const require = createRequire(import.meta.url);
for (const dependency of ["ws", "mysql2", "yaml"]) await copyRuntimeDependency(dependency, require, join(output, "node_modules"));
await cp(join(root, "LICENSE"), join(output, "LICENSE"));
const gatewayReadme = await readFile(join(root, "company/gateway/README.md"), "utf8");
await writeFile(join(output, "README.md"), "# Valimart Harness Unix 网关\n\n要求 Node.js 24+ 和 Python 3.9+。解压后运行 \"./start-gateway.sh local\"，再打开本机 8790 端口管理页完成首次配置。\n\n" + gatewayReadme);
await writeFile(join(output, "package.json"), JSON.stringify({ name: "valimart-harness-gateway", version, private: true, type: "module", engines: { node: ">=24" }, description: "Valimart Harness gateway for Linux and macOS" }, null, 2) + "\n");
await writeFile(join(output, "start-gateway.sh"), "#!/usr/bin/env bash\nset -euo pipefail\nexec node \"$(dirname \"$0\")/company/gateway/server.mjs\" \"$@\"\n");
await writeFile(join(output, "start-local.sh"), "#!/usr/bin/env bash\nset -euo pipefail\nexec node \"$(dirname \"$0\")/company/gateway/server.mjs\" local \"$@\"\n");
const { chmod } = await import("node:fs/promises");
for (const name of ["start-gateway.sh", "start-local.sh"]) await chmod(join(output, name), 0o755);
const python = process.env.PYTHON ?? "python3";
const check = spawn(python, ["-m", "py_compile", join(output, "company/upstream/krouter/skill/krouter/scripts/mcp_server.py")], { stdio: "inherit" });
await new Promise((resolve, reject) => {
  check.once("error", reject);
  check.once("close", (code) => (code === 0 ? resolve() : reject(new Error("Python KRouter smoke check failed"))));
});
await rm(join(output, "company/upstream/krouter/skill/krouter/scripts/__pycache__"), { recursive: true, force: true });
console.log("Gateway staged at " + output + " (" + version + ")");



