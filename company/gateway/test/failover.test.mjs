import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { employeeDirectory } from "../employees.mjs";
import { modelRegistry } from "../models.mjs";
import { startGateway } from "../server.mjs";

function launchGateway({
  home,
  tenantId,
  cpaOrigin,
  cpaKeyFile,
  port = 0,
  standby = false,
  signal,
  modelCapacity,
}) {
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("../server.mjs", import.meta.url))],
    {
      cwd: home,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        HUILIMA_GATEWAY_HOME: home,
        HUILIMA_TENANT_ID: tenantId,
        HUILIMA_PORT: String(port),
        HUILIMA_GATEWAY_STANDBY: standby ? "1" : "0",
        HUILIMA_KROUTER_ORIGIN: "http://127.0.0.1:1",
        HUILIMA_CPA_ORIGIN: cpaOrigin,
        HUILIMA_CPA_KEY_FILE: cpaKeyFile,
        ...modelCapacity,
      },
    },
  );
  const closed = once(child, "close");
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  const lines = createInterface({ input: child.stdout });
  const observedWait = Promise.withResolvers();
  const ready = (async () => {
    for await (const line of lines) {
      if (line === "Company gateway standby: waiting for owner") observedWait.resolve();
      if (line.startsWith("Company gateway ready: "))
        return line.slice("Company gateway ready: ".length);
    }
    const [code, exitSignal] = await closed;
    throw new Error(`Gateway exited before listening (${code ?? exitSignal}): ${stderr}`);
  })();
  // A contender may exit before the test awaits its readiness failure.
  ready.catch(() => {});
  const waiting = () =>
    Promise.race([
      observedWait.promise,
      ready.then(() => assert.fail("Standby served while primary held ownership")),
    ]);
  signal.addEventListener("abort", () => child.kill("SIGKILL"), { once: true });
  return { child, closed, ready, waiting };
}

test(
  "running standby takes over the original origin and session after a primary crash",
  {
    timeout: 15000,
  },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), "huilima-failover-"));
    const tenantId = "failover-fixture";
    const account = "fixture.employee";
    const password = "local-fixture-password";
    const cpaKeyFile = join(home, "service-key");
    const cpaKey = "fixture-service-key";
    const completionPath = "/v1/chat/completions";
    const firstEvent = "data: primary-started\n\n";
    const newCompletion = { id: "fresh-completion", choices: [] };
    const upstreamRequests = [];
    const processes = [];
    let upstreamStream;
    const upstream = createServer((req, res) => {
      req.resume();
      if (
        req.method === "GET" &&
        req.url === "/v1/models" &&
        req.headers.authorization === `Bearer ${cpaKey}`
      ) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
        return;
      }
      if (
        req.method !== "POST" ||
        req.url !== completionPath ||
        req.headers.authorization !== `Bearer ${cpaKey}`
      ) {
        res.writeHead(400).end();
        return;
      }
      upstreamRequests.push(req.headers.accept);
      if (req.headers.accept === "text/event-stream") {
        upstreamStream = res;
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(firstEvent);
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(newCompletion));
    });
    t.after(async () => {
      try {
        for (const { child } of processes) child.kill("SIGKILL");
        await Promise.allSettled(processes.map(({ closed }) => closed));
      } finally {
        await new Promise((done) => {
          upstream.close(done);
          upstream.closeAllConnections();
        });
        await rm(home, { recursive: true, force: true });
      }
    });

    const directory = employeeDirectory(join(home, "employees.sqlite"), tenantId);
    try {
      await directory.provision({
        employeeId: account,
        password,
        roleId: "developer",
        displayName: "Fixture",
      });
    } finally {
      directory.close();
    }
    await writeFile(cpaKeyFile, cpaKey);
    upstream.listen(0, "127.0.0.1");
    const { signal } = t;
    await once(upstream, "listening", { signal });
    const config = {
      home,
      tenantId,
      cpaKeyFile,
      cpaOrigin: `http://127.0.0.1:${upstream.address().port}`,
      signal,
    };
    const primary = launchGateway(config);
    processes.push(primary);
    const origin = await primary.ready;
    const port = Number(new URL(origin).port);
    const contender = launchGateway(config);
    processes.push(contender);
    await assert.rejects(contender.ready, /Another gateway owns this data directory/);
    const invalidCapacity = launchGateway({
      ...config,
      modelCapacity: {
        HUILIMA_MODEL_MAX_CONCURRENT: "1",
        HUILIMA_MODEL_MAX_CONCURRENT_PER_EMPLOYEE: "2",
      },
    });
    processes.push(invalidCapacity);
    await assert.rejects(invalidCapacity.ready, /Invalid model inference capacity/);
    const invalidEndpointCapacity = launchGateway({
      ...config,
      modelCapacity: { HUILIMA_MODEL_MAX_CONCURRENT_PER_ENDPOINT: "129" },
    });
    processes.push(invalidEndpointCapacity);
    await assert.rejects(invalidEndpointCapacity.ready, /Invalid model inference capacity/);
    const standby = launchGateway({
      ...config,
      port,
      standby: true,
      modelCapacity: {
        HUILIMA_MODEL_MAX_CONCURRENT: "1",
      },
    });
    processes.push(standby);
    await standby.waiting();
    const login = await fetch(`${origin}/desk/login`, {
      method: "POST",
      headers: { origin },
      body: new URLSearchParams({ account, password }),
      redirect: "manual",
      signal,
    });
    assert.equal(login.status, 303);
    const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
    assert.ok(cookie);
    await login.text();

    const complete = (stream, sessionCookie) =>
      fetch(`${origin}/desk/model-api${completionPath}`, {
        method: "POST",
        headers: {
          origin,
          ...(sessionCookie ? { cookie: sessionCookie } : {}),
          accept: stream ? "text/event-stream" : "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ model: "fixture-model", messages: [], stream }),
        signal,
      });
    const stream = await complete(true, cookie);
    assert.equal(stream.status, 200);
    assert.match(stream.headers.get("content-type"), /^text\/event-stream\b/u);
    const reader = stream.body.getReader();
    let received = "";
    while (received.length < firstEvent.length) {
      const { done, value } = await reader.read();
      assert.equal(done, false, "primary stream ended before the first event");
      received += Buffer.from(value).toString();
    }
    assert.equal(received, firstEvent);
    assert.ok(upstreamStream);
    const upstreamClosed = once(upstreamStream, "close", { signal });
    assert.equal(primary.child.kill("SIGKILL"), true);
    const [[code, exitSignal]] = await Promise.all([
      primary.closed,
      assert.rejects(reader.read(), TypeError),
      upstreamClosed,
    ]);
    assert.equal(code, null);
    assert.equal(exitSignal, "SIGKILL");
    assert.equal(await standby.ready, origin);
    const anonymous = await complete(false);
    assert.equal(anonymous.status, 401);
    await anonymous.json();
    const recovered = await complete(false, cookie);
    assert.equal(recovered.status, 200);
    assert.deepEqual(await recovered.json(), newCompletion);
    const standbyStream = await complete(true, cookie);
    assert.equal(standbyStream.status, 200);
    const limitedAfterTakeover = await complete(false, cookie);
    assert.equal(limitedAfterTakeover.status, 429);
    assert.equal(limitedAfterTakeover.headers.get("retry-after"), "1");
    await limitedAfterTakeover.body.cancel();
    upstreamStream.end();
    await standbyStream.text();
    assert.deepEqual(upstreamRequests, [
      "text/event-stream",
      "application/json",
      "text/event-stream",
    ]);
  },
);

