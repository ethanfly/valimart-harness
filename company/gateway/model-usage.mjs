import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";

export const MODEL_USAGE_RANGES = Object.freeze(["7d", "30d", "all"]);
const metrics = {
  requestCount: "request_count",
  successCount: "success_count",
  failureCount: "failure_count",
  cancelledCount: "cancelled_count",
  usageRequestCount: "usage_request_count",
  cacheUsageRequestCount: "cache_usage_request_count",
  durationMs: "duration_ms",
  inputTokens: "input_tokens",
  outputTokens: "output_tokens",
  cacheReadInputTokens: "cache_read_input_tokens",
  cacheCreationInputTokens: "cache_creation_input_tokens",
};
const columns = Object.values(metrics);
const metricNames = Object.keys(metrics);
// 长期累计可能超过 SQLite/JS 安全整数：读取用 SUM 保留精确整数，配合 readBigInts
// 把超出安全范围的值原样交给展示层（BigInt），正常规模再回落为 number。
const sums = Object.entries(metrics)
  .map(([name, column]) => `COALESCE(SUM(${column}), 0) AS ${name}`)
  .join(", ");
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const count = (value) => Number.isSafeInteger(value) && value >= 0;
// 身份边界与员工目录 employees.mjs 的 idOk 完全一致，账本不接纳目录之外的标识。
const identity = (value) => typeof value === "string" && /^[\p{L}\p{N}_.@-]{1,100}$/u.test(value);
const model = (value) =>
  typeof value === "string" && value.length <= 512 && !/[\p{Cc}]/u.test(value);
const usageCount = (value) => value === undefined || count(value);
const timestamp = (value) => count(value) && value <= 8_640_000_000_000_000;
const protocols = new Set([
  "chat-completions",
  "responses",
  "messages",
  "images",
  "gemini",
  "interactions",
  "video",
  "audio",
]);
const outcomes = new Set(["success", "failure", "cancelled"]);
const transports = new Set(["websocket", "http-fallback", "http"]);
const transportMetrics = {
  requestCount: "request_count",
  successCount: "success_count",
  failureCount: "failure_count",
  cancelledCount: "cancelled_count",
  durationMs: "duration_ms",
};
const transportColumns = Object.values(transportMetrics);
const transportSums = Object.entries(transportMetrics)
  .map(([name, column]) => `COALESCE(SUM(${column}), 0) AS ${name}`)
  .join(", ");

// 读取归一：readBigInts 把 int64 内的精确整数读为 BigInt；安全范围内回落为 number
// （通知 UI 的契约），超出安全范围但在 int64 内保留精确 BigInt，不再像旧的
// MIN(MAX_SAFE_INTEGER, TOTAL(...)) 那样把过大累计饱和成错误数字。
// 一旦累计溢出有符号 int64（约 9.22e18），SQLite 的 SUM/列会降级为近似浮点 number；
// 近似值不得当作“已确认”聚合，这里让读取显式失败，由管理台既有的“暂不可用”状态承接。
const AGGREGATE_OVERFLOW = "model usage aggregate exceeds the signed 64-bit integer range";
const toDisplay = (value) => {
  if (typeof value === "number") throw new Error(AGGREGATE_OVERFLOW);
  if (typeof value === "bigint")
    return value <= MAX_SAFE_BIGINT && value >= -MAX_SAFE_BIGINT ? Number(value) : value;
  return value;
};
const normalizeRow = (row) => {
  if (!row) return row;
  const out = { ...row };
  for (const name of metricNames) if (name in out) out[name] = toDisplay(out[name]);
  return out;
};

// 记录字段的身份/界限校验，同步账本与后台 facade 共用，确保只把有界聚合字段写入或转发。
function recordIsValid({ employeeId, modelId, protocol, startedAt, durationMs, outcome }) {
  return (
    identity(employeeId) &&
    model(modelId) &&
    protocols.has(protocol) &&
    outcomes.has(outcome) &&
    timestamp(startedAt) &&
    count(durationMs)
  );
}

