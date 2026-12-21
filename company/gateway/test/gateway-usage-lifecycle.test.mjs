import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Writable } from "node:stream";
import test from "node:test";
import { createModelApi } from "../model-api.mjs";
import { USAGE_MODELS, startUsageGateway, usageSnapshot, waitForUsage } from "./usage-fixture.mjs";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test(
  "gateway close settles an active SSE request as cancelled exactly once and the reopened ledger keeps it",
  { timeout: 60000 },
  async (t) => {
    const fixture = await startUsageGateway(t, { drainTimeoutMs: 500 });
    const alice = await fixture.loginEmployee(fixture.alice);

    const response = await fixture.infer(alice, "/v1/chat/completions", USAGE_MODELS.slow);
    assert.equal(response.status, 200);
    const reader = response.body.getReader();
    const first = await reader.read();
    assert.equal(first.done, false, "the SSE response must be actively streaming before close");

    await fixture.closeGateway();
    await fixture.upstream.waitForClosed(
      (record) =>
        record.path === "/v1/chat/completions" &&
        record.body.toString("utf8").includes(USAGE_MODELS.slow),
      5000,
    );

    // 网关 close() 已关闭原账本连接；这里重新打开同一 SQLite 文件读取终态。
    const usage = await waitForUsage(
      fixture.home,
      fixture.tenantId,
      (snapshot) => snapshot.totals.requestCount === 1 && snapshot.totals.cancelledCount === 1,
      5000,
    );
    assert.equal(usage.totals.successCount, 0);
    assert.equal(usage.totals.failureCount, 0);
    assert.equal(usage.totals.usageRequestCount, 0);
    assert.equal(usage.totals.inputTokens, 0);
    assert.equal(usage.totals.outputTokens, 0);
    assert.equal(usage.byModel.length, 1);
    assert.equal(usage.byModel[0].model, USAGE_MODELS.slow);
    assert.equal(usage.byModel[0].protocol, "chat-completions");
    assert.equal(usage.byModel[0].requestCount, 1);
    assert.equal(usage.byModel[0].cancelledCount, 1);

    const reopened = await usageSnapshot(fixture.home, fixture.tenantId);
    assert.equal(reopened.all.totals.requestCount, 1);
    assert.equal(reopened.all.totals.cancelledCount, 1);
    assert.equal(reopened.summary.cancelledCount, 1);
  },
);

test(
  "store=true Responses JSON and continuation succeed with upstream bytes and confirmed tokens",
  { timeout: 60000 },
  async (t) => {
    const fixture = await startUsageGateway(t);
    const alice = await fixture.loginEmployee(fixture.alice);

    const response = await fixture.infer(alice, "/v1/responses", USAGE_MODELS.responsesStore, {
      input: "lifecycle store response",
      store: true,
    });
    assert.equal(response.status, 200);
    assert.deepEqual(
      Buffer.from(await response.arrayBuffer()),
      fixture.upstream.bytesFor(USAGE_MODELS.responsesStore),
    );

    const sent = fixture.upstream.requests.find(({ path }) => path === "/v1/responses");
    assert.ok(sent, "the owned response request must reach the upstream");
    assert.equal(JSON.parse(sent.body.toString("utf8")).store, true);

    // 继续请求依赖首条 store=true 响应的归属登记；登记失败会返回 404，而不是 200。
    const continued = await fixture.infer(alice, "/v1/responses", USAGE_MODELS.responsesStore, {
      input: "lifecycle continuation",
      store: true,
      previous_response_id: "resp_lifecycle",
    });
    assert.equal(continued.status, 200);
    assert.deepEqual(
      Buffer.from(await continued.arrayBuffer()),
      fixture.upstream.bytesFor(USAGE_MODELS.responsesStore),
    );
    const sentResponses = fixture.upstream.requests.filter(({ path }) => path === "/v1/responses");
    assert.equal(sentResponses.length, 2);
    assert.equal(
      JSON.parse(sentResponses[1].body.toString("utf8")).previous_response_id,
      "resp_lifecycle",
    );

    const usage = await waitForUsage(
      fixture.home,
      fixture.tenantId,
      (snapshot) => snapshot.totals.requestCount === 2,
    );
    assert.equal(usage.totals.successCount, 2);
    assert.equal(usage.totals.failureCount, 0);
    assert.equal(usage.totals.cancelledCount, 0);
    assert.equal(usage.totals.usageRequestCount, 2);
    assert.equal(usage.totals.cacheUsageRequestCount, 1);
    assert.equal(usage.totals.inputTokens, 26);
    assert.equal(usage.totals.outputTokens, 10);
    assert.equal(usage.totals.cacheReadInputTokens, 3);
    assert.equal(usage.totals.cacheCreationInputTokens, 0);
    assert.equal(usage.byModel.length, 1);
    assert.equal(usage.byModel[0].model, USAGE_MODELS.responsesStore);
    assert.equal(usage.byModel[0].protocol, "responses");
    assert.equal(usage.byModel[0].requestCount, 2);
  },
);

