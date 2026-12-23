import { once } from "node:events";
import { createInterface } from "node:readline";
import { createHash, randomBytes } from "node:crypto";
import { access, cp, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { bankFor } from "./memory.mjs";
import { createKRouterExtras, spawnKRouterPython } from "./krouter-extras.mjs";

const scriptsDir = fileURLToPath(
  new URL("../../upstream/krouter/skill/krouter/scripts/", import.meta.url),
);
const templateDir = fileURLToPath(new URL("../../upstream/krouter/template/", import.meta.url));
const TOKEN_MIN = 16;

function tokenHash(token) {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * 网关内嵌的 KRouter 记忆引擎（specs/huilima/embedded-memory-services.md）。
 *
 * 状态机：
 *   empty ──provision 首名员工──▸ starting ──banner──▸ ready
 *   ready ──新增员工（新 bank）──▸ restarting ──▸ ready
 *   任何状态 ──close()──▸ stopped
 *
 * 空目录（无员工）不是错误：ensureStarted() 返回空串，记忆服务表现为未就绪，
 * 网关照常启动并完成首次配置；首名员工登记后按需拉起。bank 名按员工哈希，
 * 新增员工的 personal bank 只能随启动参数生效，所以新增员工时引擎在下次访问前重启。
 * users 文件与 token/vault 跨重启保留；端口首次确定后持久化，重启沿用同一地址。
 */
export function embeddedKRouter({
  home,
  pythonBinary,
  decisions,
  extras = createKRouterExtras({ home, pythonBinary }),
  readMembersSince,
  log = () => {},
}) {
  const memoryHome = join(home, "memory");
  const usersFile = join(memoryHome, "users");
  const portFile = join(memoryHome, "port");
  const tokenDir = join(memoryHome, "tokens");
  const vaultRoot = join(memoryHome, "vaults");
  let employees = new Map();
  let revision;
  let closing;
  let child;
  let ended;
  let runningPort = 0;
  let needsRestart = false;
  let operation = Promise.resolve();

  function requireOpen() {
    if (closing) throw new Error("embedded KRouter is closed");
  }

  async function provisionBanks(employeeId, vaultNames) {
    await mkdir(tokenDir, { mode: 0o700, recursive: true });
    const tokenFile = join(tokenDir, `${employeeId}.token`);
    let token;
    try {
      token = (await readFile(tokenFile, "utf8")).trim();
    } catch (error) {
      // 临时读失败不等于首次登记，不能因此覆盖仍有效的员工令牌。
      if (error.code !== "ENOENT") throw error;
      token = randomBytes(24).toString("hex");
      await writeFile(tokenFile, token + "\n", { mode: 0o600 });
    }
    if (token.length < TOKEN_MIN) throw new Error("embedded KRouter token too short");
    const banks = [];
    for (const bank of vaultNames) {
      const dir = join(vaultRoot, bank);
      await mkdir(dir, { recursive: true });
      banks.push({ bank, dir });
    }
    const line = `${employeeId}|sha256:${tokenHash(token)}|write|${vaultNames.join(",")}`;
    return { line, banks };
  }

  async function publishMembers(next) {
    const lines = [...next.values()].map((entry) => entry.line);
    const temporary = `${usersFile}.${process.pid}.tmp`;
    await writeFile(temporary, lines.join("\n") + (lines.length ? "\n" : ""), { mode: 0o600 });
    await rename(temporary, usersFile);
    // 旧逻辑先改内存再逐人重写 users。写入失败会把未发布的登记误判为已完成。
    // 仅在整批原子替换成功后提交，新增 bank 才需要重启，其他变更靠 users 热重读。
    const known = new Set([...employees.values()].flatMap((entry) => entry.vaultNames));
    for (const entry of next.values()) {
      if (entry.vaultNames.some((bank) => !known.has(bank))) {
        needsRestart = true;
        break;
      }
    }
    employees = next;
  }

  async function syncMembers() {
    for (;;) {
      requireOpen();
      const snapshot = readMembersSince?.(revision);
      if (!snapshot) return;
      const next = new Map();
      let changed = employees.size !== snapshot.members.length;
      for (const staff of snapshot.members) {
        requireOpen();
        const { employeeId, roleId } = staff;
        const current = employees.get(employeeId);
        if (current?.roleId === roleId) {
          next.set(employeeId, current);
          continue;
        }
        const vaultNames = ["company", "role", "personal"].map((scope) => bankFor(staff, scope));
        const prepared = await provisionBanks(employeeId, vaultNames);
        next.set(employeeId, { roleId, vaultNames, ...prepared });
        changed = true;
      }
      if (changed) await publishMembers(next);
      revision = snapshot.revision;
      // 准备目录和写入文件期间可能转岗或删除员工，再读版本吸收并发变更。
      if (!changed) return;
    }
  }

  function bankArgs() {
    const seen = new Map();
    for (const entry of employees.values())
      for (const { bank, dir } of entry.banks) if (!seen.has(bank)) seen.set(bank, dir);
    return [...seen].flatMap(([bank, dir]) => ["--bank", `${bank}=${dir}`]);
  }

  async function killChild() {
    if (!child) return;
    if (child.exitCode === null && child.signalCode === null) child.kill();
    // Promise.race 遗留的 5 秒计时器会拖住正常退出，超时后直接丢弃句柄还会留下旧进程。
    const force = setTimeout(() => child.kill("SIGKILL"), 5000);
    force.unref();
    try {
      await ended;
    } finally {
      clearTimeout(force);
      child = undefined;
      ended = undefined;
    }
  }

  async function spawnServer() {
    // 目录版本未变时仍可能丢失派生的 users 文件。仅在实际拉起进程时检查，
    // 缺失则沿用已登记的成员和令牌哈希重建，不给正常查询增加磁盘访问。
    try {
      await access(usersFile);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await publishMembers(employees);
    }
    let port = 0;
    try {
      port = Number((await readFile(portFile, "utf8")).trim()) || 0;
    } catch {
      port = 0;
    }
    requireOpen();
    const args = [
      join(scriptsDir, "mcp_server.py"),
      "--http",
      `127.0.0.1:${port}`,
      "--allow-write",
      "--workers",
      // 常驻 worker 数按 vault 计算；上游 worker-reap-cap 提供空闲回收和全局上限。
      // 部署可用 KROUTER_MAX_WORKERS 限制所有 vault 合计的常驻进程数。
      "2",
      ...(/^\d+$/.test(process.env.KROUTER_MAX_WORKERS ?? "")
        ? ["--max-workers", process.env.KROUTER_MAX_WORKERS]
        : []),
      "--users",
      usersFile,
      ...bankArgs(),
    ];
    const launch = extras.bootstrap(args, { pipeArguments: true });
    const portForDecision = await decisions?.port().catch(() => 0);
    requireOpen();
    child = spawnKRouterPython({
      ...launch,
      // 统一沿用检索增强的环境白名单，不继承网关模型配置。
      env: {
        ...launch.env,
        PYTHONUTF8: "1",
        PYTHONDONTWRITEBYTECODE: "1",
        KROUTER_TOPICS: "1",
        KROUTER_ASK_HOST: "0",
        KROUTER_NO_QUERY_LOG: "1",
        KROUTER_RERANK_PAGES: "4",
        KROUTER_RERANK_THREADS: "2",
        KROUTER_SEMANTIC_THREADS: "2",
        OPENBLAS_NUM_THREADS: "1",
        VALIMART_DECISION_PORT: String(portForDecision || 0),
        VALIMART_MEMORY_NOTES: "1",
      },
    });
    ended = once(child, "close").catch(() => {});
    ended.then(() => {
      // 意外退出：下次访问时重启。运行端口作废但保留 portFile 供重启复用。
      runningPort = 0;
    });
    const stdoutLines = createInterface({ input: child.stdout });
    const stderrLines = createInterface({ input: child.stderr });
    const output = child.stdout;
    const errors = child.stderr;
    const diagnostics = [];
    stderrLines.on("line", (line) => {
      diagnostics.push(line);
      if (diagnostics.length > 40) diagnostics.shift();
    });
    const closeLines = () => {
      stdoutLines.close();
      stderrLines.close();
      // readline 结束会暂停输入；继续排空子进程管道，防止持久运行时写满输出后卡住。
      output.resume();
      errors.resume();
    };
    try {
      const bound = await new Promise((resolveReady, rejectReady) => {
        const timer = setTimeout(
          () =>
            rejectReady(
              new Error(`embedded KRouter bind timeout: ${diagnostics.join(" | ").slice(-400)}`),
            ),
          15000,
        );
        stderrLines.on("line", (line) => {
          try {
            const banner = JSON.parse(line);
            const listening = typeof banner?.listening === "string" ? banner.listening : "";
            const value = Number(new URL(listening).port);
            if (value > 0) {
              clearTimeout(timer);
              resolveReady(value);
            }
          } catch {
            // "index ready ..." 等非 JSON 诊断行。
          }
        });
        child.once("close", (code) => {
          clearTimeout(timer);
          rejectReady(
            new Error(
              `embedded KRouter exited before bind: ${code}: ${diagnostics.join(" | ").slice(-400)}`,
            ),
          );
        });
      });
      requireOpen();
      runningPort = bound;
      await writeFile(portFile, String(bound), { mode: 0o600 });
      requireOpen();
      log(`embedded KRouter ready on loopback:${bound}`);
    } catch (error) {
      await killChild();
      throw error;
    } finally {
      closeLines();
    }
  }

  async function ensureStartedUnlocked() {
    await syncMembers();
    requireOpen();
    if (employees.size === 0) return "";
    if (runningPort && !needsRestart) return `http://127.0.0.1:${runningPort}`;
    await killChild();
    await spawnServer();
    needsRestart = false;
    return `http://127.0.0.1:${runningPort}`;
  }

  /** 串行化启动/重启，避免并发 provision 或访问把引擎拉起两次。 */
  function enqueue(task) {
    const next = operation.then(() => {
      requireOpen();
      return task();
    });
    operation = next.catch(() => {});
    return next;
  }

  return {
    /** 登记员工记忆 bank；vaultNames 为该员工的三个 bank 名。返回是否改变了配置。 */
    provision(employeeId, vaultNames) {
      return enqueue(async () => {
        if (typeof employeeId !== "string" || !employeeId) throw new Error("employeeId required");
        if (!Array.isArray(vaultNames) || vaultNames.length === 0)
          throw new Error("vaultNames required");
        const key = JSON.stringify(vaultNames);
        const existing = employees.get(employeeId);
        if (existing && JSON.stringify(existing.vaultNames) === key) return false;
        const prepared = await provisionBanks(employeeId, vaultNames);
        await publishMembers(new Map(employees).set(employeeId, { vaultNames, ...prepared }));
        return true;
      });
    },
    /** 岗位 vault 预置模板（role bank 的初始参考页）。 */
    async seedRoleTemplate(bank) {
      const dir = join(vaultRoot, bank);
      await mkdir(dir, { recursive: true });
      await cp(templateDir, dir, { recursive: true });
    },
    /** 只返回已登记 bank 的服务端目录；自动记忆 worker 不接受客户端路径。 */
    vaultFor(bank) {
      return enqueue(async () => {
        await syncMembers();
        for (const entry of employees.values()) {
          if (entry.vaultNames.includes(bank)) return join(vaultRoot, bank);
        }
        throw new Error("Unregistered memory bank");
      });
    },
    /** 员工访问记忆用的 token 明文文件（网关服务端内部读取，不下发）。 */
    tokenFileFor(employeeId) {
      return join(tokenDir, `${employeeId}.token`);
    },
    /** 确保引擎已启动（有员工时）并返回当前 origin；无员工返回空串。 */
    ensureStarted() {
      return enqueue(ensureStartedUnlocked);
    },
    /** 已登记的 vault 目录，供网关维护语义索引。 */
    vaults() {
      return enqueue(async () => {
        await syncMembers();
        return [
          ...new Set([...employees.values()].flatMap((entry) => entry.banks.map(({ dir }) => dir))),
        ];
      });
    },
    /** 让更新后的检索运行时在下一次请求前重启。 */
    restart() {
      return enqueue(async () => {
        needsRestart = true;
        return ensureStartedUnlocked();
      });
    },
    get running() {
      return runningPort > 0;
    },
    close() {
      // 关闭曾绕过串行队列，导致等待中的 ensureStarted/restart 在关服后拉起新进程。
      // 立即拦住新操作并中断正在等待的启动，再等队列收尾后回收当前进程。
      if (!closing) {
        closing = operation.then(killChild).finally(() => decisions?.close());
        if (child && child.exitCode === null && child.signalCode === null) child.kill();
      }
      return closing;
    },
    /** 测试/调试用：只停止子进程，不丢弃员工登记。 */
    async stopChild() {
      return enqueue(async () => {
        await killChild();
        runningPort = 0;
      });
    },
  };
}
