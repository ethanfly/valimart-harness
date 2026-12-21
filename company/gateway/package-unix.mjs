import { chmod, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { option, root, stageGateway } from "./package-common.mjs";

const output = resolve(option("--output", join(root, "dist-release/gateway-unix")));
await stageGateway(output, "# Linux 网关交付包\n\n要求 Node.js 24+ 和 Python 3.9+。解压后运行 `./start-local.sh`，打开本机 8790 端口管理页完成首次配置。");
await writeFile(join(output, "start-gateway.sh"), "#!/usr/bin/env bash\nset -euo pipefail\nexec node \"$(dirname \"$0\")/company/gateway/server.mjs\" \"$@\"\n");
await writeFile(join(output, "start-local.sh"), "#!/usr/bin/env bash\nset -euo pipefail\nexec node \"$(dirname \"$0\")/company/gateway/server.mjs\" local \"$@\"\n");
for (const name of ["start-gateway.sh", "start-local.sh"]) await chmod(join(output, name), 0o755);
console.log(`Gateway staged at ${output}`);