test(
  "client abort before the outbound request creates no usage row",
  { timeout: 60000 },
  async (t) => {
    const fixture = await startUsageGateway(t);
    const alice = await fixture.loginEmployee(fixture.alice);

    let pulled;
    const firstPull = new Promise((resolve) => {
      pulled = resolve;
    });
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"model":"usage-json","stream":true'));
      },
      pull() {
        pulled();
        return new Promise(() => {});
      },
    });
    const controller = new AbortController();
    const pending = fixture.request("/desk/model-api/v1/chat/completions", {
      method: "POST",
      duplex: "half",
      headers: {
        cookie: alice,
        origin: fixture.origin,
        "content-type": "application/json",
      },
      body,
      signal: controller.signal,
    });
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("request body was never pulled by fetch")), 5000);
      timer.unref();
    });
    try {
      await Promise.race([firstPull, timeout]);
    } finally {
      clearTimeout(timer);
    }
    controller.abort();
    await pending.then((response) => response.body?.cancel()).catch(() => {});

    assert.equal(
      fixture.upstream.inferenceRequests().length,
      0,
      "aborted request body must not be forwarded",
    );

    const completed = await fixture.infer(alice, "/v1/chat/completions", USAGE_MODELS.json);
    assert.equal(completed.status, 200);
    await completed.arrayBuffer();

    const usage = await waitForUsage(
      fixture.home,
      fixture.tenantId,
      (snapshot) => snapshot.totals.requestCount === 1,
    );
    assert.equal(usage.totals.successCount, 1);
    assert.equal(usage.totals.cancelledCount, 0);
    assert.equal(usage.totals.failureCount, 0);
    assert.equal(usage.byModel.length, 1);
    assert.equal(usage.byModel[0].model, USAGE_MODELS.json);
    assert.equal(fixture.upstream.inferenceRequests().length, 1);
  },
);

test(
  "video creation interrupted by the client records one cancelled request",
  { timeout: 60000 },
  async (t) => {
    const fixture = await startUsageGateway(t, { drainTimeoutMs: 500 });
    const alice = await fixture.loginEmployee(fixture.alice);

    const controller = new AbortController();
    const pending = fixture.request("/desk/model-api/v1/videos", {
      method: "POST",
      headers: {
        cookie: alice,
        origin: fixture.origin,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({ model: USAGE_MODELS.video, prompt: "lifecycle video" }),
      signal: controller.signal,
    });
    await fixture.upstream.waitForRequest(
      (record) => record.method === "POST" && record.path === "/v1/videos",
      5000,
    );

    controller.abort();
    await pending.then((response) => response.body?.cancel()).catch(() => {});

    const usage = await waitForUsage(
      fixture.home,
      fixture.tenantId,
      (snapshot) => snapshot.totals.requestCount === 1 && snapshot.totals.cancelledCount === 1,
      10000,
    );
    assert.equal(usage.totals.successCount, 0);
    assert.equal(usage.totals.failureCount, 0);
    assert.equal(usage.totals.usageRequestCount, 0);
    assert.equal(usage.totals.inputTokens, 0);
    assert.equal(usage.totals.outputTokens, 0);
    assert.equal(usage.byModel.length, 1);
    assert.equal(usage.byModel[0].protocol, "video");
    assert.equal(usage.byModel[0].requestCount, 1);
    assert.equal(usage.byModel[0].cancelledCount, 1);
    assert.equal(fixture.upstream.inferenceRequests().length, 1);

    await fixture.upstream.waitForClosed(
      (record) => record.method === "POST" && record.path === "/v1/videos",
      5000,
    );
  },
);

for (const beforeFirstChunk of [true, false]) {
  test(
    `a silent SSE response is explicitly cancelled on disconnect ${beforeFirstChunk ? "before" : "after"} its first chunk`,
    { timeout: 5000 },
    async () => {
      const api = createModelApi({ concurrent: 1, perEndpoint: 1 });
      const origin = "http://gateway.test";
      const endpoint = "http://upstream.invalid";
      const first = deferred();
      const records = [];
      let cancelled = 0;
      const res = new Writable({
        write(_chunk, _encoding, callback) {
          callback();
          first.resolve();
        },
      });
      res.writeHead = () => {
        res.headersSent = true;
      };
      const request = api.serveModelApi({
        req: {
          method: "POST",
          headers: { origin, "content-type": "application/json" },
          async *iterator() {
            yield Buffer.from(JSON.stringify({ model: "fixture", stream: true }));
          },
        },
        res,
        send: (status) => assert.fail(`unexpected gateway status ${status}`),
        url: new URL(`${origin}/desk/model-api/v1/chat/completions`),
        origin,
        principal: () => ({ employeeId: "fixture" }),
        modelUsage: { record: (value) => records.push(value) },
        catalog: {
          resolveRoute: () => ({ endpoint, rawId: "fixture" }),
          forward(_route, _path, _init, authorize) {
            authorize();
            assert.equal(api.admit("fixture", endpoint), undefined);
            if (beforeFirstChunk) queueMicrotask(() => res.destroy());
            const stream = new ReadableStream({
              start(controller) {
                controller.enqueue(Buffer.from("data: ready\n\n"));
              },
              cancel() {
                cancelled++;
              },
            });
            return new Response(stream, { headers: { "content-type": "text/event-stream" } });
          },
        },
      });
      if (!beforeFirstChunk) {
        await first.promise;
        res.destroy();
      }
      await request;
      assert.equal(cancelled, 1);
      assert.deepEqual(
        records.map(({ outcome }) => outcome),
        ["cancelled"],
      );
      const release = api.admit("fixture", endpoint);
      assert.equal(typeof release, "function");
      release();
    },
  );
}

test(
  "client disconnect while credentials are being read creates no usage row",
  { timeout: 30000 },
  async () => {
    const origin = "http://gateway.test";
    const url = new URL(`${origin}/desk/model-api/v1/chat/completions`);
    const body = Buffer.from(JSON.stringify({ model: "usage-json" }));
    const forwarded = deferred();
    const release = deferred();
    let routeResolved = false;
    let signalAborted;
    let fetched = false;

    const res = new EventEmitter();
    res.destroyed = false;
    res.writableFinished = false;
    res.headersSent = false;
    res.status = 0;
    res.setHeader = () => {};
    res.writeHead = (status) => {
      res.status = status;
      res.headersSent = true;
    };
    res.end = () => {
      res.writableFinished = true;
      res.emit("finish");
    };
    res.destroy = () => {
      if (res.destroyed) return;
      res.destroyed = true;
      res.emit("close");
    };

    const req = {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
        "content-length": String(body.byteLength),
      },
      async *iterator() {
        yield body;
      },
    };
    const catalog = {
      async resolveRoute() {
        routeResolved = true;
        return {
          endpoint: "http://upstream.invalid",
          rawId: "usage-json",
          protocols: ["chat-completions"],
        };
      },
      async forward(_route, _path, init, authorizeDispatch) {
        forwarded.resolve();
        await release.promise;
        signalAborted = init.signal.aborted;
        authorizeDispatch();
        fetched = true;
        return {
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "application/json" }),
          body: { cancel: async () => {} },
        };
      },
    };
    const records = [];
    const send = (status) => {
      res.writeHead(status);
    };

    const request = createModelApi().serveModelApi({
      req,
      res,
      send,
      url,
      origin,
      catalog,
      principal: () => ({ employeeId: "alice" }),
      modelUsage: { record: async (value) => records.push(value) },
    });

    await forwarded.promise;
    res.destroy();
    release.resolve();
    await request;

    assert.equal(routeResolved, true);
    assert.equal(signalAborted, true);
    assert.equal(fetched, false, "credential wait must re-check the aborted client");
    assert.equal(records.length, 0, "an aborted pre-dispatch request must not be recorded");
    assert.equal(res.destroyed, true);
  },
);