// 回执有效性：所有出现的字段都必须是可结构化克隆的有界原始值——token 为安全非负整数、
// 可选缓存字段缺失或为安全非负整数、cacheUsageKnown 缺失或为布尔。任一字段越界即整份回执
// 作废（token 未知），但请求本身仍保留计数。返回 null 表示丢弃回执，绝不把非法值过滤成
// undefined 再当作有效回执。
function boundedUsage(usage) {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return null;
  const {
    inputTokens,
    outputTokens,
    cacheReadInputTokens,
    cacheCreationInputTokens,
    cacheUsageKnown,
  } = usage;
  const optionalCount = (value) => value === undefined || count(value);
  if (
    !count(inputTokens) ||
    !count(outputTokens) ||
    !optionalCount(cacheReadInputTokens) ||
    !optionalCount(cacheCreationInputTokens) ||
    (cacheUsageKnown !== undefined && typeof cacheUsageKnown !== "boolean")
  )
    return null;
  return {
    inputTokens,
    outputTokens,
    cacheReadInputTokens,
    cacheCreationInputTokens,
    cacheUsageKnown,
  };
}

// 从任意入参提炼出有界的聚合记录；非法或缺失关键身份时返回 null，不进入后台写入。
function boundaryRecord(rec) {
  if (!rec || typeof rec !== "object") return null;
  const { employeeId, modelId, protocol, startedAt, durationMs, outcome, usage, transport } = rec;
  if (!recordIsValid({ employeeId, modelId, protocol, startedAt, durationMs, outcome }))
    return null;
  return {
    employeeId,
    modelId,
    protocol,
    startedAt,
    durationMs,
    outcome,
    ...(transports.has(transport) ? { transport } : {}),
    usage: boundedUsage(usage),
  };
}

const toError = (value) => {
  if (value instanceof Error) return value;
  const error = new Error(String(value?.message ?? value ?? "model usage writer error"));
  if (value?.name) error.name = value.name;
  return error;
};

