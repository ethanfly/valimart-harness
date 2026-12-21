import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

export const start = (s) =>
  new Promise((ok, fail) => {
    s.once("error", fail);
    s.listen(0, "127.0.0.1", () => ok(s.address().port));
  });
export const stop = (s) => new Promise((done) => s.close(done));

export async function waitFor(check, description, timeout = 12_000) {
  const deadline = performance.now() + timeout;
  do {
    if (await check()) return;
    await delay(200);
  } while (performance.now() < deadline);
  assert.fail(description);
}
