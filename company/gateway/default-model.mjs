import { normalizeModelCapacityDefaults } from "./model-options.mjs";

export function defaultModelStore(db, tenantId) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS model_defaults (tenant TEXT PRIMARY KEY, model TEXT NOT NULL)",
  );
  const get = db.prepare("SELECT model FROM model_defaults WHERE tenant=?");
  const put = db.prepare(
    "INSERT INTO model_defaults VALUES (?,?) ON CONFLICT(tenant) DO UPDATE SET model=excluded.model",
  );
  const clear = db.prepare("DELETE FROM model_defaults WHERE tenant=?");
  // Keep the legacy model-ID table/operations unchanged; clearing the ID must not clear limits.
  db.exec(`CREATE TABLE IF NOT EXISTS model_capacity_defaults (
    tenant TEXT PRIMARY KEY,
    context_window INTEGER,
    max_output_tokens INTEGER
  )`);
  const getLimits = db.prepare(
    "SELECT context_window, max_output_tokens FROM model_capacity_defaults WHERE tenant=?",
  );
  const putLimits = db.prepare(`INSERT INTO model_capacity_defaults
    (tenant, context_window, max_output_tokens) VALUES (?, ?, ?)
    ON CONFLICT(tenant) DO UPDATE SET
      context_window=excluded.context_window, max_output_tokens=excluded.max_output_tokens`);
  const clearLimits = db.prepare("DELETE FROM model_capacity_defaults WHERE tenant=?");
  return {
    getLimits() {
      const row = getLimits.get(tenantId);
      return normalizeModelCapacityDefaults({
        contextWindow: row?.context_window ?? undefined,
        maxOutputTokens: row?.max_output_tokens ?? undefined,
      });
    },
    setLimits(value) {
      const { contextWindow, maxOutputTokens } = normalizeModelCapacityDefaults(value);
      if (contextWindow === undefined && maxOutputTokens === undefined) clearLimits.run(tenantId);
      else putLimits.run(tenantId, contextWindow ?? null, maxOutputTokens ?? null);
    },
    get: () => get.get(tenantId)?.model || null,
    set(model) {
      if (model === null) clear.run(tenantId);
      else put.run(tenantId, model);
    },
  };
}