test(
  "interrupted standby exits its wait and startup failure releases ownership",
  { timeout: 10000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "huilima-owner-"));
    const config = { home: directory, tenantId: "local", krouterOrigin: "http://127.0.0.1:1" };
    const primary = await startGateway({ ...config, port: 0 });
    const blocker = createServer();
    let recovered;
    t.after(async () => {
      await recovered?.close();
      await primary.close();
      await new Promise((done) => blocker.close(done));
      await rm(directory, { recursive: true, force: true });
    });
    const port = Number(new URL(primary.origin).port);
    const controller = new AbortController();
    const pending = startGateway(
      { ...config, port, standby: true },
      {
        signal: controller.signal,
        onWaiting: () => controller.abort(),
      },
    );
    await assert.rejects(pending, { name: "AbortError" });
    const health = await fetch(`${primary.origin}/healthz`, { signal: t.signal });
    assert.equal(health.status, 200);
    await health.text();
    await primary.close();
    blocker.listen(port, "127.0.0.1");
    await once(blocker, "listening", { signal: t.signal });
    await assert.rejects(startGateway({ ...config, port }), { code: "EADDRINUSE" });
    recovered = await startGateway({ ...config, port: 0 });
    const response = await fetch(`${recovered.origin}/healthz`, { signal: t.signal });
    assert.equal(response.status, 200);
    await response.text();
  },
);

