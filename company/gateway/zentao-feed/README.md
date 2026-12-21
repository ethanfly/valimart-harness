# ZenTao 22.7 assignment feed (server side, read only)

Reads current direct task assignments and historical task assignment records. Requires Node, PHP CLI with `pdo_mysql`, and the standard InnoDB tables for the operation in use. Only TCP `127.0.0.1` is supported: place the reader beside the database or use an authenticated, encrypted tunnel. Never pass client-provided connection settings, source fences or account names.

## Current assignment snapshot

```js
import { createZenTaoAssignmentFeed } from "./zentao-feed/index.mjs";

const feed = createZenTaoAssignmentFeed({ port, database, user, password, phpBinary });
const taskIds = await feed.assignedTaskIds(recipientAccount);
```

Use the exact ZenTao account from the verified binding. The snapshot reads `zt_task` once in a read-only, repeatable-read transaction. A direct assignment requires a byte-for-byte `assignedTo` match and `deleted = 0`. Team membership, task status and action history are outside this predicate. The result contains only unique positive integer task IDs in ascending order. An empty snapshot returns `[]`. The query reads up to 10,001 matching IDs and rejects with `ZenTao assignment snapshot exceeds 10000 tasks` if more than 10,000 match. Treat rejection as an unsuccessful poll and keep the prior consumer state.

```text
ZenTao committed task state -> direct assignment snapshot -> gateway reconciliation
  -> recipient-token permission check -> durable delivery (gateway)
```

The snapshot needs only the task grant below. Regular polling observes committed state at each read without an action fence. An assignment added and removed between reads can be missed. Verify native task access with the bound employee's token before exposing any candidate ID.

## Transactional assignment events

Use `mode: "events"` in the gateway's `HUILIMA_ZENTAO_DATABASE_FILE` to capture short-lived assignments. On a staging copy of ZenTao 22.7, apply [install-events.mysql.sql](install-events.mysql.sql) in the ZenTao schema with the MySQL client so it handles `DELIMITER`. Apply the file once per schema. Check for existing triggers and confirm both the `zt_task` and event tables are InnoDB. Use a durable DBA-managed routine/trigger definer and confirm it remains valid after restore. Keep the gateway credential read-only.

```sql
GRANT SELECT (recipient, seq) ON example_db.huilima_assignment_head TO 'feed_reader'@'127.0.0.1';
GRANT SELECT (recipient, seq, task) ON example_db.huilima_assignment_event TO 'feed_reader'@'127.0.0.1';
```

The triggers write in the ZenTao task transaction. Task writes to the same recipient serialize and a trigger error can fail the task write. Validate the write path, bulk reassignment, replication and database failover against the deployment before enabling events. Reads need a database endpoint that serves committed data with a stable head across reconnects. During rollback of the database integration, stop event polling before dropping the triggers and routine. Preserve their tables and data until the notification recovery decision is made.

A gateway creates a silent baseline for each new employee binding. The gateway's SQLite transaction persists the queue and source cursor together. Keep both event tables in the database backup, including the routines and triggers. Back up gateway state with SQLite's backup mechanism or a stopped gateway. Use a new `source` when restoring or replacing the database or switching modes. A new source starts with a silent baseline, so verify or drain pending notices before a planned change. The gateway can still show a generic notice for a recorded assignment when the employee can no longer open the task.

No automatic event purge is installed. Monitor table growth. Any operator-managed purge must preserve every sequence after the lowest durable cursor for that exact account across all relevant gateway bindings and backups, including offline employees. If that boundary is unknown, retain the rows. Never reset the head while keeping the same source. A sequence gap causes the reader to fail and retain its previous cursor.

## Historical feed

```js
import { createZenTaoAssignmentFeed } from "./zentao-feed/index.mjs";

const feed = createZenTaoAssignmentFeed({ port, database, user, password, phpBinary });
// phpBinary is an optional trusted PHP CLI executable (default: php).
const initialCursor = await feed.getHighWater(); // MAX(zt_action.id), or 0 on an empty DB
// First binding: store initialCursor; do not replay earlier IDs. Later, for a sealed batch:
const { events, nextCursor, hasMore } = await feed.readPage({
  recipientAccount,
  afterActionID: savedCursor,
  finalizedThrough,
  limit: 100,
});
// events: [{ actionID, taskID, recipientAccount }], ordered by increasing actionID.
```

`limit` is **actions scanned**, 1–200 (default 100), across all object types and recipients. Range: `(afterActionID, finalizedThrough]`, integer unsigned 32-bit IDs. An empty page may advance; `hasMore` means more of this prefix remains to scan, **not** more matching events. Use the returned `nextCursor`, never a row count, last matching event or latest observed head. A database/connection/worker error, missing fence or observed head below the requested fence rejects the call; retain the old cursor. Retry the same account, source, cursor and sealed prefix for the same result.

