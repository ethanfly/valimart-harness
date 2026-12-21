// Disposable MySQL Community Server fixture, never an externally supplied connection/DSN.
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

const exec = promisify(execFile);
const fixtureDb = "feed_fixture";
const credential = () => randomBytes(24).toString("hex");

async function freshPort() {
  const server = createServer();
  await new Promise((resolve, reject) =>
    server.once("error", reject).listen(0, "127.0.0.1", resolve),
  );
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  return port;
}

// Load official table definitions and indexes into the disposable database.
async function sourceSchema(source) {
  if ((await readFile(join(source, "VERSION"), "utf8")).trim() !== "22.7")
    throw new Error("Expected ZenTao 22.7");
  const schema = await readFile(join(source, "db", "zentao.sql"), "utf8");
  return ["zt_action", "zt_history", "zt_task"]
    .map((table) => {
      const block = schema
        .split(`-- DROP TABLE IF EXISTS \`${table}\`;`)[1]
        ?.split("-- DROP TABLE")[0]
        .trim();
      if (
        !block?.startsWith(`CREATE TABLE IF NOT EXISTS \`${table}\``) ||
        !block.includes("ENGINE=InnoDB;")
      )
        throw new Error("Unexpected source DDL");
      return block.replaceAll(/\s+/g, " ").replaceAll("; ", ";\n");
    })
    .join("\n");
}

// Double-check the owned datadir AFTER authentication and BEFORE executing fixture SQL.
const fixtureSql = `try {
  $r=json_decode(fgets(STDIN),true,16,JSON_THROW_ON_ERROR);
  $db=new PDO('mysql:host=127.0.0.1;port='.$r['port'].';dbname=feed_fixture;charset=utf8mb4', $r['user'], $r['password'], [PDO::ATTR_TIMEOUT=>3]);
  $owned=realpath($r['data']); if($owned===false || realpath($db->query('SELECT @@datadir')->fetchColumn()) !== $owned) exit(2);
  if($r['hold']) $db->beginTransaction();
  $db->exec($r['sql']);
  if($r['hold']) {
    fwrite(STDOUT, "ready\n"); fflush(STDOUT);
    if(trim(fgets(STDIN) ?: '') === 'commit') $db->commit();
    else $db->rollBack();
  }
} catch(PDOException $e) { fwrite(STDERR, 'MySQL error '.($e->errorInfo[1] ?? 0)); exit(1); }`;

