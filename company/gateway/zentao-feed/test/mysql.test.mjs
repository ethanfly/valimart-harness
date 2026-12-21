import assert from "node:assert/strict";
import test from "node:test";
import { createZenTaoAssignmentFeed } from "../index.mjs";
import { withFreshMysql } from "./mysql-fixture.mjs";

const { MYSQLD_FOR_FEED_TEST: binary, ZENTAO_22_7_SOURCE: source } = process.env;
const skip =
  !binary && !source ? "Set both local paths to run the disposable MySQL integration" : false;

test(
  "22.7 DDL, column-only reader, real PDO and keyset pages",
  { skip, timeout: 180000 },
  async () => {
    await withFreshMysql(binary, source, async (config, sql) => {
      const feed = createZenTaoAssignmentFeed(config);
      assert.equal(await feed.getHighWater(), 0);
      const read = (afterActionID, finalizedThrough, limit, recipientAccount = "alice") =>
        feed.readPage({ afterActionID, finalizedThrough, limit, recipientAccount });
      assert.deepEqual(await read(0, 0, 1), { events: [], nextCursor: 0, hasMore: false });
      await assert.rejects(sql("UPDATE zt_action SET objectID=1", true), /error 114[23]/);
      await assert.rejects(sql("SELECT comment FROM zt_action", true), /error 114[23]/);
      await assert.rejects(sql("SELECT newValue FROM zt_history", true), /error 114[23]/);

      await sql(
        "INSERT INTO zt_action(id,objectType,objectID,action,extra) VALUES(9,'task',42,'assigned','alice')",
      );
      const bootstrap = await feed.getHighWater();
      assert.equal(bootstrap, 9);
      // Payload intentionally contains tempting display names, actors and comments; the DB reader cannot select them.
      await sql(`INSERT INTO zt_action(id,objectType,objectID,action,extra,actor,comment) VALUES
      (11,'task',42,'assigned','alice','creator','private'), (14,'task',42,'finished','', 'bob','private'),
      (16,'bug',99,'assigned','alice','alice','private'), (18,'task',42,'opened','alice','alice','private'),
      (19,'task',42,'edited','not an account','alice','private'), (21,'task',99,'assigned','alice','alice','private'),
      (23,'task',99,'finished',NULL,'alice','private'), (26,'task',88,'assigned','Alice','alice','private'),
      (29,'task',99,'assigned','alice ','alice','private'), (31,'task',42,'assigned','alice','alice','private'),
      (32,'task',99,'assigned','alice','alice','private'), (34,'task',99,'started','','alice','private'),
      (35,'task',42,'activated',NULL,'someone','private'), (37,'task',99,'closed','','alice','private'),
      (39,'task',99,'commented','alice','alice','private'), (41,'task',99,'edited',NULL,'alice','private'),
      (42,'task',99,'edited',NULL,'alice','private'), (44,'task',99,'assigned','alice','alice','private'),
      (46,'story',99,'edited',NULL,'alice','private'), (47,'task',0,'assigned','alice','alice','private'),
      (49,'task',99,'edited','','alice','private'), (50,'task',42,'started','','alice','private'),
      (52,'task',99,'Assigned','alice','bob','private'), (53,'task',99,'','','bob','private'),
      (90,'task',77,'finished','','bob','private'), (100,'task',71,'assigned','alice','someone','private')`);
      await sql(`INSERT INTO zt_history(action,field,\`old\`,\`new\`,newValue,diff) VALUES
      (14,'status','doing','done','alice','private'), (14,'assignedTo','bob','alice','display name','private'),
      (19,'assignedTo','alice','bob','alice','private'), (21,'assignedTo','old','bob','alice','private'),
      (23,'assignedTo','old','alice',NULL,NULL), (23,'assignedTo','old','bob',NULL,NULL),
      (31,'assignedTo','bob','alice',NULL,NULL), (32,'assignedTo','alice','alice',NULL,NULL),
      (34,'assignedTo','old','alice,bob','alice',NULL), (35,'assignedTo','','alice',NULL,NULL),
      (37,'assignedTo','alice','closed',NULL,NULL), (41,'assignedTo',NULL,'alice',NULL,NULL),
      (42,'assignedTo','bob','alice',NULL,NULL), (42,'assignedTo','bob','alice',NULL,NULL),
      (44,'assignedto','old','bob',NULL,NULL), (46,'assignedTo','old','alice',NULL,NULL),
      (49,'name','secret','alice','alice','private'), (50,'assignedTo','alice','bob','alice','private'),
      (52,'assignedTo','old','bob',NULL,NULL), (53,'assignedTo','old','alice',NULL,NULL)`);
      const event = (actionID, taskID = 42, recipientAccount = "alice") => ({
        actionID,
        taskID,
        recipientAccount,
      });
      assert.equal(await feed.getHighWater(), 100);
      await assert.rejects(read(9, 101, 1), { message: "ZenTao assignment feed unavailable" });
      assert.deepEqual(await read(14, 64, 2), { events: [], nextCursor: 18, hasMore: true });
      const first = await read(bootstrap, 64, 2);
      assert.deepEqual(first, { events: [event(11), event(14)], nextCursor: 14, hasMore: true });
      assert.deepEqual(await read(bootstrap, 64, 2), first); // not acknowledged: deterministic replay
      const actual = [...first.events];
      let cursor = first.nextCursor;
      while (cursor < 64) {
        const page = await read(cursor, 64, 3);
        assert.ok(page.nextCursor > cursor);
        assert.equal(page.hasMore, page.nextCursor < 64);
        actual.push(...page.events);
        cursor = page.nextCursor;
      }
      assert.deepEqual(
        actual,
        [11, 14, 31, 35].map((n) => event(n)),
      );
      assert.deepEqual((await read(9, 64, 200, "bob")).events, [
        event(19, 42, "bob"),
        event(50, 42, "bob"),
      ]);
      assert.deepEqual((await read(9, 64, 200, "Alice")).events, [event(26, 88, "Alice")]);
      // ID 90 was visible earlier but its workflow history was not; ID 80 becomes visible out of order.
      // Neither was inside the previous sealed prefix. A live MAX(id) checkpoint would have lost both.
      await sql(
        "INSERT INTO zt_history(action,field,`old`,`new`) VALUES(90,'assignedTo','bob','alice')",
      );
      await sql(
        "INSERT INTO zt_action(id,objectType,objectID,action,extra) VALUES(80,'task',79,'assigned','alice')",
      );
      assert.deepEqual(await read(64, 100, 200), {
        events: [event(80, 79), event(90, 77), event(100, 71)],
        nextCursor: 100,
        hasMore: false,
      });
    });
  },
);

