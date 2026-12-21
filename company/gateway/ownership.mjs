import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

const sqliteBusy = 5;

export async function acquireGatewayOwnership(file, { standby, signal, onWaiting }) {
  signal?.throwIfAborted();
  const db = new DatabaseSync(file, { timeout: 0 });
  let waiting = false;
  try {
    for (;;) {
      signal?.throwIfAborted();
      try {
        // A reserved write lock on a dedicated local database; no data is written.
        // Closing the connection rolls back. The OS releases the lock on process death.
        db.exec("BEGIN IMMEDIATE");
        return () => db.close();
      } catch (error) {
        if (error.code !== "ERR_SQLITE_ERROR" || (error.errcode & 0xff) !== sqliteBusy) throw error;
        if (!standby) throw new Error("Another gateway owns this data directory");
        if (!waiting) {
          waiting = true;
          onWaiting?.();
        }
        // Jitter separates contenders. Never block the event loop or infer expiry.
        await delay(250 + Math.floor(Math.random() * 250), undefined, { signal });
      }
    }
  } catch (error) {
    db.close();
    throw error;
  }
}
