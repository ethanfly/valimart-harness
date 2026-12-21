import { cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../../", import.meta.url));
const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const args = process.argv.slice(2);
export const option = (name, fallback) =>
  args.find((value) => value.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;

export const omit = (path) =>
  !/(?:^|[/\\])(?:test|tests|__pycache__|\.git)(?:[/\\]|$)/.test(path) &&
  !/\.py[co]$|\.test\.mjs$/.test(path);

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

export async function stageGateway(output, intro) {
  // 不复用旧目录，避免把残留配置、旧版运行时和测试文件打进新包。
  await mkdir(output, { recursive: true });
  if ((await readdir(output)).length) throw new Error("Gateway staging directory must be empty");
  await cp(join(root, "company/gateway"), join(output, "company/gateway"), {
    recursive: true,
    filter: (path) => omit(path) && !/package-(?:windows|unix|common)\.mjs$/.test(path),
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
  const require = createRequire(import.meta.url);
  for (const dependency of ["ws", "mysql2", "yaml"]) {
    await copyRuntimeDependency(dependency, require, join(output, "node_modules"));
  }
  await cp(join(root, "LICENSE"), join(output, "LICENSE"));
  const guide = await readFile(join(root, "company/gateway/README.md"), "utf8");
  await writeFile(join(output, "README.md"), intro + "\n\n" + guide);
  const pkg = { name: "valimart-harness-gateway", version, private: true, type: "module", engines: { node: ">=24" } };
  await writeFile(join(output, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
}
