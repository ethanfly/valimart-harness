import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { isAbsolute, basename, dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";

const workerFile = fileURLToPath(new URL("./krouter-worker.py", import.meta.url));
const MAX_INPUT = 16 * 1024 * 1024;
const MAX_OUTPUT = 256 * 1024;
const MAX_STDERR = 64 * 1024;
const MAX_MODEL_PROMPT = 128 * 1024;
const MAX_MODEL_TEXT = 64 * 1024;
const MAX_MODEL_CALLS = 6;
// 整理子进程的总预算与模型请求的 600 秒上限对齐，避免提前取消慢模型。
const MODEL_MAINTENANCE_TIMEOUT_MS = 600_000;
const vaultQueues = new Map();

function validVault(vault) {
  return (
    typeof vault === "string" &&
    isAbsolute(vault) &&
    /^personal-[a-f0-9]{64}$/.test(basename(vault)) &&
    basename(dirname(vault)) === "vaults" &&
    basename(dirname(dirname(vault))) === "memory"
  );
}

function pythonPath() {
  const packaged = fileURLToPath(new URL("../../../python/python.exe", import.meta.url));
  if (process.platform === "win32" && existsSync(packaged)) return packaged;
  return process.env.KROUTER_PYTHON || (process.platform === "win32" ? "python" : "python3");
}

function jsonResponse(response, status, body) {
  const data = Buffer.from(JSON.stringify(body), "utf8");
  response.writeHead(status, { "content-type": "application/json", "content-length": data.length });
  response.end(data);
}

async function modelAdapter(model, signal, maintenanceModelId, disableThinking) {
  if (model === undefined) return null;
  if (typeof model !== "function") throw new Error("Invalid KRouter model adapter");
  const token = randomBytes(32).toString("hex");
  let active = false;
  let calls = 0;
  let server;
  server = createServer((request, response) => {
    if (
      request.method !== "POST" ||
      request.url !== "/v1/generate" ||
      request.headers.authorization !== `Bearer ${token}`
    ) {
      jsonResponse(response, 404, { error: "not found" });
      return;
    }
    const declared = Number(request.headers["content-length"] || 0);
    if (!Number.isFinite(declared) || declared < 0 || declared > MAX_MODEL_PROMPT + 2048) {
      jsonResponse(response, 413, { error: "request too large" });
      return;
    }
    if (active || calls >= MAX_MODEL_CALLS) {
      jsonResponse(response, 429, { error: "model call limit" });
      return;
    }
    active = true;
    calls += 1;
    const chunks = [];
    let length = 0;
    request.on("data", (chunk) => {
      length += chunk.length;
      if (length > MAX_MODEL_PROMPT + 2048) request.destroy(new Error("request too large"));
      else chunks.push(chunk);
    });
    request.on("error", () => {
      active = false;
    });
    request.on("end", async () => {
      try {
        const input = JSON.parse(Buffer.concat(chunks, length).toString("utf8"));
        if (
          typeof input.prompt !== "string" ||
          input.prompt.length > MAX_MODEL_PROMPT ||
          (input.system !== undefined && typeof input.system !== "string")
        ) {
          jsonResponse(response, 400, { error: "invalid model request" });
          return;
        }
        const text = await model({
          prompt: input.prompt,
          system: input.system,
          signal,
          maintenanceModelId,
          disableThinking,
        });
        if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > MAX_MODEL_TEXT)
          throw new Error("model output limit");
        jsonResponse(response, 200, { text });
      } catch {
        if (!response.writableEnded && !response.destroyed)
          jsonResponse(response, 502, { error: "model adapter failed" });
      } finally {
        active = false;
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("KRouter model adapter unavailable");
  let closePromise;
  const close = () => {
    if (closePromise) return closePromise;
    closePromise = new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      try {
        server.close(finish);
      } catch {
        finish();
      }
      server.closeAllConnections();
    });
    return closePromise;
  };
  return { origin: `http://127.0.0.1:${address.port}`, token, close };
}

/** Internal adapter only: vault comes from the embedded personal bank, never HTTP input. */
export function createKRouterWorker({
  pythonBinary = pythonPath(),
  timeoutMs = 60000,
  maintainTimeoutMs = MODEL_MAINTENANCE_TIMEOUT_MS,
  model,
} = {}) {
  if (
    typeof pythonBinary !== "string" ||
    !pythonBinary ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 300000 ||
    !Number.isInteger(maintainTimeoutMs) ||
    maintainTimeoutMs < 1 ||
    maintainTimeoutMs > MODEL_MAINTENANCE_TIMEOUT_MS ||
    (model !== undefined && typeof model !== "function")
  )
    throw new Error("Invalid KRouter worker configuration");

  async function run(
    operation,
    {
      vault,
      signal,
      sessionID,
      turns,
      digest,
      turnID,
      query,
      refused,
      confidence,
      page,
      maintenanceModelId,
      disableThinking,
    } = {},
  ) {
    if (!validVault(vault)) throw new Error("Invalid personal memory vault");
    if (signal?.aborted) throw new Error("KRouter worker cancelled");
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    let adapter = null;
    try {
      if (operation === "maintain") {
        adapter = await modelAdapter(model, controller.signal, maintenanceModelId, disableThinking);
      }
      if (controller.signal.aborted) throw new Error("KRouter worker cancelled");
      let input;
      try {
        input = Buffer.from(
          JSON.stringify({
            operation,
            sessionID,
            turns,
            digest,
            turnID,
            query,
            refused,
            confidence,
            page,
            model: adapter ? { origin: adapter.origin, token: adapter.token } : undefined,
          }),
          "utf8",
        );
        if (input.length > MAX_INPUT) throw new Error();
      } catch {
        throw new Error("Invalid KRouter worker input");
      }
      // 只继承解释器启动必需的系统变量，阻断宿主模型密钥、CLI 配置与 vault 覆盖。
      const env = {};
      for (const name of ["SystemRoot", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "PATH", "PATHEXT"])
        if (process.env[name]) env[name] = process.env[name];
      const timeout = operation === "maintain" && adapter ? maintainTimeoutMs : timeoutMs;
      return await new Promise((resolve, reject) => {
        const child = spawn(
          pythonBinary,
          ["-I", "-X", "utf8", "-B", workerFile, "--vault", vault],
          {
            windowsHide: true,
            stdio: ["pipe", "pipe", "pipe"],
            env,
          },
        );
        const chunks = [];
        let length = 0;
        let stderrLength = 0;
        let failure;
        let stopped = false;
        const stop = (reason) => {
          failure ||= reason;
          controller.abort();
          if (!stopped) {
            stopped = true;
            child.kill("SIGKILL");
          }
        };
        const onAbort = () => stop("KRouter worker cancelled");
        const timer = setTimeout(() => stop("KRouter worker timeout"), timeout);
        controller.signal.addEventListener("abort", onAbort, { once: true });
        child.stdout.on("data", (chunk) => {
          length += chunk.length;
          if (length > MAX_OUTPUT) stop("KRouter worker output limit");
          else chunks.push(chunk);
        });
        child.stderr.on("data", (chunk) => {
          stderrLength += chunk.length;
          if (stderrLength > MAX_STDERR) stop("KRouter worker output limit");
        });
        child.on("error", () => {
          failure ||= "KRouter worker unavailable";
        });
        child.stdin.on("error", () => {});
        child.on("exit", () => {
          controller.signal.removeEventListener("abort", onAbort);
          controller.abort();
        });
        child.on("close", (code) => {
          clearTimeout(timer);
          controller.signal.removeEventListener("abort", onAbort);
          controller.abort();
          if (failure) return reject(new Error(failure));
          let result;
          try {
            result = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          } catch {
            return reject(new Error("KRouter worker failed"));
          }
          if (code !== 0 || result?.ok !== true) {
            const errors = {
              input: "Invalid KRouter worker input",
              conflict: "Memory turn conflict",
              "turn-conflict": "Memory turn conflict",
              "digest-conflict": "Memory digest conflict",
              vault: "Invalid personal memory vault",
              busy: "Memory vault busy",
            };
            return reject(new Error(errors[result?.error] || "KRouter worker failed"));
          }
          resolve(result.receipt);
        });
        child.stdin.end(input);
      });
    } finally {
      controller.abort();
      signal?.removeEventListener("abort", abort);
      if (adapter) await adapter.close();
    }
  }
  async function queued(operation, request = {}) {
    const { vault, signal } = request;
    if (!validVault(vault)) throw new Error("Invalid personal memory vault");
    if (signal?.aborted) throw new Error("KRouter worker cancelled");
    const key =
      process.platform === "win32" ? resolvePath(vault).toLowerCase() : resolvePath(vault);
    const previous = vaultQueues.get(key) || Promise.resolve();
    let started = false;
    const pending = previous.then(() => {
      if (signal?.aborted) throw new Error("KRouter worker cancelled");
      started = true;
      return run(operation, request);
    });
    const tail = pending.then(
      () => {},
      () => {},
    );
    vaultQueues.set(key, tail);
    void tail.then(() => {
      if (vaultQueues.get(key) === tail) vaultQueues.delete(key);
    });
    let onAbort;
    const cancelled = new Promise((_, reject) => {
      // 排队中的任务可立即取消，执行中的任务等 run 回收子进程，否则 Windows 仍持有库锁。
      onAbort = () => {
        if (!started) reject(new Error("KRouter worker cancelled"));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    try {
      return await Promise.race([pending, cancelled]);
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }
  return {
    record: (request) => queued("record", request),
    distill: (request) => queued("distill", request),
    maintain: (request) => queued("maintain", request),
    recordRecall: (request) => queued("recordRecall", request),
  };
}