test(
  "current assignment snapshot with task-only grants and a bounded result",
  { skip, timeout: 180000 },
  async () => {
    await withFreshMysql(
      binary,
      source,
      async (config, sql) => {
        const feed = createZenTaoAssignmentFeed(config);
        assert.deepEqual(await feed.assignedTaskIds("alice"), []);
        await assert.rejects(sql("SELECT id FROM zt_action", true), /error 114[23]/);
        await assert.rejects(sql("SELECT name, `desc` FROM zt_task", true), /error 114[23]/);
        await assert.rejects(sql("UPDATE zt_task SET deleted=1", true), /error 114[23]/);

        await sql(`INSERT INTO zt_task(id,assignedTo,deleted,status,name,\`desc\`) VALUES
          (30,'alice',0,'done','private','private'), (11,'alice',0,'wait','private','private'),
          (21,'alice',1,'wait','private','private'), (22,'Alice',0,'wait','private','private'),
          (23,'alice ',0,'wait','private','private'), (24,'alice,bob',0,'wait','private','private'),
          (25,'bob',0,'wait','private','private'), (26,'',0,'wait','private','private')`);
        assert.deepEqual(await feed.assignedTaskIds("alice"), [11, 30]);
        assert.deepEqual(await feed.assignedTaskIds("Alice"), [22]);
        assert.deepEqual(await feed.assignedTaskIds("bob"), [25]);

        await sql(`START TRANSACTION;
          UPDATE zt_task SET assignedTo='bob' WHERE id=11;
          UPDATE zt_task SET deleted=1 WHERE id=30;
          COMMIT;`);
        assert.deepEqual(await feed.assignedTaskIds("alice"), []);
        assert.deepEqual(await feed.assignedTaskIds("bob"), [11, 25]);

        // Ten-digit IDs also exercise the subprocess output buffer at the limit.
        const firstId = 0xffffffff - 9999;
        await sql(`INSERT INTO zt_task(id,assignedTo)
          WITH digit(n) AS (${Array.from({ length: 10 }, (_, n) => `SELECT ${n}`).join(" UNION ALL ")})
          SELECT ${firstId} + a.n*1000 + b.n*100 + c.n*10 + d.n, 'alice'
          FROM digit a CROSS JOIN digit b CROSS JOIN digit c CROSS JOIN digit d`);
        assert.deepEqual(
          await feed.assignedTaskIds("alice"),
          Array.from({ length: 10000 }, (_, n) => firstId + n),
        );
        await sql("INSERT INTO zt_task(id,assignedTo) VALUES (10,'alice')");
        await assert.rejects(feed.assignedTaskIds("alice"), {
          message: "ZenTao assignment snapshot exceeds 10000 tasks",
        });
        assert.deepEqual(await feed.assignedTaskIds("bob"), [11, 25]);
      },
      { snapshot: true },
    );
  },
);

