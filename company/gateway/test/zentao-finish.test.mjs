import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { employeeDirectory } from "../employees.mjs";
import { startGateway } from "../server.mjs";
import { verifyZenTaoDatabase, zenTaoDatabaseTasks } from "../zentao-database.mjs";

const bin = process.env.MARIADB_BIN_FOR_ZENTAO;
const secret = () => randomBytes(24).toString("hex");

async function startDatabase(context, root) {
  const { createConnection } = await import("mysql2/promise");
  const data = join(root, "data");
  const windows = process.platform === "win32";
  const binary = (name) => join(bin, name + (windows ? ".exe" : ""));
  await promisify(execFile)(binary("mariadb-install-db"), [
    ...windows ? [] : ["--no-defaults"], "--datadir=" + data,
  ], { windowsHide: true, timeout: 30000 });
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  const config = { host: "127.0.0.1", port, database: "isolated", user: "fixture", password: secret() };
  const init = join(root, "init.sql"), log = join(root, "db.log");
  await writeFile(init, [
    "CREATE DATABASE isolated CHARACTER SET utf8mb4;",
    "CREATE USER 'fixture'@'127.0.0.1' IDENTIFIED BY '" + config.password + "';",
    "GRANT ALL ON isolated.* TO 'fixture'@'127.0.0.1';",
  ].join("\n") + "\n", { mode: 0o600 });
  const server = spawn(binary("mariadbd"), [
    "--no-defaults", "--datadir=" + data, "--port=" + port, "--bind-address=127.0.0.1",
    "--skip-name-resolve", "--log-error=" + log, "--init-file=" + init,
    ...windows ? [] : ["--socket=" + join(root, "db.sock")],
  ], { windowsHide: true, stdio: "ignore" });
  const stopped = once(server, "exit");
  context.after(async () => {
    server.kill();
    await stopped;
  });
  for (let attempt = 0; ; attempt++) {
    const text = await readFile(log, "utf8").catch(() => "");
    if (text.includes("ready for connections") && text.includes("port: " + port)) break;
    if (attempt >= 200 || server.exitCode !== null) throw new Error("Disposable MariaDB failed to start");
    await sleep(100);
  }
  const client = await createConnection(config);
  context.after(() => client.end());
  return { config, query: async (sql) => (await client.query(sql))[0] };
}