test(
  "video success is recorded only after the response finish, not merely after res.end()",
  { timeout: 30000 },
  async () => {
    const origin = "http://gateway.test";
    const url = new URL(`${origin}/desk/model-api/v1/videos`);
    const body = Buffer.from(JSON.stringify({ model: "usage-video", prompt: "lifecycle" }));
    const upstreamBytes = Buffer.from(JSON.stringify({ request_id: "vid_complete" }));
    const ended = deferred();

    class StalledResponse extends Writable {
      constructor() {
        super();
        this.status = 0;
        this.headersSent = false;
      }
      setHeader() {}
      writeHead(status) {
        this.status = status;
        this.headersSent = true;
      }
      _write(chunk, _encoding, _callback) {
        // 不调用 callback：模拟客户端背压，end() 已收到完整 JSON 但 finish 尚未发生。
        ended.resolve(Buffer.from(chunk));
      }
    }

    const res = new StalledResponse();
    const req = {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
        "content-length": String(body.byteLength),
      },
      async *iterator() {
        yield body;
      },
    };
    let upstreamCalled = false;
    const catalog = {
      permittedCpaEndpoint: () => "http://upstream.invalid",
      async forwardCpa(_path, _init, _protocol, _authorization, authorizeDispatch) {
        authorizeDispatch();
        upstreamCalled = true;
        return new Response(upstreamBytes, {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    };
    const records = [];

    const request = createModelApi().serveModelApi({
      req,
      res,
      send: (status) => res.writeHead(status),
      url,
      origin,
      catalog,
      resourceOwners: { record: () => true },
      principal: () => ({ employeeId: "alice" }),
      modelUsage: { record: async (value) => records.push(value) },
    });

    const handed = await ended.promise;
    assert.deepEqual(handed, upstreamBytes, "res.end() must receive the complete upstream JSON");
    assert.equal(res.writableFinished, false);
    res.destroy();
    await request;

    assert.equal(upstreamCalled, true);
    assert.equal(records.length, 1);
    assert.equal(records[0].protocol, "video");
    assert.equal(records[0].outcome, "cancelled");
    assert.equal(records[0].usage, undefined);
  },
);
