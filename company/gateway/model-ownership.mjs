import { DatabaseSync } from "node:sqlite";
import { endpointRoot } from "./models.mjs";

export function modelResourceOwnership(file, tenantId, cpaOrigin, clock = Date.now) {
  const lifetime = (family) => (family === "realtime" ? 1 : 3) * 60 * 60 * 1000;
  // 根地址相同沿用旧归属。反向代理的不同路径前缀也是独立的模型服务。
  const defaultEndpoint = cpaOrigin && endpointRoot(cpaOrigin);
  const source = (endpoint = defaultEndpoint) => {
    if (!endpoint) throw new Error("Missing model ownership source");
    return JSON.stringify([tenantId, endpoint]);
  };
  const db = new DatabaseSync(file);
  try {
    // The existing schema also stores call ownership to preserve video bindings on upgrade.
    db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS video_owners (
        source TEXT NOT NULL, family TEXT NOT NULL, id TEXT NOT NULL,
        employee TEXT NOT NULL, expires INTEGER NOT NULL,
        PRIMARY KEY (source, id)
      );
      CREATE INDEX IF NOT EXISTS video_owners_expires ON video_owners(expires);`);
    const owner = db.prepare(
      "SELECT employee FROM video_owners WHERE source=? AND family=? AND id=? AND expires>?",
    );
    const register = db.prepare("INSERT OR IGNORE INTO video_owners VALUES (?,?,?,?,?)");
    const revoke = db.prepare(
      "UPDATE video_owners SET employee='' WHERE source=? AND family=? AND id=? AND employee=?",
    );
    const prune = db.prepare("DELETE FROM video_owners WHERE expires<=?");
    return {
      owns(family, id, employee, endpoint) {
        return owner.get(source(endpoint), family, id, clock())?.employee === employee;
      },
      record(family, id, employee, endpoint) {
        const now = clock();
        prune.run(now);
        const result = register.run(source(endpoint), family, id, employee, now + lifetime(family));
        return result.changes === 1;
      },
      revoke(family, id, employee, endpoint) {
        revoke.run(source(endpoint), family, id, employee);
      },
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