test(
  "deployed capacity admits 128 streams to a single endpoint and keeps the directory available",
  { timeout: 30000 },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), "huilima-capacity-"));
    const tenantId = "capacity-fixture";
    const password = randomBytes(20).toString("hex");
    const employees = Array.from({ length: 17 }, (_, index) => `fixture.employee-${index}`);
    const models = ["primary", "secondary"];
    const active = new Set();
    let upstreamRetryAfter;
    const upstream = createServer((req, res) => {
      req.resume();
      const [, endpoint, , action] = req.url.split("/");
      if (!models.includes(endpoint)) return res.writeHead(404).end();
      if (action === "models") {
        return res
          .writeHead(200, { "Content-Type": "application/json" })
          .end(JSON.stringify({ data: [{ id: endpoint }] }));
      }
      if (endpoint === "secondary") {
        return res
          .writeHead(429, {
            "Set-Cookie": "unexpected=1",
            ...(upstreamRetryAfter === undefined ? {} : { "Retry-After": upstreamRetryAfter }),
          })
          .end("upstream detail");
      }
      active.add(res);
      res.once("close", () => active.delete(res));
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write("data: ready\n\n");
    });
    let gateway;
    t.after(async () => {
      gateway?.child.kill("SIGKILL");
      await gateway?.closed;
      await new Promise((resolve) => {
        upstream.close(resolve);
        upstream.closeAllConnections();
      });
      await rm(home, { recursive: true, force: true });
    });
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening", { signal: t.signal });
    const directory = employeeDirectory(join(home, "employees.sqlite"), tenantId);
    try {
      for (const employeeId of employees) {
        await directory.provision({
          employeeId,
          password,
          roleId: "staff",
          displayName: employeeId,
        });
      }
      const registry = modelRegistry(directory.db, tenantId);
      for (const id of models) {
        registry.putEndpoint({
          endpoint: `http://127.0.0.1:${upstream.address().port}/${id}`,
          protocols: ["chat-completions"],
          models: [id],
        });
      }
    } finally {
      directory.close();
    }
    gateway = launchGateway({
      home,
      tenantId,
      signal: t.signal,
      modelCapacity: {
        HUILIMA_MODEL_MAX_CONCURRENT: "128",
        HUILIMA_MODEL_MAX_CONCURRENT_PER_EMPLOYEE: "128",
        HUILIMA_MODEL_MAX_CONCURRENT_PER_ENDPOINT: "128",
      },
    });
    const origin = await gateway.ready;
    const cookies = [];
    for (const account of employees) {
      const login = await fetch(`${origin}/desk/login`, {
        method: "POST",
        headers: { origin },
        body: new URLSearchParams({ account, password }),
        redirect: "manual",
        signal: t.signal,
      });
      assert.equal(login.status, 303);
      cookies.push(login.headers.get("set-cookie").split(";", 1)[0]);
      await login.body.cancel();
    }
    const api = `${origin}/desk/model-api/v1`;
    const messages = [{ role: "user", content: "fixture content ".repeat(16_384) }];
    const send = (employee, model, signal = t.signal) =>
      fetch(`${api}/chat/completions`, {
        method: "POST",
        headers: { origin, cookie: cookies[employee], "Content-Type": "application/json" },
        body: JSON.stringify({ model, stream: true, messages }),
        signal,
      });
    const retryDate = new Date(Date.now() + 60_000).toUTCString();
    for (const [value, expected] of [
      [undefined, null],
      ["37", "37"],
      [retryDate, retryDate],
      ["1, 2", null],
    ]) {
      upstreamRetryAfter = value;
      const response = await send(16, "secondary");
      assert.equal(response.status, 429);
      assert.equal(response.headers.get("retry-after"), expected);
      assert.equal(response.headers.get("set-cookie"), null);
      assert.equal((await response.json()).error.message, "模型服务暂不可用。");
    }
    const cancel = new AbortController();
    const first = await send(0, "primary", AbortSignal.any([t.signal, cancel.signal]));
    assert.equal(first.status, 200);
    const [firstUpstream] = active;
    const indices = Array.from({ length: 16 }, (_, index) => index);
    const open = (indices, countFor) =>
      Promise.all(
        indices.flatMap((employee) =>
          Array.from({ length: countFor(employee) }, () => send(employee, "primary")),
        ),
      );
    const initial = await open(indices.slice(0, 8), (employee) => (employee === 0 ? 5 : 6));
    assert.ok(initial.every(({ status }) => status === 200));
    assert.equal(active.size, 48);
    const rest = await open(indices, (employee) => (employee < 8 ? 2 : 8));
    assert.ok(rest.every(({ status }) => status === 200));
    assert.equal(active.size, 128);
    for (const model of models) {
      const response = await send(16, model);
      assert.equal(response.status, 429);
      assert.equal(response.headers.get("retry-after"), "1");
      assert.equal((await response.json()).error.message, "模型请求过多，请稍后再试。");
    }
    const catalog = await fetch(`${api}/models`, {
      headers: { cookie: cookies[16] },
      signal: t.signal,
    });
    assert.equal(catalog.status, 200);
    assert.deepEqual(
      (await catalog.json()).data.map(({ id }) => id),
      models,
    );
    const health = await fetch(`${origin}/healthz`, { signal: t.signal });
    assert.equal(health.status, 200);
    assert.equal(await health.text(), "ok");
    const cancelled = once(firstUpstream, "close", { signal: t.signal });
    cancel.abort();
    await cancelled;
    const replacement = await send(16, "primary");
    assert.equal(replacement.status, 200);
    assert.equal(active.size, 128);
    for (const stream of active) stream.end("data: [DONE]\n\n");
    await Promise.all(
      [...initial, ...rest, replacement].map(async (response) => {
        assert.equal(await response.text(), "data: ready\n\ndata: [DONE]\n\n");
      }),
    );
  },
);
