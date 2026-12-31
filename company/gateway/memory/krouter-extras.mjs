import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptsDir = fileURLToPath(
  new URL("../../upstream/krouter/skill/krouter/scripts/", import.meta.url),
);
const helperFile = fileURLToPath(new URL("./krouter-extras.py", import.meta.url));
const VERSION = "4.0.0";
const OUTPUT_LIMIT = 96 * 1024;
const TASK_TIMEOUT_MS = 30 * 60 * 1000;
const PROBE_TIMEOUT_MS = 15000;
const BOOTSTRAP =
  "import runpy,sys; vendor,site,script=sys.argv[1:4]; sys.path[:0]=[vendor,site]; sys.argv=[script,*sys.argv[4:]]; runpy.run_path(script,run_name='__main__')";
// Windows 命令行长度有限，逐 bank 传路径会在 Python 启动前报 ENAMETOOLONG。
// 仅 HTTP 引擎和索引任务借用标准输入；普通 MCP stdio 的协议流不能被引导器消费。
const STDIN_BOOTSTRAP =
  "import json,sys; sys.argv.extend(json.load(sys.stdin.buffer)); " + BOOTSTRAP;

export function spawnKRouterPython({ pythonBinary, args, input, env }, cwd) {
  const child = spawn(pythonBinary, args, {
    cwd,
    env,
    windowsHide: true,
    stdio: [input ? "pipe" : "ignore", "pipe", "pipe"],
  });
  if (input) {
    // 启动失败或关闭时子进程可能先结束，处理写管道的 EPIPE，退出状态由调用方统一结算。
    child.stdin.once("error", () => child.kill());
    child.stdin.end(JSON.stringify(input));
  }
  return child;
}

function defaultPython() {
  const packaged = fileURLToPath(new URL("../../../python/python.exe", import.meta.url));
  if (process.platform === "win32" && existsSync(packaged)) return packaged;
  return process.env.KROUTER_PYTHON || (process.platform === "win32" ? "python" : "python3");
}
function normalizeSettings(value) {
  return { semantic: value?.semantic === true, rerank: value?.rerank === true };
}
function classify(error) {
  return error?.kind === "cancelled"
    ? "cancelled"
    : error?.kind === "timeout"
      ? "timeout"
      : error?.kind === "busy"
        ? "busy"
        : error?.kind === "runtime"
          ? "runtime-unavailable"
          : error?.kind === "dependency"
            ? "dependency-install-failed"
            : error?.kind === "model"
              ? "model-download-failed"
              : error?.kind === "index"
                ? "index-build-failed"
                : error?.kind === "settings"
                  ? "settings-unavailable"
                  : error?.kind === "not-ready"
                    ? "extras-not-ready"
                    : "operation-failed";
}
function replacementEnvironment(settings, paths) {
  const allowed = new Set([
    "PATH",
    "SYSTEMROOT",
    "WINDIR",
    "TEMP",
    "TMP",
    "PATHEXT",
    "COMSPEC",
    "LANG",
    "LC_ALL",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "REQUESTS_CA_BUNDLE",
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
  ]);
  const safe = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (allowed.has(key.toUpperCase()) && typeof value === "string") safe[key] = value;
  }
  return {
    ...safe,
    HUILIMA_KROUTER_EXTRAS_HOME: paths.root,
    HOME: paths.root,
    USERPROFILE: paths.root,
    XDG_CONFIG_HOME: join(paths.root, "config"),
    KROUTER_NO_EXTRAS: "1",
    KROUTER_EXTRAS_ACTIVE: "1",
    KROUTER_EXTRAS_VENV: "",
    KROUTER_VAULT: "",
    OBSIDIAN_VAULT: "",
    KROUTER_ASK_JUDGE: "",
    // 内嵌检索只通过公司网关评分。上游的宿主命令和直接对外判定不应读取运行账户的配置。
    KROUTER_HOST_CLI: "0",
    KROUTER_DECISION_GATE: "0",
    KROUTER_HOOK_DECISION: "0",
    KROUTER_LEGACY_CLOUD_GATE: "0",
    KROUTER_LOCAL_GATE: "0",
    KROUTER_GATE_2B_URL: "",
    KROUTER_GATE_2B_ALLOW_REMOTE: "0",
    KROUTER_SEMANTIC: settings.semantic ? "1" : "0",
    KROUTER_RERANK: settings.rerank ? "1" : "0",
    KROUTER_SEMANTIC_MODEL: paths.semanticModel,
    KROUTER_RERANK_MODEL: paths.rerankModel,
    XDG_CACHE_HOME: paths.cache,
    HF_HOME: join(paths.cache, "huggingface"),
    FASTEMBED_CACHE_PATH: join(paths.cache, "fastembed"),
    PYTHONPATH: paths.site,
    PYTHONDONTWRITEBYTECODE: "1",
    PYTHONUTF8: "1",
  };
}

