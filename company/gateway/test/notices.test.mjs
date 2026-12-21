import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { assignmentNotices } from "../notices.mjs";
import { startGateway } from "../server.mjs";
import { employeeDirectory } from "../employees.mjs";
import { bankFor } from "../memory/memory.mjs";
import { withFreshMysql } from "../zentao-feed/test/mysql-fixture.mjs";

const { MYSQLD_FOR_FEED_TEST: binary, ZENTAO_22_7_SOURCE: source } = process.env;
for (const mode of ["snapshot", "events"])
  test(
    `${mode}: MySQL assignment → standby takeover → same-origin acknowledgement`,
    {
      skip: !binary && !source ? "Configure the disposable MySQL fixture" : false,
      timeout: 120000,
    },
    async () => {
      await withFreshMysql(
        binary,
        source,
        async (database, sql) => {
          const root = await mkdtemp(join(tmpdir(), "huilima-notice-test-"));
          const tenantId = "employee-notice-test";
          const loginPassword = "fixture-notice-only-2026";
          let gateway, directory;
          let taskDetailError = 0;
          let verifiedAccounts = 0;
          const assignments = new Map([
            [21, "alice"],
            [22, "alice"],
            [23, "alice"],
          ]);
          const upstream = createServer((req, res) => {
            const url = new URL(req.url, "http://localhost");
            const account =
              req.headers.token === "zt-alice"
                ? "alice"
                : req.headers.token === "zt-bobby"
                  ? "bobby"
                  : null;
            const send = (status, data) =>
              res
                .writeHead(status, { "content-type": "application/json" })
                .end(JSON.stringify(data));
            if (!account) return send(401, {});
            if (url.pathname === "/api.php/v1/user") {
              verifiedAccounts++;
              return send(200, { profile: { account } });
            }
            const id = Number(url.pathname.split("/").at(-1));
            if (taskDetailError) return send(taskDetailError, {});
            if (!assignments.has(id)) return send(404, {});
            return send(200, {
              id,
              name: `Visible task ${id}`,
              status: "wait",
              assignedTo: { account: assignments.get(id) },
            });
          });
          try {
            upstream.listen(0, "127.0.0.1");
            await once(upstream, "listening");
            directory = employeeDirectory(join(root, "employees.sqlite"), tenantId);
            await mkdir(join(root, "zentao"));
            for (const account of ["alice", "bobby"]) {
              await directory.provision({
                employeeId: account,
                roleId: "dev",
                displayName: account,
                password: loginPassword,
              });
              await writeFile(
                join(
                  root,
                  "zentao",
                  `${bankFor({ tenantId, employeeId: account }, "personal")}.json`,
                ),
                JSON.stringify({ account, token: `zt-${account}` }),
              );
            }
            directory.close();
            directory = undefined;
            const zentaoDatabaseFile = join(root, "sql.json");
            await writeFile(
              zentaoDatabaseFile,
              JSON.stringify({ ...database, source: "fixture", mode }),
            );
            const options = {
              home: root,
              tenantId,
              krouterOrigin: "http://127.0.0.1:1",
              port: 0,
              settingsAdmin: "alice",
              zentaoBase: `http://127.0.0.1:${upstream.address().port}/api.php/v1`,
              zentaoDatabaseFile,
            };
            await sql(
              "INSERT INTO zt_task(id,name,assignedTo,deleted) VALUES(21,'existing','alice','0')",
            );
            const start = (overrides = {}, runtime = {}) =>
              startGateway(
                { ...options, ...overrides },
                { noticePolling: { backgroundIntervalMs: 150, tickMs: 25 }, ...runtime },
              );
            gateway = await start();
            const req = (p, cookie = "", form, origin = gateway.origin) =>
              fetch(gateway.origin + p, {
                method: form ? "POST" : "GET",
                headers: { cookie, origin },
                body: form ? new URLSearchParams(form) : undefined,
                redirect: "manual",
                signal: AbortSignal.timeout(15000),
              });
            const login = async (account) => {
              const res = await req("/desk/login", "", { account, password: loginPassword });
              assert.equal(res.status, 303);
              return res.headers.get("set-cookie").split(";")[0];
            };
            const get = async (cookie) => {
              const response = await req("/desk/notices", cookie);
              assert.equal(
                response.status,
                200,
                response.status === 200 ? undefined : await response.text(),
              );
              return (await response.json()).items;
            };
            const alice = await login("alice"),
              bob = await login("bobby");
            assert.equal((await req("/desk/notices")).status, 401);
            assert.equal((await req("/desk/notices", alice)).status, 503);
            assert.equal((await req("/desk/settings", alice, { channel: "zentao" })).status, 303);
            assert.deepEqual(await get(alice), []);
            assert.deepEqual(await get(bob), []);
            assert.equal((await req("/desk/settings", alice, { channel: "off" })).status, 303);
            // 先重启，再写入新指派。客户端轮询从未观察到这条任务。
            await gateway.close();
            gateway = await start();
            const before = verifiedAccounts;
            await sql(
              "INSERT INTO zt_task(id,name,assignedTo,deleted) VALUES(22,'new','alice','0')",
            );
            assert.equal((await req("/desk/notices", alice)).status, 503);
            await delay(250);
            assert.equal(verifiedAccounts, before, "关闭渠道时不应验证后台账号");
            assert.equal((await req("/desk/settings", alice, { channel: "zentao" })).status, 303);
            const inspection = new DatabaseSync(join(root, "assignment-notices.sqlite"), {
              readOnly: true,
            });
            try {
              const queued = inspection.prepare("SELECT task FROM assignment_notice ORDER BY id");
              let rows = queued.all();
              for (let i = 0; i < 100 && rows.length === 0; i++) {
                await delay(30);
                rows = queued.all();
              }
              assert.deepEqual(
                rows.map(({ task }) => task),
                [22],
                "离线时后台采样应已创建待投递项",
              );
            } finally {
              inspection.close();
            }
            let item;
            const feedTable = mode === "events" ? "huilima_assignment_event" : "zt_task";
            await sql(`RENAME TABLE ${feedTable} TO fixture_paused_feed`);
            try {
              // MySQL 采样入口故障时，已持久化的通知仍通过 REST 权限校验投递。
              [item] = await get(alice);
            } finally {
              await sql(`RENAME TABLE fixture_paused_feed TO ${feedTable}`);
            }
            assert.deepEqual(item, { id: 1, taskId: 22, title: "Visible task 22" });
            assert.deepEqual(await get(bob), []);
            assert.equal((await req("/desk/notices/ack", bob, { id: item.id })).status, 204);
            const primaryOrigin = gateway.origin;
            const startup = new AbortController();
            const waiting = Promise.withResolvers();
            const candidate = start(
              { port: Number(new URL(primaryOrigin).port), standby: true },
              { signal: startup.signal, onWaiting: waiting.resolve },
            );
            try {
              await Promise.race([
                waiting.promise,
                candidate.then(() => assert.fail("备用网关提前接管了主网关")),
              ]);
              assert.deepEqual(await get(alice), [item]);
              await gateway.close();
              gateway = await candidate;
              assert.equal(gateway.origin, primaryOrigin);
            } finally {
              startup.abort();
              const started = await candidate.catch(() => undefined);
              if (started && started !== gateway) await started.close();
            }
            assert.deepEqual(await get(alice), [item]);
            assert.equal(
              (await req("/desk/notices/ack", alice, { id: item.id }, "https://other.invalid"))
                .status,
              403,
            );
            assert.equal((await req("/desk/notices/ack", alice, { id: item.id })).status, 204);
            assert.deepEqual(await get(alice), []);
            if (mode === "events") {
              await sql(
                "START TRANSACTION; INSERT INTO zt_task(id,name,assignedTo,deleted) VALUES(24,'rolled back','alice',0); ROLLBACK;",
              );
              await sql(
                "UPDATE zt_task SET assignedTo='nobody' WHERE id=22; UPDATE zt_task SET assignedTo='alice' WHERE id=22; UPDATE zt_task SET assignedTo='bobby' WHERE id=22;",
              );
              assignments.set(22, "bobby");
              const [moved] = await get(alice);
              assert.deepEqual(moved, { id: moved.id });
              const [received] = await get(bob);
              assert.deepEqual(received, { id: received.id, taskId: 22, title: "Visible task 22" });
              assert.equal((await req("/desk/notices/ack", alice, { id: moved.id })).status, 204);
              assert.deepEqual(await get(alice), []);
            }
            await sql(
              "INSERT INTO zt_task(id,name,assignedTo,deleted) VALUES(23,'hidden','alice','0')",
            );
            taskDetailError = 503;
            assert.equal((await req("/desk/notices", alice)).status, 502);
            taskDetailError = mode === "events" ? 400 : 404;
            const hidden = await get(alice);
            if (mode === "snapshot") assert.deepEqual(hidden, []);
            else {
              assert.ok(hidden.length === 1 && Object.keys(hidden[0]).join() === "id");
              taskDetailError = 403;
              assert.deepEqual(await get(alice), hidden);
              taskDetailError = 0;
              assert.deepEqual(await get(alice), [
                { id: hidden[0].id, taskId: 23, title: "Visible task 23" },
              ]);
            }
            await req("/desk/logout", alice, {});
            assert.equal((await req("/desk/notices", alice)).status, 401);
          } finally {
            directory?.close();
            await gateway?.close();
            if (upstream.listening)
              await new Promise((ok) => {
                upstream.close(ok);
                upstream.closeAllConnections();
              });
            await rm(root, { recursive: true, force: true });
          }
        },
        { snapshot: true, events: mode === "events" },
      );
    },
  );

