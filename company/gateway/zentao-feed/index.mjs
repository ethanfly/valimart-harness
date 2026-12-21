import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

const worker = fileURLToPath(new URL("./reader.php", import.meta.url));
const unavailable = () => new Error("ZenTao assignment feed unavailable");
const integer = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
const id = (n) => integer(n, 0, 0xffffffff); // ZenTao 22.7: INT UNSIGNED
const text = (s, max) =>
  typeof s === "string" && s.length > 0 && s.length <= max && !s.includes("\0");
const accountPattern = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,28}[A-Za-z0-9_-]$/;

const validAccount = (account) =>
  typeof account === "string" &&
  accountPattern.test(account) &&
  !/^(closed|guest|system|ditto)$/i.test(account);
const snapshotLimit = 10000;

function run(phpBinary, config, request, maxBuffer = 64 * 1024, signal) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      phpBinary,
      ["-d", "display_errors=0", "-d", "log_errors=0", worker],
      { windowsHide: true, timeout: 10000, maxBuffer, encoding: "utf8", signal },
      (error, stdout, stderr) => {
        if (error || stderr) return reject(unavailable());
        try {
          resolve(JSON.parse(stdout));
        } catch {
          reject(unavailable());
        }
      },
    );
    child.stdin.on("error", () => reject(unavailable()));
    child.stdin.end(JSON.stringify({ config, ...request }));
  });
}

/** Server-only feed for one configured database. This object holds no cursor. */
export function createZenTaoAssignmentFeed({
  port,
  database,
  user,
  password,
  phpBinary = "php",
  ...unknown
}) {
  if (
    Object.keys(unknown).length ||
    !integer(port, 1, 65535) ||
    !text(database, 64) ||
    !/^[A-Za-z0-9_]+$/.test(database) ||
    !text(user, 32) ||
    !text(password, 1024) ||
    !text(phpBinary, 4096)
  ) {
    throw new TypeError("Invalid ZenTao assignment feed configuration");
  }
  const config = { port, database, user, password };
  return {
    async assignmentEvents(recipientAccount, after, signal) {
      if (
        !validAccount(recipientAccount) ||
        (after !== null && !integer(after, 0, Number.MAX_SAFE_INTEGER))
      )
        throw new TypeError("Invalid ZenTao assignment event request");
      const result = await run(
        phpBinary,
        config,
        { op: "events", recipientAccount, after },
        64 * 1024,
        signal,
      );
      if (
        !integer(result?.cursor, after ?? 0, Number.MAX_SAFE_INTEGER) ||
        !Array.isArray(result.events) ||
        result.events.length > 100 ||
        (after === null
          ? result.events.length !== 0
          : result.cursor !== after + result.events.length)
      )
        throw unavailable();
      const events = result.events.map((row, index) => {
        if (
          !Array.isArray(row) ||
          row.length !== 2 ||
          row[0] !== after + index + 1 ||
          !integer(row[1], 1, 0xffffffff)
        )
          throw unavailable();
        return { sequence: row[0], taskId: row[1] };
      });
      return { cursor: result.cursor, events };
    },
    async assignedTaskIds(recipientAccount, signal) {
      if (!validAccount(recipientAccount)) throw new TypeError("Invalid ZenTao recipient account");
      // Allow 10,001 unsigned 32-bit IDs in JSON, including the overflow sentinel row.
      const taskIds = await run(
        phpBinary,
        config,
        { op: "snapshot", recipientAccount },
        128 * 1024,
        signal,
      );
      if (!Array.isArray(taskIds)) throw unavailable();
      if (taskIds.length > snapshotLimit)
        throw new Error(`ZenTao assignment snapshot exceeds ${snapshotLimit} tasks`);
      let last = 0;
      for (const taskId of taskIds) {
        if (!integer(taskId, last + 1, 0xffffffff)) throw unavailable();
        last = taskId;
      }
      return taskIds;
    },
    async getHighWater() {
      const head = await run(phpBinary, config, { op: "head" });
      if (!id(head)) throw unavailable();
      return head;
    },
    async readPage({ recipientAccount, afterActionID, finalizedThrough, limit = 100 }) {
      if (
        !validAccount(recipientAccount) ||
        !id(afterActionID) ||
        !id(finalizedThrough) ||
        finalizedThrough < afterActionID ||
        !integer(limit, 1, 200)
      ) {
        throw new TypeError("Invalid ZenTao assignment page");
      }
      const page = await run(phpBinary, config, {
        op: "page",
        recipientAccount,
        afterActionID,
        finalizedThrough,
        limit,
      });
      if (
        !page ||
        !integer(page.nextCursor, afterActionID, finalizedThrough) ||
        (page.nextCursor === afterActionID && afterActionID < finalizedThrough) ||
        !Array.isArray(page.events) ||
        page.events.length > limit
      )
        throw unavailable();
      let last = afterActionID;
      const events = page.events.map((pair) => {
        if (
          !Array.isArray(pair) ||
          pair.length !== 2 ||
          !integer(pair[0], last + 1, page.nextCursor) ||
          !integer(pair[1], 1, 0xffffffff)
        )
          throw unavailable();
        last = pair[0];
        return { actionID: pair[0], taskID: pair[1], recipientAccount };
      });
      return { events, nextCursor: page.nextCursor, hasMore: page.nextCursor < finalizedThrough };
    },
  };
}
