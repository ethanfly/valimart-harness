import { createHash } from "node:crypto";
import { connect, isIP } from "node:net";
import { TaskFault, ZenTaoBindingRequired, finishPayload, orderReviewers, selectReviewer, withSeconds } from "./zentao.mjs";

const taskFields = ["id", "parent", "name", "status", "type", "pri", "assignedTo", "deadline",
  "estStarted", "realStarted", "estimate", "consumed", "left", "desc", "deleted", "subStatus",
  "lastEditedDate", "lastEditedBy"];
const userFields = ["id", "account", "deleted", "locked", "realname"];
const pageSize = 20;
const activeStates = new Set(["wait", "doing", "pause"]);
const accountPattern = /^[\p{L}\p{N}_.@-]{1,30}$/u;
const fail = (status, message) => { throw new TaskFault(status, message); };
const quote = (name) => {
  if (!/^[a-z0-9_]{1,64}$/i.test(name)) throw new Error("Invalid ZenTao database identifier");
  return `\`${name}\``;
};

export function parseZenTaoDatabaseForm(form, previous) {
  const host = (form.get("dbHost") ?? "").trim();
  const port = Number(form.get("dbPort"));
  const database = (form.get("dbName") ?? "").trim();
  const prefix = (form.get("dbPrefix") ?? "").trim();
  const user = (form.get("dbUser") ?? "").trim();
  // 内网禅道可直接连接未启用 TLS 的旧数据库，地址类型不决定是否加密。
  const tls = form.get("dbTls") === "on";
  const ca = tls ? (form.get("dbCa") ?? "").trim() : "";
  const connection = { host, port, database, prefix, user, tls, ca };
  const sameConnection = previous && Object.keys(connection).every((key) => connection[key] === previous[key]);
  const secret = form.get("dbPassword") || (sameConnection && previous.password);
  if ((!isIP(host) && !/^(?=.{1,253}$)(?:[a-z0-9-]+\.)*[a-z0-9-]+$/i.test(host)) ||
      !Number.isInteger(port) || port < 1 || port > 65535 ||
      !/^[a-z0-9_]{1,64}$/i.test(database) || !/^[a-z0-9_]{0,40}$/i.test(prefix) ||
      !/^[\w.@-]{1,64}$/.test(user) || !secret || Buffer.byteLength(secret) > 1024 ||
      ca.length > 12000 || (ca && !/^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----$/.test(ca))) {
    fail(400, "请检查数据库连接、表前缀、口令和 CA 证书。");
  }
  const storedMappings = previous && ["host", "port", "database", "prefix"].every((key) => connection[key] === previous[key])
    ? previous.mappings.map(({ employeeId, account }) => `${employeeId}=${account}`).join("\n") : "";
  const mappings = parseMappings(form.get("dbMappings") ?? storedMappings);
  // 运维预置的 RSA 公钥只属于原数据库地址，管理员重存表单时应继续使用它。
  const serverPublicKey = previous?.host === host && previous.port === port ? previous.serverPublicKey : undefined;
  return { ...connection, password: secret, writable: form.get("dbWritable") === "on",
    finish: form.get("dbFinish") === "on", mappings, serverPublicKey };
}

function parseMappings(text) {
  const mappings = [];
  const employees = new Set(), accounts = new Set();
  for (const entry of text.split(/\r?\n/)) {
    if (!entry.trim()) continue;
    const parts = entry.split("=").map((value) => value.trim());
    const [employeeId, account] = parts;
    if (parts.length !== 2 || !/^[\p{L}\p{N}_.@-]{1,100}$/u.test(employeeId) ||
        !accountPattern.test(account) || /^(guest|closed|system|ditto)$/i.test(account) ||
        employees.has(employeeId) || accounts.has(account) || mappings.length === 100) {
      fail(400, "员工与禅道账号须一对一匹配，最多 100 组。");
    }
    employees.add(employeeId);
    accounts.add(account);
    mappings.push({ employeeId, account });
  }
  return mappings;
}