test("event queue upgrade preserves pending snapshot notices and does not reuse acknowledged IDs", async () => {
  const root = await mkdtemp(join(tmpdir(), "huilima-notice-migration-"));
  const file = join(root, "assignment-notices.sqlite");
  const staff = { tenantId: "migration", employeeId: "employee" };
  const oldSource = "snapshot-source";
  const binding = createHash("sha256")
    .update(JSON.stringify([oldSource, staff.tenantId, staff.employeeId, "alice"]))
    .digest("hex");
  let service;
  try {
    const db = new DatabaseSync(file);
    try {
      db.exec(`CREATE TABLE assignment_notice (
        id INTEGER PRIMARY KEY AUTOINCREMENT, binding TEXT NOT NULL, task INTEGER NOT NULL,
        UNIQUE(binding,task));`);
      db.prepare("INSERT INTO assignment_notice (id,binding,task) VALUES (2,?,22),(9,?,99)").run(
        binding,
        binding,
      );
      db.exec("DELETE FROM assignment_notice WHERE id=9");
    } finally {
      db.close();
    }
    const base = {
      file,
      tenantId: staff.tenantId,
      tasks: {
        noticeAccess: async () => ({
          account: "alice",
          assignmentTitle: async (id) => `Task ${id}`,
        }),
      },
      isEnabled: () => true,
    };
    service = assignmentNotices({
      ...base,
      source: "event-source",
      mode: "events",
      feed: {
        async assignmentEvents(_account, after) {
          if (after === null) return { cursor: 0, events: [] };
          assert.equal(after, 0);
          return {
            cursor: 2,
            events: [
              { taskId: 33, sequence: 1 },
              { taskId: 33, sequence: 2 },
            ],
          };
        },
      },
    });
    const admit = () => {};
    assert.deepEqual(await service.list(staff, admit), { items: [] });
    assert.deepEqual(await service.list(staff, admit), {
      items: [
        { id: 10, taskId: 33, title: "Task 33" },
        { id: 11, taskId: 33, title: "Task 33" },
      ],
    });
    await service.close();
    service = assignmentNotices({ ...base, source: oldSource, feed: {} });
    assert.deepEqual(await service.list(staff, admit), {
      items: [{ id: 2, taskId: 22, title: "Task 22" }],
    });
  } finally {
    await service?.close();
    await rm(root, { recursive: true, force: true });
  }
});
