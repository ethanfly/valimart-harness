import { createHash } from "node:crypto";
import {
  automaticMemoryStore,
  AutomaticMemoryFault,
  requireMemoryIDs,
  redactMemory,
} from "./automatic-store.mjs";
export { AutomaticMemoryFault } from "./automatic-store.mjs";
const IDLE_MS = 30000;
const TICK_MS = 1000;
const MAX_RECALL_CHARS = 6000;
// 同一块反复失败会一直占据串行队首，挤掉新会话的提炼；达到上限后保留原始记录并跳过。
export const MAX_DISTILL_ATTEMPTS = 8;
const SAFE_FIELDS = {
  recall: ["sessionID", "turnID", "query"],
  record: ["sessionID", "turnID", "user", "assistant", "outcome"],
  seal: ["sessionID"],
};
function validate(value, method) {
  requireMemoryIDs(value, method !== "seal");
  if (Object.keys(value).some((key) => !SAFE_FIELDS[method].includes(key)))
    throw new AutomaticMemoryFault(400, "记忆请求包含不支持的字段。");
}
export function createAutomaticMemory({
  file,
  tenantId,
  memory,
  worker,
  vaultFor,
  principalFor,
  distill,
  clock = Date.now,
  idleMs = IDLE_MS,
  // 内外层同时取消会清空已经命中的范围，须在 HTTP 和客户端的截止时间前收回慢库。
  recallTimeoutMs = 5500,
}) {
  const store = automaticMemoryStore(file, tenantId, clock);
  const lifetime = new AbortController();
  const recallWork = new Map();
  let closing = false,
    pending,
    immediate,
    running = null,
    sessionWork = null;
  function identity(principal) {
    if (
      !principal ||
      principal.tenantId !== tenantId ||
      typeof principal.employeeId !== "string" ||
      !principal.employeeId
    )
      throw new AutomaticMemoryFault(401, "请先登录员工账号。");
    return principal.employeeId;
  }
  const sourceID = (row) =>
    createHash("sha256")
      .update(JSON.stringify([tenantId, row.employee, row.session, row.part]))
      .digest("hex");
  const shouldWrite = (principal) => principal?.writableScopes?.includes("personal");
  async function work() {
    const settings = store.config();
    if (!vaultFor || !worker) return;
    for (const row of store.chunks({
      record: settings.record,
      distill: settings.distill,
      now: clock(),
      idleMs,
    })) {
      if (closing) break;
      const principal = principalFor(row.employee);
      if (!shouldWrite(principal) || store.excluded(row.employee, row.session)) continue;
      const controller = new AbortController();
      sessionWork = { employee: row.employee, session: row.session, controller };
      const signal = AbortSignal.any([lifetime.signal, controller.signal]);
      const permitted = () =>
        !signal.aborted &&
        !store.excluded(row.employee, row.session) &&
        shouldWrite(principalFor(row.employee));
      try {
        const input = {
          vault: await vaultFor(principal),
          sessionID: sourceID(row),
          turns: store.turns(row),
          signal,
        };
        if (!permitted()) continue;
        if (settings.record && row.imported_version < row.version) {
          running = { employee: row.employee, operation: "record" };
          await worker.record(input);
          store.imported(row);
          row.imported_version = row.version;
        }
        // 写来源和模型调用之间重新检查：等待期间可能已收到停记通知。
        if (!permitted()) continue;
        if (
          settings.distill &&
          row.imported_version >= row.version &&
          row.distilled_version < row.version &&
          (row.sealed || clock() - row.updated >= idleMs)
        ) {
          // 只跳过已确认的提炼失败；记录失败仍保留原始数据继续重试。
          if (row.error === "distill-failed" && row.attempts >= MAX_DISTILL_ATTEMPTS) {
            store.skipped(row);
            continue;
          }
          running = { employee: row.employee, operation: "distill" };
          const completed = input.turns.filter((turn) => turn.outcome === "completed");
          // 提炼与整理统一使用管理台选择的记忆整理模型；未选择时跟随默认聊天模型。
          const current = store.config();
          const digest = completed.length
            ? await distill(completed, signal, current.maintenanceModelId, {
                disableThinking: current.maintenanceDisableThinking,
              })
            : { decisions: [], preferences: [], corrections: [], lessons: [] };
          if (!permitted()) continue;
          await worker.distill({ ...input, digest });
          if (!permitted()) continue;
          store.distilled(row);
        }
      } catch (error) {
        if (!closing && !store.excluded(row.employee, row.session))
          store.failed(
            row,
            error?.code === "MODEL_UNAVAILABLE"
              ? "model-unavailable"
              : running?.operation === "distill"
                ? "distill-failed"
                : "record-failed",
          );
      } finally {
        sessionWork = null;
        running = null;
      }
    }
    if (settings.maintain)
      for (const row of store.owners()) {
        if (closing) break;
        const principal = principalFor(row.employee);
        if (!shouldWrite(principal)) continue;
        try {
          running = { employee: row.employee, operation: "maintain" };
          const current = store.config();
          const result = await worker.maintain({
            vault: await vaultFor(principal),
            signal: lifetime.signal,
            maintenanceModelId: current.maintenanceModelId,
            disableThinking: current.maintenanceDisableThinking,
          });
          const report =
            result?.maintenance && typeof result.maintenance === "object"
              ? result.maintenance
              : result;
          const status = report?.status;
          // 有界批次尚有积压时只延期继续，不能把正常分页显示为整理失败或全部完成。
          if (
            status === "pending" ||
            (status === "retryable" &&
              Object.values(report).some((part) => part?.status === "pending"))
          ) {
            store.maintained(row.employee, 60000, "maintenance-pending");
            continue;
          }
          if (
            result?.retryable === true ||
            report?.retryable === true ||
            ["failed", "model-required", "not-configured"].includes(status)
          ) {
            const error = new Error("maintenance did not complete");
            error.code = `maintenance-${status || "retryable"}`;
            throw error;
          }
          store.maintained(row.employee, settings.intervalHours * 3600000);
        } catch (error) {
          const code = /^maintenance-(?:model-required|failed|not-configured|retryable)$/.test(
            error?.code || "",
          )
            ? error.code
            : "maintenance-failed";
          if (!closing) store.maintained(row.employee, 60000, code);
        } finally {
          running = null;
        }
      }
    if (!closing) store.prune();
  }
  function flush() {
    if (closing) return Promise.resolve();
    pending ??= work().finally(() => {
      pending = undefined;
    });
    return pending;
  }
  function schedule() {
    if (closing || immediate) return;
    immediate = setImmediate(() => {
      immediate = undefined;
      void flush().catch(() => {});
    });
    immediate.unref();
  }
  const timer = setInterval(() => {
    void flush().catch(() => {});
  }, TICK_MS);
  timer.unref();
  const capabilities = {
    recall: Boolean(memory),
    record: Boolean(vaultFor && worker),
    distill: Boolean(vaultFor && worker && distill),
    maintain: Boolean(vaultFor && worker),
  };
  return {
    settings: () => store.config(),
    capabilities,
    configure(value) {
      const result = store.configure(value);
      schedule();
      return result;
    },
    async recall(principal, value, signal) {
      const employee = identity(principal);
      validate(value, "recall");
      if (typeof value.query !== "string" || !value.query.trim() || [...value.query].length > 2048)
        throw new AutomaticMemoryFault(400, "记忆查询无效。");
      if (
        !store.config().recall ||
        !memory ||
        store.excluded(employee, value.sessionID) ||
        /#不记|#no[-_ ]?memory\b/i.test(value.query)
      )
        return { enabled: false, memories: [] };
      const recallKey = JSON.stringify([employee, value.sessionID]);
      const controller = new AbortController();
      const active = recallWork.get(recallKey) ?? new Set();
      active.add(controller);
      recallWork.set(recallKey, active);
      try {
        const timeout = AbortSignal.timeout(recallTimeoutMs);
        // 查询预算耗尽只停止尚未完成的检索。退出、隐私撤销与关闭服务仍应丢弃全部结果。
        const cancelled = () =>
          closing ||
          signal?.aborted ||
          controller.signal.aborted ||
          !store.config().recall ||
          store.excluded(employee, value.sessionID);
        const requestSignal = AbortSignal.any([
          lifetime.signal,
          controller.signal,
          timeout,
          ...(signal ? [signal] : []),
        ]);
        // 引擎共享的启动队列不能被单个查询取消。未响应取消的范围或日志写入也不能拖住其他命中。
        const stopped = new Promise((done) => {
          if (requestSignal.aborted) done(null);
          else requestSignal.addEventListener("abort", () => done(null), { once: true });
        });
        const withinBudget = (work) => Promise.race([work, stopped]);
        const canLogRecall =
          worker?.recordRecall &&
          vaultFor &&
          store.config().record &&
          shouldWrite(principal) &&
          shouldWrite(principalFor(employee));
        // 与三库并行解析个人库路径，避免召回结束后再串行等待目录准备。
        const vaultPromise = canLogRecall
          ? withinBudget(Promise.resolve().then(() => vaultFor(principal))).catch(() => null)
          : null;
        // 三个 bank 独立失败，不因缺失岗位或单个 bank 不可用清空其他有效召回。
        const hits = await Promise.all(
          ["personal", "role", "company"].map(async (scope) => {
            try {
              return await withinBudget(
                (memory.recallContext ?? memory.recall).call(
                  memory,
                  principal,
                  scope,
                  redactMemory(value.query),
                  requestSignal,
                ),
              );
            } catch {
              return null;
            }
          }),
        );
        let remaining = MAX_RECALL_CHARS;
        const memories = [];
        if (cancelled()) return { enabled: true, memories: [] };
        const personal = hits[0];
        if (
          personal &&
          !requestSignal.aborted &&
          vaultPromise &&
          store.config().record &&
          shouldWrite(principal) &&
          shouldWrite(principalFor(employee))
        ) {
          try {
            const vault = await vaultPromise;
            if (vault && !closing && !requestSignal.aborted && !store.excluded(employee, value.sessionID)) {
              await withinBudget(
                worker.recordRecall({
                  vault,
                  sessionID: value.sessionID,
                  turnID: value.turnID,
                  query: redactMemory(value.query),
                  refused: personal.refused === true,
                  ...(typeof personal.confidence === "string"
                    ? { confidence: personal.confidence.slice(0, 40) }
                    : {}),
                  ...(typeof personal.page === "string" &&
                  personal.page.endsWith(".md") &&
                  !/(?:^\/|\\|:|(?:^|\/)\.\.(?:\/|$))/.test(personal.page)
                    ? { page: personal.page.slice(0, 512) }
                    : {}),
                  signal: requestSignal,
                }),
              );
            }
          } catch {
            /* 查询记录不可用时保留正常召回；不写岗位或公司范围。 */
          }
        }
        if (cancelled()) return { enabled: true, memories: [] };
        for (const hit of hits) {
          if (!remaining || !hit || hit.refused || typeof hit.page !== "string" || !hit.page.trim())
            continue;
          const page = redactMemory(hit.page).slice(0, Math.min(512, remaining));
          remaining -= page.length;
          const how =
            typeof hit.how === "string"
              ? redactMemory(hit.how).slice(0, Math.min(500, remaining))
              : "";
          remaining -= how.length;
          const excerpt =
            typeof hit.excerpt === "string" ? redactMemory(hit.excerpt).slice(0, remaining) : "";
          remaining -= excerpt.length;
          memories.push({
            scope: hit.scope,
            page,
            ...(how ? { how } : {}),
            ...(excerpt ? { excerpt } : {}),
            ...(typeof hit.confidence === "string"
              ? { confidence: hit.confidence.slice(0, 40) }
              : {}),
          });
        }
        return { enabled: true, memories };
      } finally {
        controller.abort();
        active.delete(controller);
        if (!active.size) recallWork.delete(recallKey);
      }
    },
    record(principal, value) {
      const employee = identity(principal);
      validate(value, "record");
      if (
        typeof value.user !== "string" ||
        typeof value.assistant !== "string" ||
        [...value.user].length > 16000 ||
        [...value.assistant].length > 24000 ||
        !["completed", "cancelled", "failed"].includes(value.outcome)
      )
        throw new AutomaticMemoryFault(400, "会话记录格式无效或内容过长。");
      if (/#不记|#no[-_ ]?memory\b/i.test(value.user)) {
        store.exclude(employee, value.sessionID);
        for (const controller of recallWork.get(JSON.stringify([employee, value.sessionID])) ?? [])
          controller.abort();
        // 只终止当前员工该会话的提炼/worker，不影响其他会话或删除历史记录。
        if (sessionWork?.employee === employee && sessionWork.session === value.sessionID)
          sessionWork.controller.abort();
        return { accepted: false, reason: "private-session" };
      }
      if (closing || !store.config().record || !capabilities.record)
        return { accepted: false, reason: closing ? "closing" : "disabled" };
      if (!shouldWrite(principal)) throw new AutomaticMemoryFault(403, "个人记忆没有写入权限。");
      if (store.excluded(employee, value.sessionID))
        return { accepted: false, reason: "private-session" };
      const result = store.admit(employee, {
        ...value,
        user: redactMemory(value.user),
        assistant: redactMemory(value.assistant),
      });
      schedule();
      return result;
    },
    seal(principal, value) {
      const employee = identity(principal);
      validate(value, "seal");
      store.seal(employee, value.sessionID);
      schedule();
      return { accepted: true };
    },
    status(principal) {
      const employee = identity(principal);
      const { recall, record, distill, maintain, intervalHours } = store.config();
      return {
        enabled: Boolean(recall),
        settings: { recall, record, distill, maintain, intervalHours },
        capabilities,
        ...store.status(employee),
        running: running?.employee === employee ? running.operation : null,
      };
    },
    adminStatus() {
      const settings = store.config();
      return {
        enabled: Boolean(settings.recall),
        settings,
        capabilities,
        ...store.status(),
        running: running?.operation ?? null,
      };
    },
    runNow() {
      store.runNow();
      schedule();
      return { accepted: true };
    },
    flush,
    async close() {
      if (closing) return;
      closing = true;
      clearInterval(timer);
      clearImmediate(immediate);
      lifetime.abort();
      try {
        await pending;
      } finally {
        store.close();
      }
    },
  };
}