/** Gateway-owned KRouter optional extras. All files stay below home/memory/extras. */
export function createKRouterExtras({
  home,
  pythonBinary = defaultPython(),
  vaults = () => [],
  onChanged,
} = {}) {
  if (typeof home !== "string" || !home.trim())
    throw new TypeError("KRouter extras home is required");
  const extrasRoot = resolve(home, "memory", "extras");
  const paths = {
    root: extrasRoot,
    site: join(extrasRoot, "site-packages"),
    cache: join(extrasRoot, "cache"),
    semanticModel: join(
      extrasRoot,
      "cache",
      "krouter",
      "models",
      "jina-embeddings-v2-base-zh-fp16",
    ),
    rerankModel: join(
      extrasRoot,
      "cache",
      "krouter",
      "models",
      "jina-reranker-v2-base-multilingual-q",
    ),
  };
  const settingsFile = join(extrasRoot, "settings.json");
  let settings = { semantic: false, rerank: false };
  let loaded = false;
  let active = null;
  let lastError = null;
  let closed = false;
  let importProbe = { at: 0, value: null, pending: null };

  function environment() {
    return replacementEnvironment(settings, paths);
  }

  function bootstrap(args = [], { pipeArguments = false } = {}) {
    if (!Array.isArray(args) || args.length === 0 || args.some((arg) => typeof arg !== "string")) {
      throw new TypeError("bootstrap expects an MCP entry script and string arguments");
    }
    const [entry, ...entryArgs] = args;
    return {
      pythonBinary,
      args: [
        "-I",
        "-X",
        "utf8",
        // 隔离模式忽略 PYTHONDONTWRITEBYTECODE，显式禁止在发行包或源码目录生成缓存。
        "-B",
        "-c",
        pipeArguments ? STDIN_BOOTSTRAP : BOOTSTRAP,
        scriptsDir,
        paths.site,
        helperFile,
        "mcp",
        resolve(entry),
        ...(pipeArguments ? [] : entryArgs),
      ],
      input: pipeArguments ? entryArgs : undefined,
      env: environment(),
    };
  }

  async function probePackages() {
    if (active?.child && active.child.exitCode === null) {
      return importProbe.value ?? { fastembed: false, numpy: false, crossEncoder: false };
    }
    if (importProbe.value && Date.now() - importProbe.at < 3000) return importProbe.value;
    if (importProbe.pending) return importProbe.pending;
    importProbe.pending = new Promise((resolveProbe) => {
      const child = spawn(
        pythonBinary,
        ["-I", "-X", "utf8", "-c", BOOTSTRAP, scriptsDir, paths.site, helperFile, "probe"],
        { windowsHide: true, stdio: ["ignore", "pipe", "ignore"], env: environment() },
      );
      let output = "";
      const timer = setTimeout(() => child.kill(), PROBE_TIMEOUT_MS);
      child.stdout.on("data", (chunk) => {
        if (Buffer.byteLength(output) < 4096) output += chunk.toString("utf8");
      });
      child.once("error", () =>
        resolveProbe({ fastembed: false, numpy: false, crossEncoder: false }),
      );
      child.once("close", (code) => {
        clearTimeout(timer);
        const match = output.match(/KROUTER_EXTRAS_PROBE:(\{[^\n]+\})/);
        let value = { fastembed: false, numpy: false, crossEncoder: false };
        if (code === 0 && match) {
          try {
            value = JSON.parse(match[1]);
          } catch {
            /* remain unavailable */
          }
        }
        importProbe = { at: Date.now(), value, pending: null };
        resolveProbe(value);
      });
    });
    return importProbe.pending;
  }

  async function status() {
    const packages = await probePackages();
    const installed = packages.fastembed && packages.numpy;
    const semanticReady = installed && existsSync(join(paths.semanticModel, "onnx", "model.onnx"));
    const rerankReady =
      installed &&
      packages.crossEncoder &&
      existsSync(join(paths.rerankModel, "onnx", "model.onnx"));
    return {
      version: VERSION,
      settings: { ...settings },
      installed,
      semanticReady,
      rerankReady,
      semantic: { enabled: settings.semantic, ready: semanticReady },
      rerank: { enabled: settings.rerank, ready: rerankReady },
      running: active
        ? { operation: active.operation, stage: active.stage, progress: active.progress }
        : null,
      error: active?.error ?? lastError,
    };
  }

  async function notifyChanged(signal) {
    if (closed || signal?.aborted || typeof onChanged !== "function") return;
    const current = await status();
    if (!closed && !signal?.aborted) await onChanged(current);
  }

  async function load() {
    if (!loaded) {
      try {
        settings = normalizeSettings(JSON.parse(await readFile(settingsFile, "utf8")));
      } catch (error) {
        settings = { semantic: false, rerank: false };
        if (error?.code !== "ENOENT") lastError = classify({ kind: "settings" });
      }
      loaded = true;
    }
    return status();
  }

  async function persistSettings(value) {
    const temporary = `${settingsFile}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(value) + String.fromCharCode(10), { mode: 0o600 });
    await rename(temporary, settingsFile);
  }

  async function save(next, notify = true, signal) {
    const previous = { ...settings };
    const check = () => {
      if (closed || signal?.aborted) throw Object.assign(new Error(), { kind: "cancelled" });
    };
    check();
    settings = normalizeSettings(next);
    try {
      await mkdir(extrasRoot, { recursive: true });
      check();
      await persistSettings(settings);
      check();
      const saved = await status();
      // 下载结束后的包探测仍是异步边界；取消/关闭后不得重新启用或启动引擎。
      check();
      if (notify && typeof onChanged === "function") await onChanged(saved);
      lastError = null;
      return saved;
    } catch (error) {
      settings = previous;
      await persistSettings(previous);
      if (notify && !closed && !signal?.aborted && error?.kind !== "cancelled") {
        try {
          await notifyChanged(signal);
        } catch {
          /* retain the restored settings */
        }
      }
      if (closed || signal?.aborted || error?.kind === "cancelled")
        throw Object.assign(new Error(), { kind: "cancelled" });
      throw Object.assign(new Error("embedded restart failed"), { kind: "runtime" });
    }
  }

  function runChild(operation, payload, task, timeoutMs) {
    return new Promise((resolveTask, rejectTask) => {
      let stdout = "";
      let stderr = "";
      let outputOverflow = false;
      let timedOut = false;
      let settled = false;
      let timer;
      const finish = (error, result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) rejectTask(error);
        else resolveTask(result);
      };
      const append = (current, chunk) => {
        const part = chunk.toString("utf8");
        const progress = part.match(
          /KROUTER_EXTRAS_PROGRESS:(dependency|semantic-model|rerank-model|index):([0-9]{1,3})/,
        );
        if (progress) {
          task.stage = progress[1];
          task.progress = Math.min(100, Number(progress[2]));
        }
        const next = current + part;
        if (Buffer.byteLength(next, "utf8") > OUTPUT_LIMIT) {
          outputOverflow = true;
          if (task.child && task.child.exitCode === null) task.child.kill();
          return current;
        }
        return next;
      };
      task.child = spawnKRouterPython(
        {
          pythonBinary,
          args: [
            "-I",
            "-X",
            "utf8",
            "-c",
            STDIN_BOOTSTRAP,
            scriptsDir,
            paths.site,
            helperFile,
            operation,
          ],
          input: [JSON.stringify(payload)],
          env: environment(),
        },
        extrasRoot,
      );
      // spawn 同步抛错时不应遗留 30 分钟的任务定时器。
      timer = setTimeout(() => {
        timedOut = true;
        task.controller.abort();
        if (task.child && task.child.exitCode === null) task.child.kill();
      }, timeoutMs);
      task.child.stdout?.on("data", (chunk) => {
        stdout = append(stdout, chunk);
      });
      task.child.stderr?.on("data", (chunk) => {
        stderr = append(stderr, chunk);
      });
      task.child.once("error", () => finish(Object.assign(new Error(), { kind: "runtime" })));
      task.child.once("close", (code) => {
        if (timedOut) finish(Object.assign(new Error(), { kind: "timeout" }));
        else if (task.controller.signal.aborted)
          finish(Object.assign(new Error(), { kind: "cancelled" }));
        else if (outputOverflow) finish(Object.assign(new Error(), { kind: "operation" }));
        else if (code !== 0) {
          const match = `${stdout}\n${stderr}`.match(
            /KROUTER_EXTRAS_ERROR:(dependency|model|index|runtime)/,
          );
          finish(Object.assign(new Error(), { kind: match?.[1] ?? "operation" }));
        } else finish(null, { stdout, stderr });
      });
    });
  }

  async function getVaults() {
    const result = typeof vaults === "function" ? await vaults() : vaults;
    if (!Array.isArray(result)) throw Object.assign(new Error(), { kind: "index" });
    return result
      .map((item) => (typeof item === "string" ? item : item?.path))
      .filter((item) => typeof item === "string" && item.length > 0);
  }

  async function execute(task) {
    try {
      await mkdir(extrasRoot, { recursive: true });
      if (task.controller.signal.aborted) throw Object.assign(new Error(), { kind: "cancelled" });
      const targets = await getVaults();
      if (task.controller.signal.aborted) throw Object.assign(new Error(), { kind: "cancelled" });
      const started = Date.now();
      if (task.operation === "install") {
        // pip 留下的导入拦截器只存活于此进程；下一阶段使用干净解释器并共用取消与超时。
        await runChild("dependencies", { vaults: targets }, task, task.timeoutMs);
      }
      if (task.controller.signal.aborted) throw Object.assign(new Error(), { kind: "cancelled" });
      const remaining = task.timeoutMs - (Date.now() - started);
      if (remaining <= 0) throw Object.assign(new Error(), { kind: "timeout" });
      await runChild(task.operation, { vaults: targets }, task, remaining);
      if (closed || task.controller.signal.aborted)
        throw Object.assign(new Error(), { kind: "cancelled" });
      importProbe = { at: 0, value: null, pending: null };
      if (task.operation === "install") {
        const ready = await status();
        if (closed || task.controller.signal.aborted)
          throw Object.assign(new Error(), { kind: "cancelled" });
        if (!ready.semanticReady || !ready.rerankReady) {
          throw Object.assign(new Error(), { kind: "dependency" });
        }
        await save({ semantic: true, rerank: true }, true, task.controller.signal);
      } else {
        await notifyChanged(task.controller.signal);
      }
      if (closed || task.controller.signal.aborted)
        throw Object.assign(new Error(), { kind: "cancelled" });
      lastError = null;
    } catch (error) {
      const cancelled = closed || task.controller.signal.aborted;
      const classification =
        closed || (cancelled && error?.kind !== "timeout") ? "cancelled" : classify(error);
      if (task.operation === "install" && !cancelled) {
        // A failed update must not keep a broken feature enabled or disable a healthy one.
        importProbe = { at: 0, value: null, pending: null };
        const available = await status();
        const next = {
          semantic: settings.semantic && available.semanticReady,
          rerank: settings.rerank && available.rerankReady,
        };
        if (next.semantic !== settings.semantic || next.rerank !== settings.rerank) {
          await save(next, true, task.controller.signal).catch(() => {});
        }
      }
      lastError = classification;
    } finally {
      // 成功路径已通知一次；取消或关闭时不得把检索子进程重新拉起。
      if (active === task) active = null;
    }
  }

  return {
    load,
    status,
    environment,
    bootstrap,
    async configure(value = {}) {
      if (closed) return status();
      const current = await load();
      const next = {
        semantic: typeof value.semantic === "boolean" ? value.semantic : current.settings.semantic,
        rerank: typeof value.rerank === "boolean" ? value.rerank : current.settings.rerank,
      };
      const currentStatus = await status();
      if (
        (next.semantic && !currentStatus.semanticReady) ||
        (next.rerank && !currentStatus.rerankReady)
      ) {
        const error = new Error("检索增强尚未就绪，请先安装对应依赖和模型。");
        error.status = 409;
        error.statusCode = 409;
        error.code = "extras-not-ready";
        throw error;
      }
      return save(next);
    },
    start(operation, { timeoutMs = TASK_TIMEOUT_MS } = {}) {
      if (operation !== "install" && operation !== "rebuild")
        throw new TypeError("operation must be install or rebuild");
      if (closed) return status();
      if (active) {
        lastError = classify({ kind: "busy" });
        return status();
      }
      lastError = null;
      const task = {
        operation,
        controller: new AbortController(),
        child: null,
        timeoutMs,
        promise: null,
        stage: operation,
        progress: 0,
      };
      active = task;
      task.promise = execute(task);
      return status();
    },
    cancel() {
      if (active) {
        active.controller.abort();
        if (active.child && active.child.exitCode === null) active.child.kill();
      }
      return status();
    },
    async close() {
      closed = true;
      if (!active) return;
      const task = active;
      task.controller.abort();
      if (task.child && task.child.exitCode === null) task.child.kill();
      await task.promise;
    },
  };
}