export function publicZenTaoDatabase(config) {
  if (!config) return null;
  const { host, port, database, prefix, user, tls, ca, writable, mappings } = config;
  return { host, port, database, prefix, user, tls, ca, writable, finish: config.finish === true,
    mappings: mappings.map(({ employeeId, account }) => `${employeeId}=${account}`).join("\n") };
}

async function withConnection(config, signal, run) {
  signal?.throwIfAborted();
  // 驱动通过 TLS servername 校验服务端身份，启用 TLS 时要求填写证书覆盖的主机名。
  if (config.tls && isIP(config.host)) fail(400, "数据库 TLS 连接需要与证书匹配的 DNS 主机名。");
  let connection;
  try {
    const { createConnection } = await import("mysql2/promise");
    signal?.throwIfAborted();
    connection = await createConnection({
      host: config.host, port: config.port, database: config.database, user: config.user,
      password: config.password, charset: "UTF8MB4_UNICODE_CI", connectTimeout: 4000,
      dateStrings: true, multipleStatements: false,
      stream: () => connect({ host: config.host, port: config.port, signal }),
      // 快速认证缓存失效后 MySQL 会要求完整认证，只使用运维从数据库主机取得的公钥。
      allowPublicKeyRetrieval: false,
      serverPublicKey: config.tls ? undefined : config.serverPublicKey,
      ...(config.tls ? { ssl: { rejectUnauthorized: true, verifyIdentity: true, ...(config.ca ? { ca: config.ca } : {}) } } : {}),
    });
  } catch (error) {
    if (error.code === "PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED")
      fail(502, "禅道数据库需要完整登录。请联系网关管理员配置数据库的 RSA 公钥。");
    if (error.code === "ER_BAD_DB_ERROR") fail(400, "禅道数据库不存在，请检查数据库名。");
    if (error.code === "ER_DBACCESS_DENIED_ERROR") fail(403, "数据库账号无权访问所填的禅道数据库。");
    fail(502, config.tls
      ? "无法连接禅道数据库。请核对主机、端口、账号、密码和 TLS 证书。"
      : "无法连接禅道数据库。请核对主机、端口、账号、密码和网络连通性。");
  }
  const abort = () => connection.destroy();
  signal?.addEventListener("abort", abort, { once: true });
  try {
    signal?.throwIfAborted();
    const query = async (sql, values = [], missingColumnAllowed = false) => {
      signal?.throwIfAborted();
      try {
        // 部分禅道数据库入口的预处理命令会超时，统一用驱动格式化参数后发送单条普通查询。
        const [result] = await connection.query({ sql, timeout: 4000 }, values);
        return result;
      } catch (error) {
        if (missingColumnAllowed && error.code === "ER_BAD_FIELD_ERROR") return null;
        if (error.code === "ER_COLUMNACCESS_DENIED_ERROR" || error.code === "ER_TABLEACCESS_DENIED_ERROR")
          fail(502, "禅道数据库账号缺少所需的表或列权限。");
        fail(502, "禅道数据库未能完成操作。写入结果不确定时请刷新核实。");
      }
    };
    return await run(query);
  } finally {
    signal?.removeEventListener("abort", abort);
    connection.destroy();
  }
}

// 旧版 deleted 是 ENUM('0','1')，必须与字符串比较，避免按枚举索引取值。
// locked 记录锁定开始时间；数据库没有禅道的解锁时长配置，等待原站清除锁定记录。
const activeUser = `u.deleted = '0' AND (u.locked IS NULL OR CAST(u.locked AS CHAR) = '0000-00-00 00:00:00')`;
const lookupAccount = `u.account = ? AND CAST(u.account AS BINARY) = CAST(? AS BINARY) AND ${activeUser}`;

export function zenTaoMappingRevision(config) {
  return createHash("sha256").update(JSON.stringify(publicZenTaoDatabase(config))).digest("hex");
}

