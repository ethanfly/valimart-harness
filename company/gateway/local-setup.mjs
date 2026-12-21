import { unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export function localGatewayHome() {
  if (process.platform === "win32")
    return join(
      process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"),
      "Valimart Harness",
      "gateway",
    );
  if (process.platform === "darwin")
    return join(homedir(), "Library", "Application Support", "Valimart Harness", "gateway");
  return join(
    process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"),
    "valimart-harness",
    "gateway",
  );
}

/**
 * 首次配置创建首个管理员（specs/huilima/employee-gateway.md）。
 * 免初始化码：空目录时第一个提交有效表单（密码一致且达标）的即管理员。
 * 并发抢注由两处防御：firstOnly 在员工表写事务内排他创建，pending 挡同进程重复提交。
 * 历史 setup-code.txt 在启动时清理，不再使用。
 */
export async function prepareFirstAdministrator(home, directory, adminId) {
  if (!adminId) return;
  // 清理早期版本的初始化码文件；它不再是授权依据。
  await unlink(join(home, "setup-code.txt")).catch((error) => {
    if (error.code !== "ENOENT")
      console.warn(
        "Legacy gateway setup code could not be removed. Cleanup will retry on startup.",
      );
  });
  if (directory.hasEmployees()) return;
  let pending = false;
  return {
    available: () => !directory.hasEmployees(),
    async enroll(data) {
      const password = data.get("password");
      if (
        pending ||
        directory.hasEmployees() ||
        !password ||
        password !== data.get("confirm") ||
        password.length < 12 ||
        Buffer.byteLength(password) > 512
      )
        return false;
      pending = true;
      try {
        return await directory.provision(
          { employeeId: adminId, displayName: adminId, roleId: "admin", password },
          { firstOnly: true },
        );
      } finally {
        pending = false;
      }
    },
  };
}