test(
  "events: same-recipient transactions serialize, rollback reuses sequence, and pages remain isolated",
  { skip, timeout: 180000 },
  async () => {
    await withFreshMysql(
      binary,
      source,
      async (config, sql, transaction) => {
        const feed = createZenTaoAssignmentFeed(config);
        const read = (after = 0, account = "alice") => feed.assignmentEvents(account, after);
        const insert = (id, recipient = "alice") =>
          `INSERT INTO zt_task(id,name,assignedTo,deleted) VALUES(${id},'fixture','${recipient}',0)`;
        await transaction(insert(20), async () => {
          assert.deepEqual(await read(null), { cursor: 0, events: [] });
          assert.deepEqual(await read(), { cursor: 0, events: [] });
          await assert.rejects(
            sql(`SET SESSION innodb_lock_wait_timeout = 1; ${insert(10)}`),
            /MySQL error 1205/,
          );
          await sql(insert(30, "Alice"));
          assert.deepEqual(await read(0, "Alice"), {
            cursor: 1,
            events: [{ sequence: 1, taskId: 30 }],
          });
          return "commit";
        });
        await transaction(insert(40), async () => {
          assert.deepEqual(await read(1), { cursor: 1, events: [] });
          return "rollback";
        });
        await sql(insert(10));
        await sql(
          `INSERT INTO zt_task(id,name,assignedTo,deleted) VALUES ${Array.from(
            { length: 100 },
            (_, i) => `(${100 + i},'fixture','alice',0)`,
          ).join(",")}`,
        );
        const first = await read();
        assert.equal(first.cursor, 100);
        assert.deepEqual(
          first.events,
          [20, 10, ...Array.from({ length: 98 }, (_, i) => 100 + i)].map((taskId, i) => ({
            sequence: i + 1,
            taskId,
          })),
        );
        const second = await read(first.cursor);
        assert.deepEqual(second, {
          cursor: 102,
          events: [
            { sequence: 101, taskId: 198 },
            { sequence: 102, taskId: 199 },
          ],
        });
        assert.deepEqual(await read(second.cursor), { cursor: 102, events: [] });
        assert.deepEqual(await read(null), { cursor: 102, events: [] });
        assert.deepEqual(await read(1, "Alice"), { cursor: 1, events: [] });
        await assert.rejects(sql("DELETE FROM huilima_assignment_event", true), /error 114[23]/);
      },
      { events: true },
    );
  },
);
