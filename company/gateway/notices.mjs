import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";

const digest = (...values) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
const MAX_SAMPLES = 8;
const MAX_BACKGROUND = 2;

export function assignmentNotices({
  file,
  source,
  tenantId,
  tasks,
  feed,
  isEnabled,
  mode = "snapshot",
  polling: { backgroundIntervalMs = 60_000, tickMs = 5_000 } = {},
}) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=2000;
    CREATE TABLE IF NOT EXISTS assignment_sample (binding TEXT PRIMARY KEY, tasks TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS assignment_notice (id INTEGER PRIMARY KEY AUTOINCREMENT, binding TEXT NOT NULL, task INTEGER NOT NULL, UNIQUE(binding,task));
    CREATE TABLE IF NOT EXISTS assignment_watch (binding TEXT PRIMARY KEY, source TEXT NOT NULL, employee TEXT NOT NULL, due INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS assignment_watch_due ON assignment_watch(source,due,binding);
    CREATE TABLE IF NOT EXISTS assignment_event_cursor (binding TEXT PRIMARY KEY, cursor INTEGER NOT NULL);`);
  if (mode === "events") migrateNoticeQueue(db);
  const sample = db.prepare("SELECT tasks FROM assignment_sample WHERE binding=?");
  const save = db.prepare(
    "INSERT INTO assignment_sample VALUES(?,?) ON CONFLICT(binding) DO UPDATE SET tasks=excluded.tasks WHERE tasks<>excluded.tasks",
  );
  const enqueue = db.prepare("INSERT OR IGNORE INTO assignment_notice(binding,task) VALUES(?,?)");
  const eventCursor =
    mode === "events" && db.prepare("SELECT cursor FROM assignment_event_cursor WHERE binding=?");
  const saveCursor =
    mode === "events" &&
    db.prepare(
      "INSERT INTO assignment_event_cursor VALUES(?,?) ON CONFLICT(binding) DO UPDATE SET cursor=excluded.cursor",
    );
  const enqueueEvent =
    mode === "events" &&
    db.prepare("INSERT INTO assignment_notice(binding,task,event_sequence) VALUES(?,?,?)");
  const drop = db.prepare("DELETE FROM assignment_notice WHERE binding=? AND task=?");
  const pending = db.prepare(
    "SELECT id, task FROM assignment_notice WHERE binding=? ORDER BY id LIMIT 5",
  );
  const ack = db.prepare("DELETE FROM assignment_notice WHERE binding=? AND id=?");
  const watch = db.prepare(
    "INSERT INTO assignment_watch VALUES(?,?,?,?) ON CONFLICT(binding) DO UPDATE SET due=excluded.due",
  );
  const due = db.prepare(
    "SELECT binding,employee FROM assignment_watch WHERE source=? AND due<=? ORDER BY due,binding LIMIT ?",
  );
  const postpone = db.prepare("UPDATE assignment_watch SET due=? WHERE binding=?");
  const unwatch = db.prepare("DELETE FROM assignment_watch WHERE binding=?");
  const inFlight = new Map();
  const background = new Map();
  const lifetime = new AbortController();
  const bindingFor = (staff, account) => digest(source, staff.tenantId, staff.employeeId, account);
  const nextDue = () => Date.now() + backgroundIntervalMs;
  let closePromise;

  function admitSample() {
    lifetime.signal.throwIfAborted();
    if (!isEnabled()) throw new Error("ZenTao task channel is disabled");
  }

  async function refreshEvents(binding, staff, account) {
    const cursor = eventCursor.get(binding)?.cursor ?? null;
    const page = await feed.assignmentEvents(account, cursor, lifetime.signal);
    admitSample();
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const { taskId, sequence } of page.events) enqueueEvent.run(binding, taskId, sequence);
      saveCursor.run(binding, page.cursor);
      watch.run(
        binding,
        source,
        staff.employeeId,
        page.events.length === 100 ? Date.now() : nextDue(),
      );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  async function refreshSnapshot(binding, staff, account) {
    const now = await feed.assignedTaskIds(account, lifetime.signal);
    admitSample();
    db.exec("BEGIN IMMEDIATE");
    try {
      const prior = sample.get(binding)?.tasks;
      if (prior !== undefined) {
        const before = new Set(JSON.parse(prior));
        const current = new Set(now);
        for (const id of current) if (!before.has(id)) enqueue.run(binding, id);
        for (const id of before) if (!current.has(id)) drop.run(binding, id);
      }
      save.run(binding, JSON.stringify(now));
      watch.run(binding, source, staff.employeeId, nextDue());
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function sampleOnce(binding, staff, account) {
    admitSample();
    let job = inFlight.get(binding);
    if (!job) {
      if (inFlight.size >= MAX_SAMPLES) throw new Error("ZenTao assignment sampler saturated");
      const refresh = mode === "events" ? refreshEvents : refreshSnapshot;
      job = refresh(binding, staff, account).finally(() => inFlight.delete(binding));
      inFlight.set(binding, job);
    }
    return job;
  }

  async function sampleOffline(binding, employeeId) {
    const staff = { tenantId, employeeId };
    const employee = await tasks.noticeAccess(staff, lifetime.signal);
    admitSample();
    if (binding !== bindingFor(staff, employee.account)) {
      unwatch.run(binding);
      return;
    }
    await sampleOnce(binding, staff, employee.account);
  }

  function tick() {
    if (lifetime.signal.aborted || !isEnabled()) return;
    const capacity = Math.min(MAX_BACKGROUND - background.size, MAX_SAMPLES - inFlight.size);
    if (capacity <= 0) return;
    for (const { binding, employee } of due.all(source, Date.now(), MAX_BACKGROUND)) {
      if (background.has(binding) || inFlight.has(binding)) continue;
      // 出错后仍轮到其他员工，保留上次采样和未确认通知。
      postpone.run(nextDue(), binding);
      const job = sampleOffline(binding, employee)
        .catch(() => {})
        .finally(() => background.delete(binding));
      background.set(binding, job);
      if (background.size >= MAX_BACKGROUND || inFlight.size + background.size >= MAX_SAMPLES)
        break;
    }
  }

  const timer = setInterval(tick, tickMs);
  timer.unref();
  const stopBackground = () => clearInterval(timer);

  return {
    async list(staff, admit, signal) {
      const employee = await tasks.noticeAccess(staff, signal);
      const binding = bindingFor(staff, employee.account);
      admit();
      // 实时采样可能故障，已持久化的队列仍可用禅道 REST 逐项授权并投递。
      let queued = pending.all(binding);
      if (queued.length === 0) {
        await sampleOnce(binding, staff, employee.account);
        admit();
        queued = pending.all(binding);
      }
      const items = [];
      for (const row of queued) {
        const title = await employee.assignmentTitle(row.task);
        admit();
        if (title) items.push({ id: row.id, taskId: row.task, title: title.slice(0, 255) });
        else if (mode === "events") items.push({ id: row.id });
        else ack.run(binding, row.id);
      }
      return { items };
    },
    async ack(staff, id, admit, signal) {
      const employee = await tasks.noticeAccess(staff, signal);
      admit();
      ack.run(bindingFor(staff, employee.account), id);
    },
    stopBackground,
    close() {
      closePromise ??= (async () => {
        stopBackground();
        lifetime.abort();
        await Promise.allSettled([...background.values(), ...inFlight.values()]);
        db.close();
      })();
      return closePromise;
    },
  };
}

function migrateNoticeQueue(db) {
  if (
    db
      .prepare("PRAGMA table_info(assignment_notice)")
      .all()
      .some(({ name }) => name === "event_sequence")
  )
    return;
  db.exec(`BEGIN IMMEDIATE;
    ALTER TABLE assignment_notice RENAME TO assignment_notice_snapshot;
    CREATE TABLE assignment_notice (
      id INTEGER PRIMARY KEY AUTOINCREMENT, binding TEXT NOT NULL, task INTEGER NOT NULL,
      event_sequence INTEGER, UNIQUE(binding,event_sequence)
    );
    CREATE UNIQUE INDEX assignment_notice_snapshot_task ON assignment_notice(binding,task) WHERE event_sequence IS NULL;
    INSERT INTO assignment_notice(id,binding,task) SELECT id,binding,task FROM assignment_notice_snapshot;
    INSERT INTO sqlite_sequence(name,seq) SELECT 'assignment_notice',0
      WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name='assignment_notice');
    UPDATE sqlite_sequence SET seq=MAX(seq,COALESCE((SELECT seq FROM sqlite_sequence WHERE name='assignment_notice_snapshot'),0))
      WHERE name='assignment_notice';
    DROP TABLE assignment_notice_snapshot;
    COMMIT;`);
}
