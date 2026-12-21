import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { employeeDirectory } from "../employees.mjs";
import { startGateway } from "../server.mjs";

test(
  "standby waits for a draining model stream and preserves the employee session",
  { timeout: 6000 },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), "huilima-restart-"));
    const tenantId = "restart-fixture";
    const login = { employeeId: "fixture.employee", password: "local-fixture-password" };
    const directory = employeeDirectory(join(home, "employees.sqlite"), tenantId);
    try {
      await directory.provision({ ...login, roleId: "developer", displayName: "Fixture" });
    } finally {
      directory.close();
    }
    let stopStream;
    const streamStopped = new Promise((done) => {
      stopStream = done;
    });
    const upstream = createServer((req, res) => {
      req.resume();
      if (req.method === "GET" && req.url === "/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
        return;
      }
      res.once("close", stopStream);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write("data: fixture-start\n\n");
    });
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening");
    let gateway, takeover;
    const standbyStartup = new AbortController();
    t.after(async () => {
      standbyStartup.abort();
      await gateway?.close();
      if (takeover)
        await takeover.then(
          (standby) => standby.close(),
          () => {},
        );
      await new Promise((done) => {
        upstream.close(done);
        upstream.closeAllConnections();
      });
      await rm(home, { recursive: true, force: true });
    });
    const cpaOrigin = `http://127.0.0.1:${upstream.address().port}`;
    const cpaKeyFile = join(home, "service-key");
    await writeFile(cpaKeyFile, "fixture-service-key");
    const config = {
      home,
      tenantId,
      krouterOrigin: "http://127.0.0.1:1",
      cpaOrigin,
      cpaKeyFile,
      port: 0,
    };
    gateway = await startGateway(config, { drainTimeoutMs: 500 });
    const { origin } = gateway;
    const response = await fetch(`${origin}/desk/login`, {
      method: "POST",
      headers: { origin },
      body: new URLSearchParams({ account: login.employeeId, password: login.password }),
      redirect: "manual",
    });
    assert.equal(response.status, 303);
    const cookie = response.headers.get("set-cookie").split(";", 1)[0];
    await response.text();
    const stream = await fetch(`${origin}/desk/model-api/v1/chat/completions`, {
      method: "POST",
      headers: { origin, cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "fixture-model", messages: [], stream: true }),
    });
    assert.equal(stream.status, 200);
    const reader = stream.body.getReader();
    assert.match(Buffer.from((await reader.read()).value).toString(), /fixture-start/u);
    const port = Number(new URL(origin).port);
    const waiting = Promise.withResolvers();
    const closing = gateway.close();
    assert.equal(gateway.close(), closing);
    takeover = startGateway(
      { ...config, port, standby: true },
      {
        signal: standbyStartup.signal,
        onWaiting: waiting.resolve,
      },
    );
    await Promise.race([
      waiting.promise,
      takeover.then(() => assert.fail("Standby skipped the active owner's drain")),
    ]);
    const ending = assert.rejects(reader.read());
    await Promise.all([closing, streamStopped, ending]);
    gateway = await takeover;
    assert.equal(gateway.origin, origin);
    const session = await fetch(`${gateway.origin}/desk/`, { headers: { cookie } });
    assert.equal(session.status, 200);
    assert.match(await session.text(), /Fixture/u);
  },
);