**Finality is not MAX(id).** In stock 22.7 `action->create()` and `logHistory()` are separate operations, and concurrent inserts can commit out of ID order. Live polling with only an action-ID checkpoint cannot prove that no lower action or history row is still in flight. `getHighWater()` is suitable for _opting out_ of IDs already allocated through the observed maximum, not for sealing a live batch. `finalizedThrough` is mandatory and must be certified by the source operator: for example, drain all ZenTao writers/jobs, capture the head, then resume only append-only writes above that ID. Alternatively read successive immutable exports made at such boundaries. A replica, timeout, second identical read or snapshot taken mid-request is **not** that guarantee. If there is no certified boundary, do not poll/advance. Do not reuse a cursor after database restore/replacement, purging history, retroactive edits, account rebinding or across tenants. Source identity and checkpoint lifecycle belong to the gateway.

```text
ZenTao -> action + history -> finalized prefix -> bounded read per binding
  -> recipient-token permission check -> durable enqueue/dedupe + checkpoint (gateway)
```

No task title, description, actor, comment, diff, display name or unrelated account crosses the provider boundary. The output is a server-only candidate, not proof of current task existence, assignee or access. Verify the bound employee with their ZenTao token and check native task access/current assignment as required before exposing even an ID. Persist/ack atomically in the consumer per (source epoch, tenant, binding, recipient, actionID); don't advance on transient auth/processing failures. This package does **not** implement delivery, offline replay, durable deduplication or cross-process coordination.

## Evidence and conservative matching

Verified against the local official `VERSION=22.7`, commit `394a2c0932fff320b993845deaa24c836d435a15`:

- `db/zentao.sql:17,1077`: action ID is the global primary key; `zt_history.action` is an indexed action ID, **not** the task ID. `zt_action.objectID` identifies the task.
- `module/task/model.php:561–565,1127–1131`: explicit `assigned` uses `extra` for the target account. Task creation can log `opened` then `assigned` without field history; only the latter qualifies. This is an explicit assignment _action_, not necessarily a change of owner.
- `module/task/model.php:68–75,241–263,3328–3338`, `module/common/model.php:createChanges`, `module/action/model.php:create,processHistory,logHistory`: workflow/edit actions can record a raw `assignedTo` old/new change; `newValue` may be a **display label**. Action names are lowercased. Use one exact raw history change, independent of the workflow name. Never derive recipients from the actor, `newValue`, team members, status, comments, current `zt_task.assignedTo` or `opened` alone.
- Require exact byte equality to one verified account (stock ASCII account syntax, 2–30 characters; reject pseudo-accounts). No substring search, case folding or list splitting. Multiple assignee rows, null/unchanged or malformed target evidence and disagreements between explicit and history targets yield no candidate for that action. Unsupported/custom forms are deliberately omitted rather than guessed. No current-user table lookup can establish historical identity after account reuse.

## Deployment privileges

Use a dedicated non-administrative credential. For snapshot polling, grant only the three task columns on the chosen database. These are example grants for a DBA.

```sql
GRANT SELECT (id, assignedTo, deleted) ON example_db.zt_task TO 'feed_reader'@'127.0.0.1';
```

For historical polling, grant the action and history columns below.

```sql
GRANT SELECT (id, objectType, objectID, action, extra) ON example_db.zt_action TO 'feed_reader'@'127.0.0.1';
GRANT SELECT (action, field, `old`, `new`) ON example_db.zt_history TO 'feed_reader'@'127.0.0.1';
```

One bounded PHP subprocess per call, no shell; credentials passed on stdin, never in argv. The DB connection runs read-only with a repeatable-read snapshot per operation. Table names and SQL are fixed, with native bound parameters. Alternate prefixes, schema migrations and custom history encodings require explicit adaptation and revalidation. Bound the polling concurrency in the caller.

## Repeatable validation

From the repository root, `node --test company/gateway/zentao-feed/test/*.test.mjs` runs interface checks. Set both path variables to run the MySQL tests as well. PowerShell example for a full run (substitute local installation paths):

```powershell
$env:MYSQLD_FOR_FEED_TEST = 'C:/tools/mysql-8.0/bin/mysqld.exe'
$env:ZENTAO_22_7_SOURCE = 'F:/Temp/huilima-zentao-src'
php -l company/gateway/zentao-feed/reader.php
node --test company/gateway/zentao-feed/test/*.test.mjs
```

The test takes binary/source paths, **not** a DSN, existing port, database, password or service name. It initializes a new temporary datadir (`--no-defaults`), starts its own loopback server on an OS-selected port with MySQL X disabled, and checks that server's own ready log and datadir before fixture writes. Random credentials are confined to the fixture. It loads the three official table definitions and indexes, grants column-only SELECT for the operation under test, verifies write and content-access denial, and runs the public Node API. The server and directory are disposed after the run. This exercises real MySQL/PDO against synthetic task, action and history rows shaped from the source; it does not boot ZenTao, execute its workflow UI, or prove end-to-end notification delivery.