test("gateway finishes isolated ZenTao tasks with verified QA and exactly one effort record",
  { skip: !bin, timeout: 90000 }, async (context) => {
    const root = await mkdtemp(join(tmpdir(), "vm-zt-finish-"));
    try {
      await context.test("temporary MariaDB", async (database) => {
        const { config, query } = await startDatabase(database, root);
        for (const engine of ["MyISAM", "InnoDB"]) await database.test(engine, async (run) => {
          const prefix = engine.toLowerCase() + "_";
          const sql = (text) => query(text.replaceAll("zt_", prefix));
          const definitions = {
            user: "id int primary key, account varchar(30), realname varchar(30), deleted enum('0','1'), locked datetime",
            task: "id int primary key, parent int default 0, project int default 1, story int default 1, fromBug int default 0, name varchar(255), type varchar(20), status varchar(10), pri int, assignedTo varchar(30), assignedDate datetime, openedBy varchar(30), deadline date, estStarted date, realStarted datetime, estimate float, consumed float, `left` float, `desc` text, deleted enum('0','1'), subStatus varchar(30) default '', lastEditedDate datetime, lastEditedBy varchar(30), finishedBy varchar(30), finishedDate datetime",
            team: "id int primary key auto_increment, root int, type varchar(30), account varchar(30)",
            story: "id int primary key, product int",
            action: "id int primary key auto_increment, objectType varchar(30), objectID int, product varchar(255), project int, actor varchar(100), action varchar(30), date datetime, comment text, extra text",
            history: "id int primary key auto_increment, action int, field varchar(30), old text, new text, diff text",
            taskestimate: "id int primary key auto_increment, task int, date date, `left` float, consumed float, account varchar(30), work text",
          };
          for (const [name, fields] of Object.entries(definitions))
            await sql("CREATE TABLE zt_" + name + " (" + fields + ") ENGINE=" + engine);
          await sql("INSERT INTO zt_story VALUES (1, 9)");
          const home = await mkdtemp(join(root, "home-"));
          const directory = employeeDirectory(join(home, "employees.sqlite"), "sample");
          const credentials = secret();
          const mappings = [];
          for (const [index, employeeId] of ["dev", "first", "second", "other", "outside"].entries()) {
            const roleId = ["dev", "other"].includes(employeeId) ? "研发" : "测试";
            await directory.provision({ employeeId, roleId, displayName: employeeId, password: credentials });
            const account = employeeId + ".zt";
            mappings.push({ employeeId, account });
            await sql(`INSERT INTO zt_user VALUES (${index + 1}, '${account}', '${employeeId}', '0', NULL)`);
            if (employeeId !== "outside")
              await sql(`INSERT INTO zt_team(root,type,account) VALUES(1,'project','${account}')`);
          }
          for (const id of [41, 42, 43, 44])
            await sql(`INSERT INTO zt_task(id,name,status,assignedTo,openedBy,consumed,\`left\`,deleted) VALUES
              (${id},'fixture','doing','dev.zt','first.zt',1.25,2,'0')`);
          await sql("UPDATE zt_task SET parent=41 WHERE id=43");
          const verified = await verifyZenTaoDatabase({ ...config, prefix, mappings, writable: false, finish: true });
          const basic = zenTaoDatabaseTasks({ config: { ...verified, writable: true, finish: false }, nativePage: () => "" });
          assert.deepEqual((await basic.get({ employeeId: "dev" }, 42)).actions, ["edit"]);
          await assert.rejects(basic.act({ employeeId: "dev" }, 42, "finish"), { status: 403 });
          directory.saveZentaoDatabaseConfig({ database: verified, base: "" });
          directory.setTaskChannel("zentao");
          const gateway = await startGateway({ home, tenantId: "sample", port: 0, krouterOrigin: "http://127.0.0.1:1" });
          run.after(async () => { await gateway.close(); directory.close(); });
          const session = await directory.login("dev", credentials);
          const request = async (id, fields) => {
            const response = await fetch(gateway.origin + "/desk/tasks/" + id + (fields ? "/finish" : ""), {
              method: fields ? "POST" : "GET",
              headers: { "x-valimart-session": session, accept: "application/json", "content-type": "application/json" },
              body: JSON.stringify(fields),
            });
            return { status: response.status, data: await response.json() };
          };
          for (const id of [41, 43]) assert.deepEqual((await request(id)).data.forms, []);
          const read = async (id) => (await request(id)).data.forms.find((form) => form.id === "finish");
          const form = await read(42);
          assert.ok(form);
          const selector = form.fields.find((field) => field.name === "assignedTo");
          assert.deepEqual(selector.options.map((item) => item.value), ["first.zt", "second.zt"]);
          assert.equal(selector.value, "first.zt");
          const fields = {
            revision: form.fields.find((field) => field.name === "revision").value,
            currentConsumed: 0.75, realStarted: "2026-11-01 09:00:31", finishedDate: "2026-11-01T10:00:12",
            comment: "验收 <img> & 记录",
          };
          assert.equal((await request(42, { ...fields, status: "done" })).status, 400);
          assert.equal((await request(42, { ...fields, finishedDate: "2026-11-01T09:00:30" })).status, 400);
          for (const assignedTo of ["other.zt", "outside.zt", "dev.zt"])
            assert.equal((await request(42, { ...fields, assignedTo })).status, 409);
          assert.equal((await request(42, { ...fields, currentConsumed: -1 })).status, 400);
          assert.equal((await request(42, { ...fields, revision: "0".repeat(64) })).status, 409);
          const change = (employeeId, roleId) => directory.updateProfile(employeeId, {
            ...directory.profile(employeeId), roleId,
          }, () => true);
          change("first", "开发");
          assert.equal((await request(42, { ...fields, assignedTo: "first.zt" })).status, 409);
          await sql("UPDATE zt_user SET locked=now() WHERE id=3");
          assert.equal((await request(42, fields)).status, 409);
          await sql("UPDATE zt_user SET locked=NULL WHERE id=3");
          const results = await Promise.all([request(42, fields), request(42, fields)]);
          assert.equal(results.filter((result) => result.status === 200).length, 1);
          assert.ok(results.some((result) => [404, 409].includes(result.status)));
          assert.deepEqual(results.find((result) => result.status === 200).data,
            { kind: "saved", status: "done", assignedTo: "second.zt" });
          assert.equal((await request(42, fields)).status, 404);
          assert.deepEqual(await sql("SELECT CAST(realStarted AS CHAR) AS started, CAST(finishedDate AS CHAR) AS finished FROM zt_task WHERE id=42"),
            [{ started: "2026-11-01 09:00:31", finished: "2026-11-01 10:00:12" }]);
          assert.deepEqual(await sql("SELECT status,assignedTo,finishedBy,consumed,`left` FROM zt_task WHERE id=42"),
            [{ status: "done", assignedTo: "second.zt", finishedBy: "dev.zt", consumed: 2, left: 0 }]);
          assert.deepEqual(await sql("SELECT account,task,consumed FROM zt_taskestimate"),
            [{ account: "dev.zt", task: 42, consumed: 0.75 }]);
          const actions = await sql("SELECT action,actor,product,comment FROM zt_action");
          assert.equal(actions.length, 1);
          assert.equal(actions[0].product, ",9,");
          assert.equal(actions[0].action, "finished");
          assert.doesNotMatch(actions[0].comment, /<img>/);
          assert.equal((await sql("SELECT new FROM zt_history WHERE field='assignedTo'"))[0].new, "second.zt");
          const extra = await read(44);
          const revision = extra.fields.find((field) => field.name === "revision").value;
          await sql("CREATE TRIGGER reject_audit BEFORE INSERT ON zt_action FOR EACH ROW SIGNAL SQLSTATE '45000'");
          const failure = await request(44, { ...fields, revision });
          assert.equal(failure.status, 502);
          if (engine === "MyISAM") assert.match(failure.data.message, /已完成.*勿重复/);
          assert.equal((await sql("SELECT status FROM zt_task WHERE id=44"))[0].status, engine === "InnoDB" ? "doing" : "done");
          await sql("DROP TRIGGER reject_audit");
        });
      });
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });
