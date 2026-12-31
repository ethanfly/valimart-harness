import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";

export class AutomaticMemoryFault extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export const AUTO_DEFAULTS = Object.freeze({
  recall: true,
  decision: true,
  record: true,
  distill: true,
  maintain: true,
  intervalHours: 24,
  maintenanceModelId: null,
  decisionModelId: null,
  decisionDisableThinking: true,
  maintenanceDisableThinking: false,
});
export function normalizeAutomaticSettings(value, previous = AUTO_DEFAULTS) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !Object.hasOwn(AUTO_DEFAULTS, key))
  )
    throw new AutomaticMemoryFault(400, "自动记忆设置无效。");
  const result = { ...previous, ...value };
  if (
    [
      "recall",
      "decision",
      "record",
      "distill",
      "maintain",
      "decisionDisableThinking",
      "maintenanceDisableThinking",
    ].some((key) => typeof result[key] !== "boolean") ||
    !Number.isInteger(result.intervalHours) ||
    result.intervalHours < 1 ||
    result.intervalHours > 168
  )
    throw new AutomaticMemoryFault(400, "请选择有效开关及 1 至 168 小时的整理间隔。");
  const { maintenanceModelId, decisionModelId } = result;
  if (
    maintenanceModelId !== null &&
    (typeof maintenanceModelId !== "string" || !maintenanceModelId.trim())
  )
    throw new AutomaticMemoryFault(400, "请选择有效的记忆整理模型。");
  if (decisionModelId !== null && (typeof decisionModelId !== "string" || !decisionModelId.trim()))
    throw new AutomaticMemoryFault(400, "请选择有效的检索判定模型。");
  return result;
}
export function redactMemory(text) {
  return text
    .replace(/\bBearer\s+[\w.+/=-]+/gi, "Bearer [已隐藏]")
    .replace(/\b(?:sk|ghp|github_pat|xoxb|xoxp)-[\w-]{10,}/g, "[凭据已隐藏]")
    .replace(
      /\b(?:authorization|api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|token|password|secret|密码|密钥)\s*["']?\s*[:=]\s*["']?[^\r\n,;]+/gi,
      "[凭据已隐藏]",
    )
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, "$1[凭据已隐藏]@");
}
const ID = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/;
export function requireMemoryIDs(value, turn = false) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !ID.test(value.sessionID ?? "") ||
    (turn && !ID.test(value.turnID ?? ""))
  )
    throw new AutomaticMemoryFault(400, "会话或轮次标识无效。");
}
export function automaticMemoryStore(file, tenantId, clock) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS auto_memory_settings(tenant TEXT PRIMARY KEY,payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS auto_memory_sessions(tenant TEXT,employee TEXT,session TEXT,ordinal INTEGER NOT NULL DEFAULT 0,excluded INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(tenant,employee,session));
    CREATE TABLE IF NOT EXISTS auto_memory_chunks(tenant TEXT,employee TEXT,session TEXT,part INTEGER,version INTEGER NOT NULL,imported_version INTEGER NOT NULL DEFAULT 0,distilled_version INTEGER NOT NULL DEFAULT 0,sealed INTEGER NOT NULL DEFAULT 0,updated INTEGER NOT NULL,retry_at INTEGER NOT NULL DEFAULT 0,attempts INTEGER NOT NULL DEFAULT 0,error TEXT,PRIMARY KEY(tenant,employee,session,part));
    CREATE TABLE IF NOT EXISTS auto_memory_turns(tenant TEXT,employee TEXT,session TEXT,turn TEXT,part INTEGER,ordinal INTEGER,user_text TEXT NOT NULL,assistant_text TEXT NOT NULL,outcome TEXT NOT NULL,created INTEGER NOT NULL,fingerprint TEXT NOT NULL,PRIMARY KEY(tenant,employee,session,turn));
    CREATE TABLE IF NOT EXISTS auto_memory_owners(tenant TEXT,employee TEXT,last_record INTEGER,last_distill INTEGER,last_maintenance INTEGER,next_maintenance INTEGER NOT NULL DEFAULT 0,error TEXT,PRIMARY KEY(tenant,employee));
    CREATE INDEX IF NOT EXISTS auto_memory_chunk_turns ON auto_memory_turns(tenant,employee,session,part,ordinal);`);
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  function transaction(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  const key = (row) => [tenantId, row.employee, row.session, row.part];
  const config = () =>
    normalizeAutomaticSettings(
      JSON.parse(
        one("SELECT payload FROM auto_memory_settings WHERE tenant=?", tenantId)?.payload ?? "{}",
      ),
    );
  return {
    config,
    configure(value) {
      return transaction(() => {
        const next = normalizeAutomaticSettings(value, config());
        run(
          "INSERT INTO auto_memory_settings VALUES(?,?) ON CONFLICT(tenant) DO UPDATE SET payload=excluded.payload",
          tenantId,
          JSON.stringify(next),
        );
        return next;
      });
    },
    excluded(employee, session) {
      return Boolean(
        one(
          "SELECT excluded FROM auto_memory_sessions WHERE tenant=? AND employee=? AND session=?",
          tenantId,
          employee,
          session,
        )?.excluded,
      );
    },
    exclude(employee, session) {
      run(
        "INSERT INTO auto_memory_sessions(tenant,employee,session,excluded) VALUES(?,?,?,1) ON CONFLICT(tenant,employee,session) DO UPDATE SET excluded=1",
        tenantId,
        employee,
        session,
      );
    },
    admit(employee, value) {
      return transaction(() => {
        const { sessionID, turnID, user, assistant, outcome } = value;
        const fingerprint = createHash("sha256")
          .update(JSON.stringify([user, assistant, outcome]))
          .digest("hex");
        const previous = one(
          "SELECT fingerprint FROM auto_memory_turns WHERE tenant=? AND employee=? AND session=? AND turn=?",
          tenantId,
          employee,
          sessionID,
          turnID,
        );
        if (previous) {
          if (previous.fingerprint !== fingerprint)
            throw new AutomaticMemoryFault(409, "该轮次已记录了不同内容。");
          return { accepted: true, duplicate: true };
        }
        if (
          one(
            "SELECT COUNT(*) AS n FROM auto_memory_turns WHERE tenant=? AND employee=?",
            tenantId,
            employee,
          ).n >= 10000
        )
          throw new AutomaticMemoryFault(429, "个人记忆待办空间已满，请先完成提炼与整理。");
        run(
          "INSERT INTO auto_memory_sessions(tenant,employee,session,ordinal) VALUES(?,?,?,1) ON CONFLICT(tenant,employee,session) DO UPDATE SET ordinal=ordinal+1",
          tenantId,
          employee,
          sessionID,
        );
        const ordinal = one(
          "SELECT ordinal FROM auto_memory_sessions WHERE tenant=? AND employee=? AND session=?",
          tenantId,
          employee,
          sessionID,
        ).ordinal;
        const part = Math.floor((ordinal - 1) / 40);
        run(
          "INSERT INTO auto_memory_turns VALUES(?,?,?,?,?,?,?,?,?,?,?)",
          tenantId,
          employee,
          sessionID,
          turnID,
          part,
          ordinal,
          user,
          assistant,
          outcome,
          clock(),
          fingerprint,
        );
        run(
          "INSERT INTO auto_memory_chunks(tenant,employee,session,part,version,updated) VALUES(?,?,?,?,1,?) ON CONFLICT(tenant,employee,session,part) DO UPDATE SET version=version+1,updated=excluded.updated,retry_at=0,attempts=0,error=NULL",
          tenantId,
          employee,
          sessionID,
          part,
          clock(),
        );
        run(
          "INSERT INTO auto_memory_owners(tenant,employee) VALUES(?,?) ON CONFLICT DO NOTHING",
          tenantId,
          employee,
        );
        return { accepted: true, duplicate: false };
      });
    },
    seal(employee, session) {
      run(
        "UPDATE auto_memory_chunks SET sealed=1,retry_at=0 WHERE tenant=? AND employee=? AND session=?",
        tenantId,
        employee,
        session,
      );
    },
    chunks({ record = true, distill = true, now = clock(), idleMs = 0 } = {}) {
      // 先按当前开关和可执行阶段筛选，再限量；未到空闲时间的块不能占用本轮记录/提炼配额。
      return all(
        `SELECT c.* FROM auto_memory_chunks c JOIN auto_memory_sessions s USING(tenant,employee,session)
        WHERE c.tenant=? AND s.excluded=0 AND c.retry_at<=?
          AND ((?=1 AND c.version>c.imported_version)
            OR (?=1 AND c.imported_version>=c.version AND c.distilled_version<c.version
              AND (c.sealed=1 OR c.updated<=?)))
        ORDER BY c.updated LIMIT 64`,
        tenantId,
        clock(),
        record ? 1 : 0,
        distill ? 1 : 0,
        now - idleMs,
      );
    },
    turns(row) {
      return all(
        "SELECT turn AS turnID,user_text AS user,assistant_text AS assistant,outcome,created AS createdAt FROM auto_memory_turns WHERE tenant=? AND employee=? AND session=? AND part=? ORDER BY ordinal",
        ...key(row),
      ).map((turn) => ({ ...turn, createdAt: new Date(turn.createdAt).toISOString() }));
    },
    imported(row) {
      run(
        "UPDATE auto_memory_chunks SET imported_version=?,attempts=0,error=NULL WHERE tenant=? AND employee=? AND session=? AND part=?",
        row.version,
        ...key(row),
      );
      run(
        "UPDATE auto_memory_owners SET last_record=?,error=NULL WHERE tenant=? AND employee=?",
        clock(),
        tenantId,
        row.employee,
      );
    },
    distilled(row) {
      run(
        "UPDATE auto_memory_chunks SET distilled_version=?,attempts=0,error=NULL WHERE tenant=? AND employee=? AND session=? AND part=?",
        row.version,
        ...key(row),
      );
      run(
        "UPDATE auto_memory_owners SET last_distill=?,error=NULL WHERE tenant=? AND employee=?",
        clock(),
        tenantId,
        row.employee,
      );
    },
    skipped(row) {
      // 保留 attempts 供排查；原始记录已在 imported_version 中写入 KRouter。
      run(
        "UPDATE auto_memory_chunks SET distilled_version=?,retry_at=0,error='distill-skipped' WHERE tenant=? AND employee=? AND session=? AND part=?",
        row.version,
        ...key(row),
      );
      // 失败块不再重试后，把仍是提炼失败的 owner 状态改成跳过提示；其他错误（例如维护失败）保持原样。
      run(
        "UPDATE auto_memory_owners SET error=CASE WHEN error='distill-failed' THEN 'distill-skipped' ELSE error END WHERE tenant=? AND employee=?",
        tenantId,
        row.employee,
      );
    },
    failed(row, code) {
      const attempts = row.attempts + 1;
      run(
        "UPDATE auto_memory_chunks SET retry_at=?,attempts=?,error=? WHERE tenant=? AND employee=? AND session=? AND part=?",
        clock() + Math.min(300000, 1000 * 2 ** Math.min(attempts, 8)),
        attempts,
        code,
        ...key(row),
      );
      run(
        "UPDATE auto_memory_owners SET error=? WHERE tenant=? AND employee=?",
        code,
        tenantId,
        row.employee,
      );
    },
    owners() {
      return all(
        "SELECT * FROM auto_memory_owners WHERE tenant=? AND next_maintenance<=? ORDER BY next_maintenance LIMIT 32",
        tenantId,
        clock(),
      );
    },
    maintained(employee, interval, error = null) {
      run(
        "UPDATE auto_memory_owners SET last_maintenance=CASE WHEN ? IS NULL THEN ? ELSE last_maintenance END,next_maintenance=?,error=? WHERE tenant=? AND employee=?",
        error,
        clock(),
        clock() + interval,
        error,
        tenantId,
        employee,
      );
    },
    runNow() {
      run("UPDATE auto_memory_chunks SET sealed=1,retry_at=0 WHERE tenant=?", tenantId);
      run("UPDATE auto_memory_owners SET next_maintenance=0 WHERE tenant=?", tenantId);
    },
    status(employee) {
      const args = employee ? [tenantId, employee] : [tenantId];
      const where = "tenant=?" + (employee ? " AND employee=?" : "");
      const countWhere = employee ? "c.tenant=? AND c.employee=?" : "c.tenant=?";
      const counts = one(
        `SELECT COALESCE(SUM(c.version>c.imported_version),0) AS pendingRecord,COALESCE(SUM(c.version>c.distilled_version),0) AS pendingDistill,COALESCE(SUM(c.error='distill-skipped'),0) AS skipped
        FROM auto_memory_chunks c JOIN auto_memory_sessions s USING(tenant,employee,session)
        WHERE ${countWhere} AND s.excluded=0`,
        ...args,
      );
      const dates = one(
        `SELECT MAX(last_record) AS lastRecord,MAX(last_distill) AS lastDistill,MAX(last_maintenance) AS lastMaintenance FROM auto_memory_owners WHERE ${where}`,
        ...args,
      );
      const chunkError = one(
        `SELECT c.error FROM auto_memory_chunks c JOIN auto_memory_sessions s USING(tenant,employee,session)
         WHERE ${countWhere} AND s.excluded=0 AND c.error IS NOT NULL AND c.error<>'distill-skipped' ORDER BY c.updated DESC LIMIT 1`,
        ...args,
      )?.error;
      const error =
        chunkError ??
        one(
          `SELECT error FROM auto_memory_owners WHERE ${where} AND error IS NOT NULL LIMIT 1`,
          ...args,
        )?.error ??
        null;
      return {
        ...counts,
        ...dates,
        turns: one(`SELECT COUNT(*) AS n FROM auto_memory_turns WHERE ${where}`, ...args).n,
        error,
      };
    },
    prune() {
      // 保留轮次作为幂等凭据和完整快照来源；KRouter vault 已有来源页，不需要删除本地轮次。
    },
    close: () => db.close(),
  };
}
