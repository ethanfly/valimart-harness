import { cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

// A fresh staging directory keeps previous releases reviewable until validation passes.
const root = fileURLToPath(new URL("../../", import.meta.url));
const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const args = process.argv.slice(2);
const option = (name, fallback) =>
  args.find((value) => value.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const output = resolve(option("--output", join(root, "dist-release/gateway")));
const pythonSource = resolve(option("--python", join(root, "dist-release/gateway/python")));
if (
  output === pythonSource ||
  pythonSource.startsWith(output + "/") ||
  pythonSource.startsWith(output + "\\")
) {
  throw new Error(
    "Use a separate staging output when the Python source is inside the current gateway package.",
  );
}
if (!existsSync(join(pythonSource, "python.exe")))
  throw new Error("A Windows embedded Python directory is required via --python=...");
const omit = (path) =>
  !/(?:^|[/\\])(?:test|tests|__pycache__|\.git)(?:[/\\]|$)/.test(path) &&
  !/\.py[co]$|\.test\.mjs$/.test(path);
await mkdir(join(output, "company/upstream"), { recursive: true });
await cp(pythonSource, join(output, "python"), { recursive: true, filter: omit });
// The embeddable interpreter must never retain a developer's absolute ._pth entry.
const pth = (await readdir(join(output, "python"))).find((name) => /^python\d+\._pth$/.test(name));
if (!pth) throw new Error("Python ._pth file missing");
const zip = pth.replace("._pth", ".zip");
await writeFile(join(output, "python", pth), `${zip}\n.\n`);
await cp(join(root, "company/gateway"), join(output, "company/gateway"), {
  recursive: true,
  filter: (path) => omit(path) && !path.endsWith("package-windows.mjs"),
});
await cp(join(root, "company/models"), join(output, "company/models"), {
  recursive: true,
  filter: omit,
});
await mkdir(join(output, "company/upstream/krouter"), { recursive: true });
// 5.0 只随项目分发 KRouter 运行目录和许可证，旧版的上游说明文件没有随源码迁入。
for (const path of ["sdk", "skill", "template", "LICENSE"]) {
  await cp(
    join(root, "company/upstream/krouter", path),
    join(output, "company/upstream/krouter", path),
    { recursive: true, filter: omit },
  );
}
async function copyRuntimeDependency(name, require, nodeModules) {
  let source = dirname(require.resolve(name));
  for (;;) {
    const manifest = join(source, "package.json");
    if (existsSync(manifest)) {
      const pkg = JSON.parse(await readFile(manifest, "utf8"));
      if (pkg.name === name) {
        const destination = join(nodeModules, name);
        await cp(source, destination, {
          recursive: true,
          filter: (path) => omit(path) && !/(?:^|[/\\])node_modules(?:[/\\]|$)/.test(path.slice(source.length)),
        });
        const requireDependency = createRequire(manifest);
        for (const dependency of Object.keys(pkg.dependencies ?? {})) {
          await copyRuntimeDependency(dependency, requireDependency, join(destination, "node_modules"));
        }
        return;
      }
    }
    const parent = dirname(source);
    if (parent === source) throw new Error(`Missing package manifest for ${name}`);
    source = parent;
  }
}
const require = createRequire(import.meta.url);
for (const dependency of ["ws", "mysql2", "yaml"]) {
  await copyRuntimeDependency(dependency, require, join(output, "node_modules"));
}
await cp(join(root, "LICENSE"), join(output, "LICENSE"));
await cp(join(root, "company/gateway/README.md"), join(output, "README.md"));
await writeFile(
  join(output, "README.md"),
  "# Windows 网关交付包\n\n要求 Node.js 24+。解压后运行 `start-local.cmd`，打开本机 8790 端口管理页完成首次配置。首次无需初始码。包内 Python 与 KRouter 无需另外安装，不捆绑 CPA。\n\n" +
    (await readFile(join(output, "README.md"), "utf8")),
);
await writeFile(
  join(output, "package.json"),
  JSON.stringify(
    {
      name: "huilima-gateway",
      version,
      private: true,
      type: "module",
      engines: { node: ">=24" },
      description: "Valimart Harness gateway with embedded Python and KRouter v3",
    },
    null,
    2,
  ) + "\n",
);
await writeFile(
  join(output, "start-local.cmd"),
  '@echo off\r\nnode "%~dp0company\\gateway\\server.mjs" local %*\r\n',
);
await writeFile(
  join(output, "start-gateway.cmd"),
  '@echo off\r\nnode "%~dp0company\\gateway\\server.mjs" %*\r\n',
);
const interpreterPath = join(output, "python", "python.exe");
const check = spawn(
  interpreterPath,
  [
    "-I",
    "-X",
    "utf8",
    "-c",
    "import sys; assert all(':\\\\' not in p or p.startswith(sys.prefix) for p in sys.path); print(sys.version.split()[0])",
  ],
  { windowsHide: true, stdio: "inherit" },
);
await new Promise((ok, fail) => {
  check.once("error", fail);
  check.once("close", (code) =>
    code === 0 ? ok() : fail(new Error("Embedded Python isolation failed")),
  );
});
console.log(`Gateway staged at ${output}`);
