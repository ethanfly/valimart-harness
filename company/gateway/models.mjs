import { createHash } from "node:crypto";
import { normalizeModelOptions } from "./model-options.mjs";

export const MODEL_PROTOCOLS = new Set(["chat-completions", "responses", "messages", "images"]);
export const MODEL_PROTOCOL_BY_PATH = new Map([
  ["/v1/chat/completions", "chat-completions"],
  ["/v1/responses", "responses"],
  ["/v1/messages", "messages"],
  ["/v1/images/generations", "images"],
]);
const MAX_ENDPOINTS = 32;
const ALIAS_PREFIX = "vm-";

export function endpointRoot(value) {
  const url = typeof value === "string" && value.length <= 512 ? URL.parse(value) : null;
  if (
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    !/^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]*$/.test(url.pathname) ||
    url.search ||
    url.hash
  ) {
    throw new Error("Expected an HTTP or HTTPS model endpoint");
  }
  // 生图服务常给出完整调用地址，先移除已知路由再规范成服务根地址。
  return url.origin + url.pathname.replace(/\/+$/, "").replace(/\/v1(?:\/images\/generations)?$/, "");
}

function createTables(db) {
  const endpoints = `CREATE TABLE IF NOT EXISTS model_endpoints (
    tenant TEXT NOT NULL, endpoint TEXT NOT NULL, protocols TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    api_key TEXT NOT NULL DEFAULT '', headers TEXT NOT NULL DEFAULT '{}', models TEXT NOT NULL DEFAULT 'null',
    model_options TEXT NOT NULL DEFAULT '{}', revision TEXT NOT NULL DEFAULT '', supports_websocket INTEGER,
    PRIMARY KEY (tenant, endpoint)
  );`;
  db.exec("BEGIN IMMEDIATE");
  try {
    // 端点密钥/请求头/显式模型随 ZCode 原版式接入入库（specs/huilima/model-endpoints.md）。
    // key_file 版旧表改名后重建迁移；只含 endpoint/protocols/enabled 的老表按列补 api_key/headers/models。
    const before = db
      .prepare("PRAGMA table_info(model_endpoints)")
      .all()
      .map((c) => c.name);
    const legacy = before.includes("key_file");
    if (legacy) db.exec("ALTER TABLE model_endpoints RENAME TO legacy_model_endpoints");
    db.exec(endpoints);
    if (legacy) {
      db.exec(`INSERT INTO model_endpoints (tenant, endpoint, protocols, enabled) SELECT tenant, endpoint, protocols, enabled FROM legacy_model_endpoints;
        DROP TABLE legacy_model_endpoints;`);
    } else {
      // CREATE IF NOT EXISTS 对已存在的老表不改结构；新装的表已含全部列，无需也不允许重复 ADD。
      const existing = db
        .prepare("PRAGMA table_info(model_endpoints)")
        .all()
        .map((c) => c.name);
      if (!existing.includes("supports_websocket")) {
        db.exec(`ALTER TABLE model_endpoints ADD COLUMN supports_websocket INTEGER;
          DROP TRIGGER IF EXISTS model_endpoints_revision_update;`);
      }
      for (const [name, ddl] of [
        ["revision", "ALTER TABLE model_endpoints ADD COLUMN revision TEXT NOT NULL DEFAULT ''"],
        ["api_key", "ALTER TABLE model_endpoints ADD COLUMN api_key TEXT NOT NULL DEFAULT ''"],
        ["headers", "ALTER TABLE model_endpoints ADD COLUMN headers TEXT NOT NULL DEFAULT '{}'"],
        ["models", "ALTER TABLE model_endpoints ADD COLUMN models TEXT NOT NULL DEFAULT 'null'"],
        [
          "model_options",
          "ALTER TABLE model_endpoints ADD COLUMN model_options TEXT NOT NULL DEFAULT '{}'",
        ],
      ])
        if (!existing.includes(name)) db.exec(ddl);
    }
    // 数据库触发器为每次插入/字段写入产生新代际，跨 registry/连接也能识别完全相同的删除重建。
    // revision 自身的更新不再次触发更新器，兼容 recursive_triggers。旧行补齐后读取投影保持不变。
    db.exec(`UPDATE model_endpoints SET revision=lower(hex(randomblob(16))) WHERE revision='';
    CREATE TRIGGER IF NOT EXISTS model_endpoints_revision_insert AFTER INSERT ON model_endpoints
    BEGIN
      UPDATE model_endpoints SET revision=lower(hex(randomblob(16))) WHERE tenant=NEW.tenant AND endpoint=NEW.endpoint;
    END;
    CREATE TRIGGER IF NOT EXISTS model_endpoints_revision_update
    AFTER UPDATE OF tenant,endpoint,protocols,enabled,api_key,headers,models,model_options,supports_websocket ON model_endpoints
    BEGIN
      UPDATE model_endpoints SET revision=lower(hex(randomblob(16))) WHERE tenant=NEW.tenant AND endpoint=NEW.endpoint;
    END;
    CREATE TABLE IF NOT EXISTS model_endpoint_imports (
      tenant TEXT NOT NULL, endpoint TEXT NOT NULL, PRIMARY KEY (tenant, endpoint)
    );
    CREATE TABLE IF NOT EXISTS model_identities (
      tenant TEXT NOT NULL, endpoint TEXT NOT NULL, upstream_id TEXT NOT NULL, public_id TEXT NOT NULL,
      PRIMARY KEY (tenant, endpoint, upstream_id), UNIQUE (tenant, public_id)
    );
    COMMIT;`);
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function modelRegistry(db, tenantId) {
  createTables(db);
  const put =
    db.prepare(`INSERT INTO model_endpoints (tenant,endpoint,protocols,api_key,headers,models,model_options,supports_websocket) VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(tenant,endpoint) DO UPDATE SET protocols=excluded.protocols,api_key=excluded.api_key,headers=excluded.headers,models=excluded.models,model_options=excluded.model_options,supports_websocket=excluded.supports_websocket`);
  const remove = db.prepare("DELETE FROM model_endpoints WHERE tenant=? AND endpoint=?");
  const setEnabled = db.prepare(
    "UPDATE model_endpoints SET enabled=? WHERE tenant=? AND endpoint=?",
  );
  const fields = "endpoint,protocols,enabled,api_key,headers,models,model_options,supports_websocket";
  const list = db.prepare(`SELECT ${fields} FROM model_endpoints WHERE tenant=? ORDER BY endpoint`);
  const snapshots = db.prepare(
    `SELECT ${fields},revision FROM model_endpoints WHERE tenant=? ORDER BY endpoint`,
  );
  const find = db.prepare(
    `SELECT ${fields},revision FROM model_endpoints WHERE tenant=? AND endpoint=?`,
  );
  const revision = db.prepare("SELECT revision FROM model_endpoints WHERE tenant=? AND endpoint=?");
  const updateModels = db.prepare(
    "UPDATE model_endpoints SET models=? WHERE tenant=? AND endpoint=? AND revision=?",
  );
  const count = db.prepare("SELECT count(*) AS total FROM model_endpoints WHERE tenant=?");
  const importOnce = db.prepare("INSERT OR IGNORE INTO model_endpoint_imports VALUES (?,?)");
  const findId = db.prepare(
    "SELECT public_id FROM model_identities WHERE tenant=? AND endpoint=? AND upstream_id=?",
  );
  const claim = db.prepare("INSERT OR IGNORE INTO model_identities VALUES (?,?,?,?)");
  const parse = (row) => {
    if (!row) return undefined;
    const modelOptions = JSON.parse(row.model_options || "{}");
    return {
      endpoint: row.endpoint,
      protocols: JSON.parse(row.protocols),
      enabled: row.enabled === 1,
      ...(row.supports_websocket === 1 ? { supportsWebSocket: true } : {}),
      apiKey: row.api_key || "",
      headers: JSON.parse(row.headers || "{}"),
      models: row.models === "null" ? null : JSON.parse(row.models),
      // 未配置时保留旧的目录投影形状；数据库仍统一持久化 {}。
      ...(Object.keys(modelOptions).length ? { modelOptions } : {}),
    };
  };
  const snapshot = (row) => ({ entry: parse(row), revision: row.revision });
  const countEndpoints = () => count.get(tenantId).total;
  const putEndpoint = (
    root,
    protocols,
    apiKey = "",
    headers = {},
    models = null,
    modelOptions = {},
    supportsWebSocket = false,
  ) => {
    if (!find.get(tenantId, root) && countEndpoints() >= MAX_ENDPOINTS) {
      throw new Error("Too many model endpoints");
    }
    put.run(
      tenantId,
      root,
      JSON.stringify(protocols),
      apiKey,
      JSON.stringify(headers ?? {}),
      JSON.stringify(models ?? null),
      JSON.stringify(modelOptions),
      supportsWebSocket ? 1 : 0,
    );
  };
  return {
    countEndpoints,
    listEndpoints: () => list.all(tenantId).map(parse),
    // 管理表单按行读取版本会重复解析配置，还可能把旧配置和新版本配对。一次查询同时取得两者。
    listEndpointSnapshots: () => snapshots.all(tenantId).map(snapshot),
    getEndpoint: (endpoint) => parse(find.get(tenantId, endpoint)),
    endpointRevision: (endpoint) => revision.get(tenantId, endpoint)?.revision,
    getEndpointSnapshot(endpoint) {
      const row = find.get(tenantId, endpointRoot(endpoint));
      return row ? snapshot(row) : undefined;
    },
    setEndpointModelsIfRevision(endpoint, revision, models) {
      if (!Array.isArray(models) || models.some((m) => typeof m !== "string" || !m))
        throw new Error("Invalid endpoint model list");
      // 检查和写入在同一 SQL 语句内完成；不使用 await 后的读改写，也不覆盖其他字段。
      return (
        updateModels.run(JSON.stringify(models), tenantId, endpointRoot(endpoint), revision)
          .changes === 1
      );
    },
    putEndpoint({ endpoint, protocols, apiKey = "", headers = {}, models = null, modelOptions, supportsWebSocket }) {
      const root = endpointRoot(endpoint);
      if (
        !Array.isArray(protocols) ||
        !protocols.length ||
        protocols.some((p) => !MODEL_PROTOCOLS.has(p))
      ) {
        throw new Error("Expected at least one supported model protocol");
      }
      if (typeof apiKey !== "string" || apiKey.length > 2048 || /\p{Cc}/u.test(apiKey))
        throw new Error("Invalid endpoint API key");
      if (
        models !== null &&
        (!Array.isArray(models) || models.some((m) => typeof m !== "string" || !m))
      )
        throw new Error("Invalid endpoint model list");
      if (headers === null || typeof headers !== "object" || Array.isArray(headers))
        throw new Error("Invalid endpoint headers");
      // 编辑 key/协议等字段时，未提交模型选项必须保留；只允许显式 {} 清空。
      const existing = parse(find.get(tenantId, root));
      const options = normalizeModelOptions(
        modelOptions === undefined ? (existing?.modelOptions ?? {}) : modelOptions,
        protocols,
      );
      putEndpoint(
        root,
        [...new Set(protocols)].sort(),
        apiKey,
        Object.fromEntries(
          Object.entries(headers).filter(
            ([k, v]) =>
              typeof k === "string" && typeof v === "string" && k.length <= 128 && v.length <= 2048,
          ),
        ),
        models,
        options,
        protocols.includes("responses") && (supportsWebSocket ?? existing?.supportsWebSocket) === true,
      );
    },
    importCpaEndpoint(endpoint) {
      db.exec("BEGIN IMMEDIATE");
      try {
        if (importOnce.run(tenantId, endpoint).changes && !find.get(tenantId, endpoint)) {
          putEndpoint(endpoint, [...MODEL_PROTOCOLS].sort(), "", {}, null, {}, true);
        }
        // 旧版仅 CPA 支持长连接。只迁移尚未配置过此开关的旧行，保留管理员显式关闭的选择。
        db.prepare(`UPDATE model_endpoints SET supports_websocket=1
          WHERE tenant=? AND endpoint=? AND supports_websocket IS NULL
          AND EXISTS (SELECT 1 FROM json_each(protocols) WHERE value='responses')`).run(tenantId, endpoint);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    removeEndpoint(endpoint) {
      remove.run(tenantId, endpointRoot(endpoint));
    },
    setEndpointEnabled(endpoint, enabled) {
      setEnabled.run(enabled ? 1 : 0, tenantId, endpointRoot(endpoint));
    },
    modelId(endpoint, rawId) {
      const existing = findId.get(tenantId, endpoint, rawId);
      if (existing) return existing.public_id;
      if (!rawId.startsWith(ALIAS_PREFIX)) claim.run(tenantId, endpoint, rawId, rawId);
      if (!findId.get(tenantId, endpoint, rawId)) {
        const alias =
          ALIAS_PREFIX +
          createHash("sha256")
            .update(JSON.stringify([tenantId, endpoint, rawId]))
            .digest("hex");
        claim.run(tenantId, endpoint, rawId, alias);
      }
      return findId.get(tenantId, endpoint, rawId).public_id;
    },
  };
}