export function modelUsageStore(file, tenantId, clock = Date.now) {
  if (!identity(tenantId)) throw new Error("Invalid tenantId");
  const db = new DatabaseSync(file, { readBigInts: true });
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=100;
    CREATE TABLE IF NOT EXISTS model_usage_daily (
      tenant TEXT NOT NULL, day TEXT NOT NULL, employee TEXT NOT NULL, model TEXT NOT NULL, protocol TEXT NOT NULL,
      ${columns.map((column) => `${column} INTEGER NOT NULL`).join(", ")},
      PRIMARY KEY (tenant,day,employee,model,protocol)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS model_usage_employee_day ON model_usage_daily(tenant,employee,day);
    CREATE TABLE IF NOT EXISTS model_transport_daily (
      tenant TEXT NOT NULL, day TEXT NOT NULL, employee TEXT NOT NULL, model TEXT NOT NULL, protocol TEXT NOT NULL, transport TEXT NOT NULL,
      ${transportColumns.map((column) => `${column} INTEGER NOT NULL`).join(", ")},
      PRIMARY KEY (tenant,day,employee,model,protocol,transport)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS model_transport_employee_day ON model_transport_daily(tenant,employee,day);`);
  const add =
    db.prepare(`INSERT INTO model_usage_daily (tenant,day,employee,model,protocol,${columns.join(",")})
    VALUES (?,?,?,?,?,${columns.map(() => "?").join(",")}) ON CONFLICT(tenant,day,employee,model,protocol) DO UPDATE SET
    ${columns.map((column) => `${column}=${column}+excluded.${column}`).join(", ")}`);
  const addTransport =
    db.prepare(`INSERT INTO model_transport_daily (tenant,day,employee,model,protocol,transport,${transportColumns.join(",")})
    VALUES (?,?,?,?,?,?,${transportColumns.map(() => "?").join(",")}) ON CONFLICT(tenant,day,employee,model,protocol,transport) DO UPDATE SET
    ${transportColumns.map((column) => `${column}=${column}+excluded.${column}`).join(", ")}`);

  function window(range, employee) {
    const now = clock();
    const terms = ["tenant=?"];
    const args = [tenantId];
    let fromDay = null;
    // 7d/30d 是含今天的 N 个 UTC 日历日；all 不设日期上界，涵盖保留的全部历史，
    // 避免把时钟偏移等造成的未来日期行静默挡在“全历史”之外。
    if (range !== "all") {
      const days = range === "7d" ? 7 : 30;
      fromDay = utcDay(now - (days - 1) * 86400000);
      terms.push("day<=?", "day>=?");
      args.push(utcDay(now), fromDay);
    }
    if (employee !== undefined) {
      terms.push("employee=?");
      args.push(employee);
    }
    return { where: terms.join(" AND "), args, fromDay };
  }
  function totals({ where, args }) {
    return normalizeRow(
      db.prepare(`SELECT ${sums} FROM model_usage_daily WHERE ${where}`).get(...args),
    );
  }
  return {
    record(rec) {
      const { employeeId, modelId, protocol, startedAt, durationMs, outcome, usage, transport } =
        rec ?? {};
      if (!recordIsValid({ employeeId, modelId, protocol, startedAt, durationMs, outcome }))
        return false;
      const confirmed =
        outcome === "success" &&
        usage &&
        count(usage.inputTokens) &&
        count(usage.outputTokens) &&
        usageCount(usage.cacheReadInputTokens) &&
        usageCount(usage.cacheCreationInputTokens) &&
        (usage.cacheUsageKnown === undefined || typeof usage.cacheUsageKnown === "boolean");
      const day = utcDay(startedAt);
      add.run(
        tenantId,
        day,
        employeeId,
        modelId,
        protocol,
        1,
        Number(outcome === "success"),
        Number(outcome === "failure"),
        Number(outcome === "cancelled"),
        confirmed ? 1 : 0,
        confirmed && usage.cacheUsageKnown ? 1 : 0,
        durationMs,
        confirmed ? usage.inputTokens : 0,
        confirmed ? usage.outputTokens : 0,
        confirmed ? (usage.cacheReadInputTokens ?? 0) : 0,
        confirmed ? (usage.cacheCreationInputTokens ?? 0) : 0,
      );
      if (transports.has(transport)) {
        addTransport.run(
          tenantId,
          day,
          employeeId,
          modelId,
          protocol,
          transport,
          1,
          Number(outcome === "success"),
          Number(outcome === "failure"),
          Number(outcome === "cancelled"),
          durationMs,
        );
      }
      return true;
    },
    summary(range = "all", employee) {
      return totals(window(range, employee));
    },
    query(range = "30d", employee) {
      if (!MODEL_USAGE_RANGES.includes(range)) range = "30d";
      const scope = window(range, employee);
      const grouped = (keys, order) =>
        db
          .prepare(`SELECT ${keys}, ${sums} FROM model_usage_daily
        WHERE ${scope.where} GROUP BY ${keys} ORDER BY ${order}`)
          .all(...scope.args)
          .map(normalizeRow);
      return {
        range,
        fromDay: scope.fromDay,
        totals: totals(scope),
        byDay: grouped("day", "day DESC"),
        byModel: grouped("model,protocol", "requestCount DESC,model,protocol"),
        byEmployee: grouped("employee", "requestCount DESC,employee"),
      };
    },
    employees(employeeIds, range = "30d") {
      // 只查询符合员工目录身份边界的 ID；越界值不进入 SQL，账本边界与目录相符。
      const ids = (employeeIds ?? []).filter(identity);
      if (!ids.length) return new Map();
      const { where, args } = window(range);
      const rows = db
        .prepare(`SELECT employee, ${sums} FROM model_usage_daily WHERE ${where}
        AND employee IN (${ids.map(() => "?").join(",")}) GROUP BY employee`)
        .all(...args, ...ids);
      return new Map(rows.map(({ employee, ...result }) => [employee, normalizeRow(result)]));
    },
    transports(range = "30d", employee) {
      if (!MODEL_USAGE_RANGES.includes(range)) range = "30d";
      const scope = window(range, employee);
      return db
        .prepare(`SELECT transport, model, protocol, ${transportSums} FROM model_transport_daily
        WHERE ${scope.where} GROUP BY transport, model, protocol ORDER BY requestCount DESC, transport, model, protocol`)
        .all(...scope.args)
        .map(normalizeRow);
    },
    close: () => db.close(),
  };
}

// 生产 owner：把 SQLite 同步读写放到独立后台 worker，模型请求事件循环只 postMessage
// 并 await 响应，不再被写锁阻塞。record/summary/query/employees/close 均可 await；
// 指令按 FIFO 串行处理，close 排在所有已入队写入之后从而排空；初始化失败向上抛出供调用方降级。
const writerUrl = new URL("./model-usage-writer.mjs", import.meta.url);

export async function openGatewayModelUsage(file, tenantId, options = {}) {
  if (!identity(tenantId)) throw new Error("Invalid tenantId");
  const worker = new Worker(writerUrl, {
    workerData: { file, tenantId, clockMs: options.clockMs ?? null },
  });

  const pending = new Map();
  let nextId = 0;
  let ready = false;
  let closed = false;
  let terminalError = null;
  let closingPromise;
  let settleHandshake;
  const handshake = new Promise((resolve) => {
    settleHandshake = resolve;
  });

  const failAll = (error) => {
    // 保存终止状态：worker 消失后未决与后续请求都立即失败，不再悬挂关服/管理员读取。
    terminalError ??= error;
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
  };

  worker.on("message", (message) => {
    if (!ready) {
      if (message?.type === "ready") {
        ready = true;
        settleHandshake({ ok: true });
      } else if (message?.type === "error")
        settleHandshake({ ok: false, error: toError(message.error) });
      return;
    }
    const entry = pending.get(message?.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.ok) entry.resolve(message.value);
    else entry.reject(toError(message.error));
  });
  worker.on("error", (error) => {
    if (!ready) settleHandshake({ ok: false, error });
    failAll(error);
  });
  worker.on("exit", (code) => {
    // ready 前任何退出（含 exit 0）都视为初始化未完成；ready 后退出即 worker 已终止。
    if (!ready)
      settleHandshake({
        ok: false,
        error: new Error(`model usage writer exited before ready (code ${code})`),
      });
    failAll(new Error(`model usage writer exited (code ${code})`));
  });

  const handshakeResult = await handshake;
  if (!handshakeResult.ok) {
    // 初始化失败：释放 worker 后向上抛出，server.mjs 据此降级为“暂不可用”。
    await worker.terminate().catch(() => {});
    throw handshakeResult.error;
  }

  const closedError = () => new Error("model usage store is closed");
  const request = (op, payload) => {
    if (terminalError) return Promise.reject(terminalError);
    const id = nextId++;
    const promise = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    // 即发即忘调用不报 unhandled rejection；await 的调用方仍会收到错误。
    promise.catch(() => {});
    worker.postMessage({ id, op, ...payload });
    return promise;
  };

  return {
    record(rec) {
      if (closed) return Promise.resolve(false);
      const bounded = boundaryRecord(rec);
      if (!bounded) return Promise.resolve(false);
      return request("record", { record: bounded });
    },
    summary(range = "all", employee) {
      if (closed) return Promise.reject(closedError());
      return request("summary", { range, employee });
    },
    query(range = "30d", employee) {
      if (closed) return Promise.reject(closedError());
      return request("query", { range, employee });
    },
    employees(employeeIds, range = "30d") {
      if (closed) return Promise.reject(closedError());
      return request("employees", { ids: employeeIds ?? [], range });
    },
    transports(range = "30d", employee) {
      if (closed) return Promise.reject(closedError());
      return request("transports", { range, employee });
    },
    close() {
      // 并发 close 复用同一排空 promise；FIFO 保证 close 在所有已入队指令之后处理。
      closingPromise ??= (async () => {
        closed = true;
        try {
          await request("close", {});
        } catch {
          // worker 可能已终止；关闭是尽力排空。
        } finally {
          await worker.terminate().catch(() => {});
        }
      })();
      return closingPromise;
    },
  };
}