export function parseZenTaoMappingForm(form, previous) {
  if (!previous || form.get("revision") !== zenTaoMappingRevision(previous))
    fail(409, "禅道接入已更新，请重新加载员工映射。");
  const entries = [...form].filter(([name, value]) => name.startsWith("mapping.") && value);
  if (entries.some(([name, value]) => /[=\r\n]/.test(name + value) || form.getAll(name).length !== 1))
    fail(400, "员工映射格式有误。");
  return { ...previous, mappings: parseMappings(entries.map(([name, value]) => `${name.slice(8)}=${value}`).join("\n")) };
}

export async function zenTaoMappingAccounts(config) {
  const user = quote(`${config.prefix}user`);
  return withConnection(config, AbortSignal.timeout(6500), async (query) => {
    const rows = await query(`SELECT u.account, u.realname FROM ${user} u WHERE ${activeUser} ORDER BY u.account`);
    return rows.filter(({ account }) => accountPattern.test(account) && !/^(guest|closed|system|ditto)$/i.test(account));
  });
}

export async function verifyZenTaoDatabase(config) {
  const { prefix } = config;
  return withConnection(config, AbortSignal.timeout(12000), async (query) => {
    const task = quote(`${prefix}task`), user = quote(`${prefix}user`);
    const columns = await query(`SHOW COLUMNS FROM ${task}`);
    const fields = new Set(columns.map(({ Field }) => Field));
    if (!taskFields.every((name) => fields.has(name))) fail(400, "禅道任务表缺少当前接入所需的字段。");
    const shape = {};
    for (const field of ["mode", "isParent", "isTpl", "vision"]) {
      // SHOW COLUMNS 会隐藏未授权列；额外探测区分列不存在和账号缺少权限。
      shape[field] = fields.has(field) || (await query(`SELECT ${quote(field)} FROM ${task} LIMIT 0`, [], true)) !== null;
    }
    await query(`SELECT ${userFields.map(quote).join(", ")} FROM ${user} LIMIT 0`);
    await query(`SELECT ${taskFields.map(quote).join(", ")} FROM ${task} LIMIT 0`);
    if (config.writable || config.finish) {
      const tables = await query("SHOW FULL TABLES");
      const hasTable = (name) => tables.some((row) => Object.values(row)[0] === `${prefix}${name}` && Object.values(row)[1] === "BASE TABLE");
      if (!hasTable("task") || !hasTable("user")) fail(400, "基础编辑要求使用禅道原始任务表和用户表。");
      shape.taskteam = hasTable("taskteam");
      shape.team = hasTable("team");
      if (!shape.team || (shape.vision && !shape.taskteam))
        fail(400, "基础编辑需要该版本团队任务表的读取权限。");
      const { joins, guards } = editScope(config, shape);
      if (config.finish) {
        const tables = ["task", "action", "history", "taskestimate"].map((name) => prefix + name);
        const engines = await query("SELECT ENGINE AS engine FROM information_schema.tables WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?)", [tables]);
        if (engines.length !== tables.length || !engines.every(({ engine }) => engine === engines[0].engine)
          || !["MyISAM", "InnoDB"].includes(engines[0].engine) || shape.vision || fields.has("execution"))
          fail(400, "完成任务需要同一存储引擎的旧版禅道任务、工时、操作与历史表。新版禅道请使用 REST 接入。");
        shape.finishEngine = engines[0].engine;
        await query(`SELECT project,story,fromBug,openedBy,assignedDate,finishedBy,finishedDate FROM ${task} LIMIT 0`);
        await query(`SELECT id,product FROM ${quote(prefix + "story")} LIMIT 0`);
        await query(`SELECT id,root,type,account FROM ${quote(prefix + "team")} LIMIT 0`);
        for (const [name, columns] of [
          ["taskestimate", "task,date,\`left\`,consumed,account,work"],
          ["action", "objectType,objectID,product,project,actor,action,date,comment,extra"],
          ["history", "action,field,old,new,diff"],
        ]) {
          const table = quote(prefix + name);
          await query(`EXPLAIN INSERT INTO ${table} (${columns}) SELECT ${columns} FROM ${table} WHERE FALSE`);
        }
        await query(`EXPLAIN UPDATE ${task} t JOIN ${user} u ON u.id = ? ${joins}
          SET t.status='done', t.assignedTo=u.account, t.assignedDate=NOW(), t.realStarted=NOW(),
            t.finishedBy=u.account, t.finishedDate=NOW(), t.consumed=0, t.\`left\`=0,
            t.lastEditedBy=u.account, t.lastEditedDate=NOW() WHERE t.id=? AND ${guards}`, [0, 0]);
      }
      if (config.writable) {
        // EXPLAIN 验证 SQL 和 UPDATE 权限，探测时不执行任何任务写入。
        await query(`EXPLAIN UPDATE ${task} t JOIN ${user} u ON u.id = ? ${joins}
          SET t.name = '', t.pri = 0, t.lastEditedBy = '', t.lastEditedDate = CURRENT_TIMESTAMP
          WHERE t.id = ? AND ${guards}`, [0, 0]);
      }
    }
    // 账号名称会复用。已配置的映射同时固定 user.id，防止删除重建后继承权限。
    const mapping = config.mappings;
    if (!mapping.length) return { ...config, shape };
    const candidates = await query(`SELECT u.id, u.account FROM ${user} u WHERE ${activeUser}
      AND u.account IN (${mapping.map(() => "?").join(", ")})`, mapping.map(({ account }) => account));
    const mappings = mapping.map(({ employeeId, account }) => {
      const matches = candidates.filter((row) => row.account === account);
      if (matches.length !== 1 || !positive(matches[0]?.id)) fail(400, "至少一个禅道映射账号不存在、重复或已停用。");
      return { employeeId, account, userId: Number(matches[0].id) };
    });
    return { ...config, shape, mappings };
  });
}

