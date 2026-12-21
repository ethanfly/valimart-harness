import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { DatabaseSync } from "node:sqlite";

const derive = promisify(scrypt);
const HEX_TOKEN = /^[a-f\d]{64}$/;
const LEGACY_SALT_PREFIX = "v1-scrypt:";
const scopes = new Set(["company", "role", "personal"]);
const digest = (value) => createHash("sha256").update(value).digest("hex");
// 管理台和员工端共用撤销机制，但同一个令牌不能跨入口使用。保留既有员工哈希以兼容升级。
const sessionDigest = (token, audience) => digest(audience === "admin" ? "admin:" + token : token);
const key = (password, salt, legacy = false) =>
  derive(password, salt, 32, { N: legacy ? 16384 : 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
const idOk = (v) => typeof v === "string" && /^[\p{L}\p{N}_.@-]{1,100}$/u.test(v);
const profileOk = (roleId, displayName) =>
  idOk(roleId) && typeof displayName === "string" && !!displayName.trim() && displayName.length <= 120;
const credentialOk = (value) =>
  typeof value === "string" && value.length >= 12 && Buffer.byteLength(value) <= 512;
const profileRevision = (role, name) => digest(JSON.stringify([role, name]));
async function newCredential(value) {
  const salt = randomBytes(16).toString("hex");
  return { salt, hash: (await key(value, salt)).toString("hex") };
}
export const SESSION_SECONDS = 8 * 3600;
export const EMPLOYEE_SESSION_SECONDS = 24 * 3600;
export class LoginBusy extends Error {}

// Directory and revocation state have one owner. Only hashes survive on disk.
export function employeeDirectory(path, tenantId, clock = Date.now) {
  if (!idOk(tenantId)) throw new Error("Invalid tenantId");
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=2000;
    CREATE TABLE IF NOT EXISTS employees(tenant TEXT NOT NULL,employee TEXT NOT NULL,role TEXT NOT NULL,name TEXT NOT NULL,permissions TEXT NOT NULL,salt TEXT NOT NULL,hash TEXT NOT NULL,PRIMARY KEY(tenant,employee));
    CREATE TABLE IF NOT EXISTS task_channels(tenant TEXT PRIMARY KEY, channel TEXT NOT NULL CHECK(channel IN ('off','zentao')));
    CREATE TABLE IF NOT EXISTS deleted_employees(tenant TEXT NOT NULL, employee TEXT NOT NULL, PRIMARY KEY(tenant,employee));
    CREATE TABLE IF NOT EXISTS portal_tools_config(tenant TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS zentao_config(tenant TEXT PRIMARY KEY, base TEXT NOT NULL, webRequestType TEXT NOT NULL CHECK(webRequestType IN ('PATH_INFO','GET')));
    CREATE TABLE IF NOT EXISTS zentao_database_config(tenant TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS share_config(tenant TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS admin_setup (tenant TEXT PRIMARY KEY, step TEXT NOT NULL CHECK(step IN ('review','complete')));
    CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY,tenant TEXT NOT NULL,employee TEXT NOT NULL,expires INTEGER NOT NULL,FOREIGN KEY(tenant,employee) REFERENCES employees(tenant,employee) ON DELETE CASCADE);
    CREATE INDEX IF NOT EXISTS session_owner ON sessions(tenant,employee); CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires);`);
  const getChannel = db.prepare("SELECT channel FROM task_channels WHERE tenant=?");
  const putChannel = db.prepare(
    "INSERT INTO task_channels VALUES(?,?) ON CONFLICT(tenant) DO UPDATE SET channel=excluded.channel",
  );
  const getZentao = db.prepare("SELECT base,webRequestType FROM zentao_config WHERE tenant=?");
  const putZentao = db.prepare(
    "INSERT INTO zentao_config VALUES(?,?,?) ON CONFLICT(tenant) DO UPDATE SET base=excluded.base,webRequestType=excluded.webRequestType",
  );
  const clearZentao = db.prepare("DELETE FROM zentao_config WHERE tenant=?");
  const getZentaoDatabase = db.prepare("SELECT payload FROM zentao_database_config WHERE tenant=?");
  const putZentaoDatabase = db.prepare(
    "INSERT INTO zentao_database_config VALUES(?,?) ON CONFLICT(tenant) DO UPDATE SET payload=excluded.payload",
  );
  const clearZentaoDatabase = db.prepare("DELETE FROM zentao_database_config WHERE tenant=?");
  const getShareConfig = db.prepare("SELECT payload FROM share_config WHERE tenant=?");
  const putShareConfig = db.prepare(
    "INSERT INTO share_config VALUES(?,?) ON CONFLICT(tenant) DO UPDATE SET payload=excluded.payload",
  );
  const anyEmployee = db.prepare("SELECT 1 FROM employees WHERE tenant=? LIMIT 1");
  const listEmployees = db.prepare(
    "SELECT employee AS employeeId,role AS roleId,name AS displayName FROM employees WHERE tenant=? AND employee>? ORDER BY employee LIMIT 51",
  );
  const memoryRevision = db.prepare(
    "SELECT total_changes() AS local, data_version AS external FROM pragma_data_version",
  );
  const testers = db.prepare(
    "SELECT tenant AS tenantId, employee AS employeeId, name AS displayName FROM employees WHERE tenant=? AND role='测试' ORDER BY employee",
  );
  const memoryMembers = db.prepare(
    "SELECT tenant AS tenantId, employee AS employeeId, role AS roleId FROM employees WHERE tenant=? ORDER BY employee",
  );
  const getStep = db.prepare("SELECT step FROM admin_setup WHERE tenant=?");
  const saveStep = db.prepare(
    "INSERT INTO admin_setup VALUES (?,?) ON CONFLICT(tenant) DO UPDATE SET step=excluded.step WHERE admin_setup.step!='complete'",
  );
  const find = db.prepare("SELECT * FROM employees WHERE tenant=? AND employee=?");
  const deleted = db.prepare("SELECT 1 FROM deleted_employees WHERE tenant=? AND employee=?");
  const markDeleted = db.prepare("INSERT INTO deleted_employees VALUES(?,?)");
  const deleteEmployee = db.prepare("DELETE FROM employees WHERE tenant=? AND employee=?");
  const getTools = db.prepare("SELECT payload FROM portal_tools_config WHERE tenant=?");
  const putTools = db.prepare("INSERT INTO portal_tools_config VALUES(?,?) ON CONFLICT(tenant) DO UPDATE SET payload=excluded.payload");
  const removeSessions = db.prepare("DELETE FROM sessions WHERE tenant=? AND employee=?");
  const updateProfile = db.prepare("UPDATE employees SET role=?,name=? WHERE tenant=? AND employee=?");
  const resetCredential = db.prepare("UPDATE employees SET salt=?,hash=? WHERE tenant=? AND employee=?");
  const put = db.prepare(
    "INSERT INTO employees VALUES(?,?,?,?,?,?,?) ON CONFLICT(tenant,employee) DO UPDATE SET role=excluded.role,name=excluded.name,permissions=excluded.permissions,salt=excluded.salt,hash=excluded.hash",
  );
  const upgradeCredential = db.prepare(
    "UPDATE employees SET salt=?,hash=? WHERE tenant=? AND employee=? AND salt=? AND hash=?",
  );
  const createSession = db.prepare(
    "INSERT INTO sessions SELECT ?,tenant,employee,? FROM employees WHERE tenant=? AND employee=? AND salt=? AND hash=?",
  );
  const findSession = db.prepare(
    "SELECT e.tenant,e.employee,e.role,e.name,e.permissions,s.expires FROM sessions s JOIN employees e USING(tenant,employee) WHERE s.hash=? AND s.tenant=? AND s.expires>?",
  );
  const extendSession = db.prepare(
    "UPDATE sessions SET expires=? WHERE hash=? AND tenant=? AND expires>? AND expires<?",
  );
  const removeSession = db.prepare("DELETE FROM sessions WHERE hash=? AND tenant=?");
  const sweep = db.prepare("DELETE FROM sessions WHERE expires<=?");
  const attempts = new Map();
  let pending = 0;
  let nextSweep = 0;
  const dummySalt = randomBytes(16).toString("hex");
  function writeTransaction(apply) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = apply();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  function logout(token, audience = "employee") {
    if (typeof token === "string" && HEX_TOKEN.test(token))
      removeSession.run(sessionDigest(token, audience), tenantId);
  }
  function findActiveSession(token, audience = "employee") {
    if (typeof token !== "string" || !HEX_TOKEN.test(token)) return null;
    return findSession.get(sessionDigest(token, audience), tenantId, clock());
  }
  return {
    get db() {
      return db;
    },
    taskChannel() {
      return getChannel.get(tenantId)?.channel ?? "off";
    },
    zentaoConfig() {
      return getZentao.get(tenantId) ?? null;
    },
    saveZentaoConfig(config) {
      if (config === null) {
        clearZentao.run(tenantId);
        return;
      }
      putZentao.run(tenantId, config.base, config.webRequestType);
    },
    zentaoDatabaseConfig() {
      const row = getZentaoDatabase.get(tenantId);
      return row ? JSON.parse(row.payload) : null;
    },
    saveZentaoDatabaseConfig(config) {
      if (config) putZentaoDatabase.run(tenantId, JSON.stringify(config));
      else clearZentaoDatabase.run(tenantId);
    },
    shareConfig() {
      const row = getShareConfig.get(tenantId);
      return row ? JSON.parse(row.payload) : null;
    },
    saveShareConfig(payload) {
      putShareConfig.run(tenantId, JSON.stringify(payload));
    },
    setTaskChannel(channel) {
      if (channel !== "off" && channel !== "zentao") throw new Error("Invalid task channel");
      putChannel.run(tenantId, channel);
    },
    hasEmployees() {
      return Boolean(anyEmployee.get(tenantId));
    },
    // 后台已接收的个人记忆工作重新读取当前权限，不持久化或复用员工会话令牌。
    employee(employeeId) {
      const row = find.get(tenantId, employeeId);
      return row
        ? {
            tenantId: row.tenant,
            employeeId: row.employee,
            roleId: row.role,
            displayName: row.name,
            writableScopes: JSON.parse(row.permissions),
          }
        : null;
    },
    hasEmployee(employeeId) {
      return Boolean(find.get(tenantId, employeeId));
    },
    listEmployees(after = "") {
      return listEmployees.all(tenantId, after);
    },
    testers() {
      return testers.all(tenantId);
    },
    memoryMembersSince(previous) {
      // data_version 只随其他连接（如 CLI）提交变化，必须同时观察当前连接的管理台写入。
      // 两项均未变时，三路召回和后台维护无需再逐人查询员工表。
      const { local, external } = memoryRevision.get();
      const revision = `${local}:${external}`;
      return previous === revision ? null : { revision, members: memoryMembers.all(tenantId) };
    },
    profile(employeeId) {
      const row = idOk(employeeId) ? find.get(tenantId, employeeId) : undefined;
      if (!row) return null;
      return { employeeId, roleId: row.role, displayName: row.name, revision: profileRevision(row.role, row.name) };
    },
    portalToolsConfig() {
      const row = getTools.get(tenantId);
      return row ? JSON.parse(row.payload) : null;
    },
    savePortalToolsConfig(value) {
      putTools.run(tenantId, JSON.stringify(value));
    },
    deleteEmployee(employeeId, administrator, confirmation, admitted) {
      if (!idOk(employeeId) || confirmation !== employeeId) return "invalid";
      if (employeeId === administrator) return "protected";
      return writeTransaction(() => {
        if (!admitted()) return "unauthorized";
        if (deleteEmployee.run(tenantId, employeeId).changes !== 1)
          return deleted.get(tenantId, employeeId) ? "saved" : "missing";
        // 外键同事务撤销登录。保留身份占位，防止同名新员工继承原个人库。
        markDeleted.run(tenantId, employeeId);
        attempts.delete(employeeId);
        return "saved";
      });
    },
    updateProfile(employeeId, { roleId, displayName, revision }, admitted) {
      if (!idOk(employeeId) || !profileOk(roleId, displayName) || !HEX_TOKEN.test(revision ?? ""))
        return "invalid";
      return writeTransaction(() => {
        if (!admitted()) return "unauthorized";
        const row = find.get(tenantId, employeeId);
        if (!row) return "missing";
        if (profileRevision(row.role, row.name) !== revision) return "conflict";
        updateProfile.run(roleId, displayName.trim(), tenantId, employeeId);
        return "saved";
      });
    },
    async resetPassword(employeeId, value, admitted) {
      if (!idOk(employeeId) || !credentialOk(value)) return "invalid";
      if (!admitted()) return "unauthorized";
      if (!find.get(tenantId, employeeId)) return "missing";
      const { salt, hash } = await newCredential(value);
      return writeTransaction(() => {
        if (!admitted()) return "unauthorized";
        if (resetCredential.run(salt, hash, tenantId, employeeId).changes !== 1) return "missing";
        removeSessions.run(tenantId, employeeId);
        attempts.delete(employeeId);
        return "saved";
      });
    },
    setupStep() {
      return getStep.get(tenantId)?.step ?? "services";
    },
    setSetupStep(step) {
      saveStep.run(tenantId, step);
    },
    writeTransaction,
    setupEndpointStore() {
      // 注册表完成旧表迁移后再引用它。删除端点也会解除向导对该行的所有权。
      db.exec(`CREATE TABLE IF NOT EXISTS admin_setup_endpoints (
        tenant TEXT PRIMARY KEY, endpoint TEXT NOT NULL, address TEXT NOT NULL,
        FOREIGN KEY(tenant,endpoint) REFERENCES model_endpoints(tenant,endpoint) ON DELETE CASCADE)`);
      const get = db.prepare("SELECT endpoint,address FROM admin_setup_endpoints WHERE tenant=?");
      const put =
        db.prepare(`INSERT INTO admin_setup_endpoints (tenant,endpoint,address) VALUES (?,?,?)
        ON CONFLICT(tenant) DO UPDATE SET endpoint=excluded.endpoint,address=excluded.address`);
      const clear = db.prepare("DELETE FROM admin_setup_endpoints WHERE tenant=?");
      return {
        get: () => get.get(tenantId),
        set: (endpoint, address) => put.run(tenantId, endpoint, address),
        clear: () => clear.run(tenantId),
      };
    },
    async provision(
      { employeeId, roleId, displayName, password, writableScopes = ["personal"] },
      { firstOnly = false, createOnly = false, admitted = () => true } = {},
    ) {
      if (
        !idOk(employeeId) ||
        !profileOk(roleId, displayName) ||
        !credentialOk(password) ||
        !Array.isArray(writableScopes) ||
        writableScopes.some((s) => !scopes.has(s))
      )
        throw new Error("Invalid employee record");
      const { salt, hash } = await newCredential(password);
      return writeTransaction(() => {
        // 口令推导期间管理员可能已从其他进程建号，首个账号必须在写事务内再次检查。
        if (
          !admitted() ||
          deleted.get(tenantId, employeeId) ||
          (firstOnly && anyEmployee.get(tenantId)) ||
          (createOnly && find.get(tenantId, employeeId))
        )
          return false;
        put.run(
          tenantId,
          employeeId,
          roleId,
          displayName.trim(),
          JSON.stringify([...new Set(writableScopes)]),
          salt,
          hash,
        );
        removeSessions.run(tenantId, employeeId);
        return true;
      });
    },
    async login(employee, password, audience = "employee", previousToken) {
      if (
        !idOk(employee) ||
        typeof password !== "string" ||
        !password ||
        Buffer.byteLength(password) > 512
      )
        return null;
      const now = clock();
      if (now >= nextSweep) {
        sweep.run(now);
        for (const [k, v] of attempts) if (v.until <= now) attempts.delete(k);
        nextSweep = now + 60000;
      }
      const bucket = attempts.get(employee);
      if (
        pending >= 4 ||
        (bucket?.until > now && bucket.count >= 8) ||
        (!bucket && attempts.size >= 4096)
      )
        throw new LoginBusy();
      const count = bucket?.until > now ? bucket : { count: 0, until: now + 60000 };
      attempts.set(employee, count);
      count.count++;
      pending++;
      try {
        const row = find.get(tenantId, employee);
        const storedSalt = row?.salt ?? dummySalt;
        const legacy = storedSalt.startsWith(LEGACY_SALT_PREFIX);
        const salt = legacy ? storedSalt.slice(LEGACY_SALT_PREFIX.length) : storedSalt;
        const actual = await key(password, salt, legacy);
        if (!timingSafeEqual(actual, row ? Buffer.from(row.hash, "hex") : Buffer.alloc(32)) || !row)
          return null;
        // 1.0 的 scrypt 成本不同。保留原随机盐使并发登录派生相同结果，条件写入防止覆盖刚重置的口令。
        const hash = legacy ? (await key(password, salt)).toString("hex") : row.hash;
        const session = randomBytes(32).toString("hex");
        // 员工初始有效期须与员工入口的 Cookie 同步，后续由有效活动独立续期。
        const sessionSeconds = audience === "admin" ? SESSION_SECONDS : EMPLOYEE_SESSION_SECONDS;
        const authenticated = writeTransaction(() => {
          if (legacy) upgradeCredential.run(salt, hash, tenantId, employee, storedSalt, row.hash);
          const created = createSession.run(
            sessionDigest(session, audience),
            clock() + sessionSeconds * 1000,
            tenantId,
            employee,
            salt,
            hash,
          );
          if (created.changes !== 1) return false;
          // 新令牌和原浏览器同一登录入口的令牌在同一事务内轮换。
          logout(previousToken, audience);
          return true;
        });
        if (!authenticated) return null;
        attempts.delete(employee);
        return session;
      } finally {
        pending--;
      }
    },
    session(token, audience = "employee") {
      const row = findActiveSession(token, audience);
      return row
        ? {
            tenantId: row.tenant,
            roleId: row.role,
            employeeId: row.employee,
            displayName: row.name,
            writableScopes: JSON.parse(row.permissions),
          }
        : null;
    },
    renewEmployeeSession(token) {
      if (typeof token !== "string" || !HEX_TOKEN.test(token)) return false;
      const now = clock();
      const expires = Math.floor(now / 1000) * 1000 + EMPLOYEE_SESSION_SECONDS * 1000;
      // 续期只能延长当前仍有效的员工记录，不能复活已撤销或到期的凭据。
      return extendSession.run(expires, sessionDigest(token, "employee"), tenantId, now, expires)
        .changes === 1;
    },
    employeeSessionExpiration(token) {
      return findActiveSession(token)?.expires;
    },
    logout,
    close() {
      db.close();
    },
  };
}
