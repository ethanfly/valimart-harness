import { cp, readdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { omit, option, root, stageGateway } from "./package-common.mjs";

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
await stageGateway(output, "# Windows 网关交付包\n\n要求 Node.js 24+。解压后运行 `start-local.cmd`，打开本机 8790 端口管理页完成首次配置。包内提供 Python 和 KRouter。");
await cp(pythonSource, join(output, "python"), { recursive: true, filter: omit });
// The embeddable interpreter must never retain a developer's absolute ._pth entry.
const pth = (await readdir(join(output, "python"))).find((name) => /^python\d+\._pth$/.test(name));
if (!pth) throw new Error("Python ._pth file missing");
const zip = pth.replace("._pth", ".zip");
await writeFile(join(output, "python", pth), `${zip}\n.\n`);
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