function editScope(config, shape) {
  const task = quote(`${config.prefix}task`);
  const joins = [`LEFT JOIN ${task} child ON child.parent = t.id AND child.deleted = '0'`];
  const guards = ["child.id IS NULL", "t.parent = 0", "t.subStatus = ''", "t.status IN ('wait','doing','pause')"];
  if (shape.mode) guards.push("t.mode = ''");
  if (shape.isParent) guards.push("t.isParent = 0");
  if (shape.team) {
    joins.push(`LEFT JOIN ${quote(`${config.prefix}team`)} tm ON tm.root = t.id AND tm.type = 'task'`);
    guards.push("tm.id IS NULL");
  }
  if (shape.taskteam) {
    joins.push(`LEFT JOIN ${quote(`${config.prefix}taskteam`)} tt ON tt.task = t.id`);
    guards.push("tt.id IS NULL");
  }
  return { joins: joins.join("\n"), guards: guards.join(" AND ") };
}

const positive = (value) => /^[1-9]\d{0,9}$/.test(String(value)) && Number(value) <= 0xffffffff;
const revision = (row) => createHash("sha256").update(JSON.stringify([
  row.id, row.assignedTo, row.name, row.pri, row.status, row.lastEditedDate, row.lastEditedBy,
  row.consumed, row.left, row.realStarted, row.project, row.story, row.openedBy,
])).digest("hex");