async function removeFixture(root, parent) {
  const owned = await realpath(root);
  if (dirname(owned) !== parent || !basename(owned).startsWith("zentao-feed-") || owned !== root)
    throw new Error("Unsafe fixture cleanup path");
  await rm(owned, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

export async function withFreshMysql(
  binary,
  source,
  run,
  { snapshot = false, events = false } = {},
) {
  if (!isAbsolute(binary) || !isAbsolute(source)) throw new Error("Absolute local paths required");
  const schema = await sourceSchema(source);
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(join(parent, "zentao-feed-"));
  const data = join(root, "data");
  const writer = credential();
  const reader = credential();
  let processHandle, stopped;
  try {
    const port = await freshPort();
    const args = [
      "--no-defaults",
      `--basedir=${dirname(dirname(binary))}`,
      `--datadir=${data}`,
      `--tmpdir=${root}`,
    ];
    await exec(binary, [...args, "--initialize-insecure"], {
      cwd: root,
      windowsHide: true,
      timeout: 90000,
    });
    // The two tables precede reader grants. Submit routines and triggers whole through PDO after startup.
    const eventSchema = events
      ? (await readFile(new URL("../install-events.mysql.sql", import.meta.url), "utf8"))
          .replace(/^--[^\n]*\n/m, "")
          .split(/^DELIMITER .*$/m)
          .flatMap((part, index) => part.split(index === 1 ? "$$" : ";"))
          .map((statement) => statement.trim().replaceAll(/\s+/g, " "))
          .filter(Boolean)
          .map((statement) => `${statement};`)
      : [];
    const init = join(root, "init.sql");
    await writeFile(
      init,
      [
        `ALTER USER 'root'@'localhost' IDENTIFIED BY '${credential()}';`,
        `CREATE DATABASE ${fixtureDb} CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;`,
        `USE ${fixtureDb};`,
        schema,
        ...eventSchema.slice(0, 2),
        `CREATE USER 'fixture_writer'@'127.0.0.1' IDENTIFIED BY '${writer}';`,
        `CREATE USER 'feed_reader'@'127.0.0.1' IDENTIFIED BY '${reader}';`,
        `GRANT ALL ON ${fixtureDb}.* TO 'fixture_writer'@'127.0.0.1';`,
        ...(events
          ? [
              `GRANT SELECT (recipient,seq) ON ${fixtureDb}.huilima_assignment_head TO 'feed_reader'@'127.0.0.1';`,
              `GRANT SELECT (recipient,seq,task) ON ${fixtureDb}.huilima_assignment_event TO 'feed_reader'@'127.0.0.1';`,
            ]
          : []),
        ...(snapshot
          ? [
              `GRANT SELECT (id,assignedTo,deleted) ON ${fixtureDb}.zt_task TO 'feed_reader'@'127.0.0.1';`,
            ]
          : [
              `GRANT SELECT (id,objectType,objectID,action,extra) ON ${fixtureDb}.zt_action TO 'feed_reader'@'127.0.0.1';`,
              `GRANT SELECT (action,field,\`old\`,\`new\`) ON ${fixtureDb}.zt_history TO 'feed_reader'@'127.0.0.1';`,
            ]),
      ].join("\n") + "\n",
      { mode: 0o600 },
    );
    const log = join(root, "server.log");
    processHandle = spawn(
      binary,
      [
        ...args,
        ...(process.platform === "win32"
          ? ["--no-monitor"]
          : [`--socket=${join(root, "mysql.sock")}`]),
        `--port=${port}`,
        "--bind-address=127.0.0.1",
        "--mysqlx=OFF",
        "--skip-log-bin",
        "--skip-name-resolve",
        "--secure-file-priv=NULL",
        `--init-file=${init}`,
        `--log-error=${log}`,
      ],
      { cwd: root, stdio: "ignore", windowsHide: true },
    );
    stopped = new Promise((resolve) => processHandle.once("error", resolve).once("close", resolve));
    // If another process takes our ephemeral port, our server fails; never probe that port.
    for (let i = 0; ; i++) {
      const lines = (await readFile(log, "utf8").catch(() => "")).split("\n");
      if (lines.some((l) => l.includes("ready for connections.") && l.includes(`port: ${port} `)))
        break;
      if (i >= 300 || processHandle.exitCode !== null || processHandle.signalCode !== null)
        throw new Error("Owned mysqld did not become ready on its fresh port");
      await sleep(100);
    }
    const config = { port, database: fixtureDb, user: "feed_reader", password: reader };
    function startSql(statement, asReader, hold) {
      const { promise: done, resolve, reject } = Promise.withResolvers();
      const child = execFile(
        "php",
        ["-r", fixtureSql],
        { windowsHide: true, timeout: 15000 },
        (error, _, stderr) => {
          if (error) reject(new Error(stderr || "Fixture datadir/operation failed"));
          else resolve();
        },
      );
      child.stdin.on("error", reject);
      const input = `${JSON.stringify({
        port,
        data,
        user: asReader ? config.user : "fixture_writer",
        password: asReader ? reader : writer,
        sql: statement,
        hold,
      })}\n`;
      if (hold) child.stdin.write(input);
      else child.stdin.end(input);
      return { child, done };
    }
    function sql(statement, asReader = false) {
      return startSql(statement, asReader, false).done;
    }
    async function transaction(statement, beforeCommit) {
      const { child, done } = startSql(statement, false, true);
      try {
        await Promise.race([
          new Promise((resolve) => child.stdout.once("data", resolve)),
          done.then(() => {
            throw new Error("Fixture transaction exited before it was ready");
          }),
        ]);
        child.stdin.end((await beforeCommit()) === "commit" ? "commit\n" : "rollback\n");
        await done;
      } finally {
        if (!child.stdin.writableEnded) child.stdin.end();
        await done.catch(() => {});
      }
    }
    try {
      await sql("SELECT 1");
    } catch (error) {
      const lines = (await readFile(log, "utf8"))
        .split("\n")
        .filter((line) => line.includes("[ERROR]"));
      const diagnostic = lines
        .join("\n")
        .replaceAll(writer, "[fixture secret]")
        .replaceAll(reader, "[fixture secret]");
      throw new Error(diagnostic || error.message, { cause: error });
    }
    for (const statement of eventSchema.slice(2)) await sql(statement);
    await rm(init);
    await run(config, sql, transaction);
  } finally {
    if (processHandle) {
      processHandle.kill();
      await stopped;
    }
    await removeFixture(root, parent);
  }
}