export function zenTaoDatabaseTasks({ config, nativePage, testers = () => [] }) {
  const { shape } = config;
  const task = quote(`${config.prefix}task`), user = quote(`${config.prefix}user`);
  const bindings = new Map(config.mappings.map((binding) => [binding.employeeId, binding]));
  const visible = `t.assignedTo = ? AND CAST(t.assignedTo AS BINARY) = CAST(? AS BINARY) AND t.deleted = '0'${shape.isTpl ? " AND t.isTpl = 0" : ""}${shape.vision ? " AND t.vision = 'rnd'" : ""}`;
  const visibleRead = `${visible} AND EXISTS (SELECT 1 FROM ${user} u WHERE u.id = ? AND ${lookupAccount})`;
  const finish = config.finish === true && ["MyISAM", "InnoDB"].includes(shape.finishEngine);
  const edit = config.writable || finish ? editScope(config, shape) : null;
  let inFlight = 0;
  async function asEmployee(staff, signal, run) {
    const binding = bindings.get(staff.employeeId);
    if (!binding) throw new ZenTaoBindingRequired(403, "请联系管理员为你的员工账号配置禅道映射。");
    if (inFlight >= 8) fail(429, "禅道数据库繁忙，请稍后重试。");
    inFlight += 1;
    try {
      return await withConnection(config, signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000), async (query) => {
        const found = await query(`SELECT u.realname FROM ${user} u WHERE u.id = ? AND ${lookupAccount}`, [binding.userId, binding.account, binding.account]);
        if (found.length !== 1) throw new ZenTaoBindingRequired(403, "禅道映射账号已变化，请联系管理员重新确认。");
        return run(query, binding, found[0].realname);
      });
    } finally {
      inFlight -= 1;
    }
  }
  const assignment = ({ account }) => [account, account];
  const readIdentity = (binding) => [...assignment(binding), binding.userId, ...assignment(binding)];
  async function detail(query, binding, id) {
    const fields = taskFields.filter((field) => field !== "desc").map((field) => `t.${quote(field)}`);
    const values = `SELECT ${fields.join(", ")}, LEFT(t.\`desc\`, 24000) AS description,
      ${finish ? "t.project,t.story,t.fromBug,t.openedBy,t.finishedBy,t.finishedDate,NOW() AS serverTime," : ""}
      ${edit ? `(${edit.guards})` : "0"} AS editable FROM ${task} t ${edit?.joins ?? ""}`;
    const [row] = await query(`${values} WHERE t.id = ? AND ${visibleRead} LIMIT 1`, [id, ...readIdentity(binding)]);
    if (!row) fail(404, "任务不存在或不可访问。");
    return row;
  }
  const canFinish = (row) => finish && row.editable && Number(row.fromBug) === 0 && positive(row.project);
  const team = quote(config.prefix + "team");
  async function reviewers(query, binding, row) {
    const mapped = testers().flatMap((person) => {
      const mapping = bindings.get(person.employeeId);
      return mapping ? [{ ...person, ...mapping }] : [];
    });
    if (!mapped.length) return [];
    const members = await query(`SELECT DISTINCT u.id, u.account FROM ${user} u
      JOIN ${team} tm ON tm.root=? AND tm.type='project' AND BINARY tm.account=BINARY u.account
      WHERE u.id IN (?) AND ${activeUser}`, [row.project, mapped.map((person) => person.userId)]);
    const valid = new Map(members.map((member) => [Number(member.id), member.account]));
    return orderReviewers(mapped.filter((person) => valid.get(person.userId) === person.account), row, binding.account);
  }
  async function complete(query, binding, id, expected, data, admit) {
    const row = await detail(query, binding, id);
    if (!canFinish(row)) fail(403, "仅可完成本人负责的普通独立任务。");
    if (revision(row) !== expected) fail(409, "任务已变更，请刷新后核实。");
    const choices = await reviewers(query, binding, row);
    const transactional = shape.finishEngine === "InnoDB";
    if (transactional) await query("START TRANSACTION");
    const target = selectReviewer(choices, data.assignedTo, testers);
    const consumed = Math.round((Number(row.consumed) + data.currentConsumed) * 100) / 100;
    if (!Number.isFinite(consumed) || consumed <= 0 || consumed >= 1000000) fail(400, "请核对任务累计工时。");
    // 旧表单只有分钟，未改开始时间时保留库中原秒。新版显式选择的秒（包括 00）必须原样写入。
    const started = row.realStarted?.slice(0, 16) === data.realStarted ? row.realStarted : withSeconds(data.realStarted);
    const finished = withSeconds(data.finishedDate);
    if (started > finished) fail(400, "完成时间不能早于实际开始时间。");
    const actor = binding.account;
    admit();
    const result = await query(`UPDATE ${task} t
      JOIN ${user} u ON u.id=? AND ${lookupAccount}
      JOIN ${user} qa ON qa.id=? AND ${lookupAccount.replaceAll("u.", "qa.")}
      JOIN ${team} projectTeam ON projectTeam.root=t.project AND projectTeam.type='project'
        AND BINARY projectTeam.account=BINARY qa.account
      ${edit.joins}
      SET t.status='done', t.assignedTo=qa.account, t.assignedDate=NOW(), t.finishedBy=u.account,
        t.finishedDate=?, t.realStarted=?, t.consumed=?, t.\`left\`=0, t.lastEditedBy=u.account, t.lastEditedDate=NOW()
      WHERE t.id=? AND ${visible} AND ${edit.guards} AND t.fromBug=0 AND t.project=? AND t.story=?
        AND t.status=? AND CAST(t.consumed AS CHAR)=? AND CAST(t.\`left\` AS CHAR)=?
        AND CAST(t.realStarted AS CHAR) <=> ? AND CAST(t.lastEditedDate AS CHAR) <=> ?
        AND BINARY t.lastEditedBy <=> BINARY ? AND BINARY t.name=BINARY ? AND t.pri <=> ? AND BINARY t.openedBy=BINARY ?`,
      [binding.userId, ...assignment(binding), target.userId, ...assignment(target), finished, started, consumed,
        id, ...assignment(binding), row.project, row.story, row.status, String(row.consumed), String(row.left),
        row.realStarted, row.lastEditedDate, row.lastEditedBy, row.name, row.pri, row.openedBy]);
    if (result.affectedRows !== 1) fail(409, "任务或测试人员已变化，请刷新后核实。");
    try {
      const [saved] = await query(`SELECT t.status,t.assignedTo,t.finishedBy,t.realStarted,t.finishedDate,
        t.consumed,t.\`left\`,s.product FROM ${task} t LEFT JOIN ${quote(config.prefix + "story")} s ON s.id=t.story
        WHERE t.id=? AND t.deleted='0'`, [id]);
      if (!saved || saved.status !== "done" || saved.assignedTo !== target.account || saved.finishedBy !== actor ||
        saved.finishedDate !== finished || saved.realStarted !== started || Number(saved.left) !== 0 ||
        Math.round(saved.consumed * 100) !== Math.round(consumed * 100)) fail(502, "无法确认完成和指派结果。");
      const comment = (data.comment ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
      if (data.currentConsumed > 0)
        await query(`INSERT INTO ${quote(config.prefix + "taskestimate")} (task,date,\`left\`,consumed,account,work)
          VALUES (?,DATE(?),0,?,?,?)`, [id, finished, data.currentConsumed, actor, comment]);
      const action = await query(`INSERT INTO ${quote(config.prefix + "action")}
        (objectType,objectID,product,project,actor,action,date,comment,extra)
        VALUES ('task',?,?,?,?,'finished',NOW(),?,'')`, [id, "," + (saved.product ?? 0) + ",", row.project, actor, comment]);
      const history = ["status", "assignedTo", "realStarted", "finishedBy", "finishedDate", "consumed", "left"]
        .filter((field) => String(row[field]) !== String(saved[field]))
        .map((field) => [action.insertId, field, String(row[field] ?? ""), String(saved[field]), ""]);
      await query(`INSERT INTO ${quote(config.prefix + "history")} (action,field,old,new,diff) VALUES ?`, [history]);
    } catch (error) {
      if (!transactional) fail(502, "任务已完成写入，但指派、工时或历史未全部确认，请联系管理员核实，勿重复完成。");
      throw error;
    }
    if (transactional) await query("COMMIT");
    return { status: "done", assignedTo: target.account };
  }
  return {
    async list(staff, page, signal) {
      if (!positive(page)) fail(400, "任务页码不正确。");
      return asEmployee(staff, signal, async (query, binding) => {
        const [{ total }] = await query(`SELECT COUNT(*) AS total FROM ${task} t WHERE ${visibleRead}`, readIdentity(binding));
        const tasks = await query(`SELECT t.id, t.name, t.status, t.deadline FROM ${task} t
          WHERE ${visibleRead} ORDER BY t.id DESC LIMIT ? OFFSET ?`, [...readIdentity(binding), pageSize, (Number(page) - 1) * pageSize]);
        return { page: Number(page), total: Number(total), limit: pageSize, tasks, supportsNativeList: Boolean(nativePage()), databaseMode: true };
      });
    },
    async get(staff, id, signal) {
      if (!positive(id)) fail(400, "任务编号不正确。");
      return asEmployee(staff, signal, async (query, binding, assigneeName) => {
        const row = await detail(query, binding, id);
        const actions = row.editable && config.writable ? ["edit"] : [];
        const choices = canFinish(row) ? await reviewers(query, binding, row) : undefined;
        if (choices?.length) actions.push("finish");
        return { ...row, assigneeName, nativeUrl: nativePage(id), databaseMode: true,
          reviewers: choices, actions, databaseRevision: revision(row) };
      });
    },
    async nativeTaskUrl(staff, id, signal) {
      const target = nativePage(id);
      if (!target) fail(404, "当前禅道配置没有原页地址。");
      if (id === undefined) await asEmployee(staff, signal, async () => {});
      else await this.get(staff, id, signal);
      return target;
    },
    async act(staff, id, action, form, admit, signal) {
      if (!positive(id)) fail(400, "任务编号不正确。");
      if (action === "finish") {
        if (!finish) fail(403, "网关未启用禅道任务完成权限，请联系管理员。");
        const expected = form.get("revision");
        if (form.getAll("revision").length !== 1 || !/^[a-f0-9]{64}$/.test(expected)) fail(400, "请先读取任务版本。");
        const fields = new URLSearchParams(form);
        fields.delete("revision");
        const data = finishPayload(fields);
        return asEmployee(staff, undefined, (query, binding) => complete(query, binding, id, expected, data, () => {
          signal?.throwIfAborted();
          admit();
        }));
      }
      if (!config.writable || action !== "edit") fail(403, "网关未开放此任务操作。");
      const name = form.get("name")?.trim();
      const priority = form.get("pri") ?? "";
      const expected = form.get("revision") ?? "";
      // 旧版原页会直接渲染任务名称，拒绝标记字符以保持纯文本编辑。
      if (!name || [...name].length > 255 || /[<>\p{Cc}]/u.test(name) || !/^[0-4]$/.test(priority) ||
          !/^[a-f0-9]{64}$/.test(expected) || form.size !== 3 ||
          [...form.keys()].some((key) => !["name", "pri", "revision"].includes(key) || form.getAll(key).length !== 1))
        fail(400, "请检查任务名称、优先级和编辑版本。");
      await asEmployee(staff, signal, async (query, binding) => {
        const row = await detail(query, binding, id);
        if (!row.editable || !activeStates.has(row.status)) fail(403, "此任务当前不能在数据库模式下编辑。");
        if (revision(row) !== expected) fail(409, "任务已变更，请刷新后重试。");
        admit();
        if (row.name === name && Number(row.pri) === Number(priority)) return;
        const result = await query(`UPDATE ${task} t JOIN ${user} u ON u.id = ? AND ${lookupAccount}
          ${edit.joins} SET t.name = ?, t.pri = ?, t.lastEditedBy = u.account, t.lastEditedDate = CURRENT_TIMESTAMP
          WHERE t.id = ? AND ${visible} AND ${edit.guards}
          AND CAST(t.name AS BINARY) = CAST(? AS BINARY) AND t.pri = ? AND t.status = ?
          AND CAST(t.lastEditedDate AS CHAR) <=> ? AND CAST(t.lastEditedBy AS BINARY) <=> CAST(? AS BINARY)`,
          [binding.userId, ...assignment(binding), name, Number(priority), id, ...assignment(binding),
            row.name, row.pri, row.status, row.lastEditedDate, row.lastEditedBy]);
        if (result.affectedRows !== 1) fail(409, "任务或账号已变更，请刷新后重试。");
        const saved = await detail(query, binding, id);
        if (saved.name !== name || Number(saved.pri) !== Number(priority)) fail(409, "任务保存后又发生变更，请刷新核实。");
      });
    },
  };
}
