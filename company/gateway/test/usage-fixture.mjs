import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { employeeDirectory } from "../employees.mjs";
import { startGateway } from "../server.mjs";
import { modelUsageStore } from "../model-usage.mjs";

// 不带 vm- 前缀的上游模型 ID 由网关注册表原样投影为公开 ID；alias 使用 vm-
// 前缀以触发网关生成的公开别名，验证账本只记录公开 ID、不落入上游原始 ID。
export const USAGE_MODELS = Object.freeze({
  json: "usage-json",
  sse: "usage-sse",
  zero: "usage-zero",
  noUsage: "usage-none",
  malformed: "usage-malformed",
  failure: "usage-failure",
  cut: "usage-cut",
  slow: "usage-slow",
  messages: "usage-messages",
  responses: "usage-responses",
  responsesStore: "usage-responses-store",
  video: "usage-video",
  alias: "vm-private-upstream-model",
});

// 视频创建不是标准目录路由；仅为目录测试增加该 ID 会改变其他用例的模型列表。
const CATALOG = Object.values(USAGE_MODELS)
  .filter((id) => id !== USAGE_MODELS.video)
  .map((id) => ({ id }));

function bytes(...parts) {
  return Buffer.from(parts.join(""));
}

function usageResponse(usage) {
  return Buffer.from(
    JSON.stringify({
      id: "chatcmpl-fixture",
      object: "chat.completion",
      choices: [{ index: 0, message: { role: "assistant", content: "ok" } }],
      usage,
    }),
  );
}

async function waitForRecord(list, predicate, timeout, label) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const match = list.find(predicate);
    if (match) return match;
    await delay(10);
  }
  throw new Error(`timed out waiting for ${label}`);
}

export function createUsageUpstream() {
  const requests = [];
  const responseBytes = new Map();
  const closed = [];
  let server;

  async function readBody(req) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    return Buffer.concat(chunks);
  }

  function sendJson(res, status, value) {
    const body = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value));
    res.writeHead(status, {
      "Content-Type": "application/json",
      "Content-Length": body.byteLength,
    });
    res.end(body);
  }

  function sendStream(res, modelId, body) {
    responseBytes.set(modelId, body);
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
    });
    res.write(body);
    res.end();
  }

  async function handle(req, res) {
    const body = await readBody(req);
    const record = {
      method: req.method,
      path: req.url,
      headers: req.headers,
      body,
    };
    requests.push(record);
    res.once("close", () => closed.push(record));
    if (req.method === "GET" && req.url?.startsWith("/v1/models")) {
      if (req.url.includes("client_version=")) {
        return sendJson(res, 200, {
          models: CATALOG.map(({ id }) => ({ slug: id, visibility: "show" })),
        });
      }
      return sendJson(res, 200, { data: CATALOG });
    }
    if (req.method !== "POST") return sendJson(res, 404, { error: "not found" });
    let payload;
    try {
      payload = JSON.parse(body.toString("utf8"));
    } catch {
      return sendJson(res, 400, { error: "invalid json" });
    }
    const model = payload?.model;
    if (req.url === "/v1/chat/completions") {
      if (model === USAGE_MODELS.json || model === USAGE_MODELS.alias) {
        // 留出可观测的端到端耗时，验证账本累计 duration_ms 而不只是记录 0。
        if (model === USAGE_MODELS.json) await delay(15);
        const usage =
          model === USAGE_MODELS.alias
            ? { prompt_tokens: 2, completion_tokens: 1 }
            : {
                prompt_tokens: 12,
                completion_tokens: 3,
                total_tokens: 15,
                prompt_tokens_details: { cached_tokens: 5 },
                // reasoning 属于输出明细，不得再次加入 output_tokens。
                completion_tokens_details: { reasoning_tokens: 99 },
              };
        const response = usageResponse(usage);
        responseBytes.set(model, response);
        return sendJson(res, 200, response);
      }
      if (model === USAGE_MODELS.sse) {
        return sendStream(
          res,
          model,
          bytes(
            'data: {"id":"chunk-1","choices":[{"delta":{"content":"\u4f60\u597d"}}]}\r\n\r\n',
            'data: {"id":"chunk-2","choices":[],"usage":{"prompt_tokens":7,"completion_tokens":2,"prompt_tokens_details":{"cached_tokens":3}}}\r\n\r\n',
            "data: [DONE]\r\n\r\n",
          ),
        );
      }
      if (model === USAGE_MODELS.zero) {
        const response = usageResponse({ prompt_tokens: 0, completion_tokens: 0 });
        responseBytes.set(model, response);
        return sendJson(res, 200, response);
      }
      if (model === USAGE_MODELS.noUsage) {
        const response = Buffer.from(
          JSON.stringify({
            id: "chatcmpl-fixture",
            object: "chat.completion",
            choices: [{ index: 0, message: { role: "assistant", content: "ok" } }],
          }),
        );
        responseBytes.set(model, response);
        return sendJson(res, 200, response);
      }
      if (model === USAGE_MODELS.malformed) {
        const response = usageResponse({
          prompt_tokens: -1,
          completion_tokens: "not-a-number",
        });
        responseBytes.set(model, response);
        return sendJson(res, 200, response);
      }
      if (model === USAGE_MODELS.failure) {
        return sendJson(res, 500, { error: { message: "upstream failed" } });
      }
      if (model === USAGE_MODELS.cut) {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          // 声明的长度大于实际写入，随后断开连接，模拟上游流中断。
          "Content-Length": 512,
        });
        res.write('data: {"usage":{"prompt_tokens":5,"completion_tokens":');
        setTimeout(() => res.destroy(), 10).unref();
        return;
      }
      if (model === USAGE_MODELS.slow) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(
          'data: {"id":"chunk-1","choices":[],"usage":{"prompt_tokens":4,"completion_tokens":1}}\n\n',
        );
        return;
      }
    }
    if (req.url === "/v1/messages" && model === USAGE_MODELS.messages) {
      return sendStream(
        res,
        model,
        bytes(
          'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":10,"cache_read_input_tokens":4,"cache_creation_input_tokens":6}}}\n\n',
          'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":4}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        ),
      );
    }
    if (req.url === "/v1/responses" && model === USAGE_MODELS.responses) {
      return sendStream(
        res,
        model,
        bytes(
          'data: {"type":"response.completed","response":{"id":"resp_1","object":"response","status":"completed","usage":{"input_tokens":9,"output_tokens":4}}}\n\n',
        ),
      );
    }
    if (req.url === "/v1/responses" && model === USAGE_MODELS.responsesStore) {
      const continued = payload.previous_response_id === "resp_lifecycle";
      const response = Buffer.from(
        JSON.stringify({
          id: continued ? "resp_lifecycle_2" : "resp_lifecycle",
          object: "response",
          status: "completed",
          usage: continued
            ? { input_tokens: 5, output_tokens: 2, total_tokens: 7 }
            : {
                input_tokens: 21,
                output_tokens: 8,
                total_tokens: 29,
                input_tokens_details: { cached_tokens: 3 },
              },
        }),
      );
      responseBytes.set(model, response);
      return sendJson(res, 200, response);
    }
    // 视频创建响应故意保持打开，供生命周期测试在出站后、响应完成前取消客户端。
    if (req.url === "/v1/videos" && model === USAGE_MODELS.video) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.write('{"request_id":"vid_lifecycle"');
      const timer = setTimeout(() => res.destroy(), 3000);
      timer.unref();
      res.once("close", () => clearTimeout(timer));
      return;
    }
    return sendJson(res, 400, { error: "unknown model" });
  }

  return {
    requests,
    closed,
    bytesFor: (model) => responseBytes.get(model),
    inferenceRequests: () =>
      requests.filter(({ method, path }) => method === "POST" && path !== "/v1/models"),
    waitForRequest: (predicate, timeout = 3000) =>
      waitForRecord(requests, predicate, timeout, "upstream request"),
    waitForClosed: (predicate, timeout = 3000) =>
      waitForRecord(closed, predicate, timeout, "upstream request close"),
    async listen() {
      server = createServer((req, res) => {
        void handle(req, res).catch(() => {
          if (!res.headersSent) res.writeHead(500);
          res.destroy();
        });
      });
      server.on("upgrade", (_, socket) => socket.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\n\r\n"));
      await new Promise((ok, fail) => {
        server.once("error", fail);
        server.listen(0, "127.0.0.1", () => {
          server.off("error", fail);
          ok();
        });
      });
      return `http://127.0.0.1:${server.address().port}`;
    },
    async close() {
      server?.closeAllConnections();
      if (server) await new Promise((ok) => server.close(ok));
    },
  };
}

function employee(employeeId, roleId, displayName) {
  return {
    tenantId: "usage-tenant",
    employeeId,
    roleId,
    displayName,
    password: randomBytes(18).toString("hex"),
    writableScopes: ["personal"],
  };
}

/**
 * 真实网关 + 本地可控上游，不启动 Python/KRouter。krouterOrigin 指向不可达回环地址，
 * 确保测试不会拉起内嵌记忆进程，也不会触发外部记忆调用。
 */
export async function startUsageGateway(t, { drainTimeoutMs } = {}) {
  const home = await mkdtemp(join(tmpdir(), "huilima-usage-"));
  const tenantId = "usage-tenant";
  const admin = employee("admin.usage", "admin", "用量管理员");
  const alice = employee("alice.usage", "design", "Alice 用量");
  const bob = employee("bob.usage", "ops", "Bob 用量");
  const upstream = createUsageUpstream();
  const upstreamOrigin = await upstream.listen();
  const cpaKeyFile = join(home, "cpa.key");
  const cpaKey = `fixture-key-${randomBytes(12).toString("hex")}`;
  await writeFile(cpaKeyFile, cpaKey);
  let gateway;
  let origin;
  let closed = false;

  const directory = employeeDirectory(join(home, "employees.sqlite"), tenantId);
  try {
    await directory.provision(admin);
    await directory.provision(alice);
    await directory.provision(bob);
    directory.setSetupStep("complete");
  } finally {
    directory.close();
  }

  async function start() {
    gateway = await startGateway(
      {
        home,
        tenantId,
        krouterOrigin: "http://127.0.0.1:1",
        cpaOrigin: upstreamOrigin,
        cpaKeyFile,
        settingsAdmin: admin.employeeId,
        port: 0,
      },
      drainTimeoutMs === undefined ? {} : { drainTimeoutMs },
    );
    origin = gateway.origin;
  }

  await start();

  const request = (path, init = {}) =>
    fetch(`${origin}${path}`, {
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
      ...init,
    });

  async function loginEmployee(staff) {
    const response = await request("/desk/login", {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ account: staff.employeeId, password: staff.password }),
    });
    if (response.status !== 303) throw new Error(`employee login failed: ${response.status}`);
    await response.body?.cancel();
    const cookie = response.headers.get("set-cookie")?.split(";", 1)[0];
    if (!cookie) throw new Error("employee login did not set a cookie");
    return cookie;
  }

  async function loginAdmin() {
    const response = await request("/admin/login", {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ account: admin.employeeId, password: admin.password }),
    });
    if (response.status !== 303) throw new Error(`admin login failed: ${response.status}`);
    await response.body?.cancel();
    const cookie = response.headers.get("set-cookie")?.split(";", 1)[0];
    if (!cookie) throw new Error("admin login did not set a cookie");
    return cookie;
  }

  const fixture = {
    home,
    tenantId,
    admin,
    alice,
    bob,
    upstream,
    upstreamOrigin,
    cpaKey,
    get origin() {
      return origin;
    },
    request,
    loginEmployee,
    loginAdmin,
    infer(cookie, path, model, extra = {}, init = {}) {
      return request(`/desk/model-api${path}`, {
        method: "POST",
        ...init,
        headers: {
          cookie,
          origin,
          "content-type": "application/json",
          ...init.headers,
        },
        body: JSON.stringify({ model, ...extra }),
      });
    },
    async closeGateway() {
      await gateway?.close();
      gateway = undefined;
    },
    async restart() {
      await fixture.closeGateway();
      await start();
    },
    async close() {
      if (closed) return;
      closed = true;
      try {
        await fixture.closeGateway();
      } finally {
        try {
          await upstream.close();
        } finally {
          await rm(home, { recursive: true, force: true, maxRetries: 3 });
        }
      }
    },
  };
  t.after(() => fixture.close());
  return fixture;
}

function readStore(home, tenantId) {
  const file = join(home, "model-usage.sqlite");
  if (!existsSync(file)) return undefined;
  return modelUsageStore(file, tenantId);
}

export function usageFile(home) {
  return join(home, "model-usage.sqlite");
}

/** 等待当前请求全部结算；返回 model_usage 全量投影（不是全历史摘要）。 */
export async function waitForUsage(home, tenantId, predicate, timeout = 5000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    const store = readStore(home, tenantId);
    if (store) {
      try {
        const all = store.query("all");
        last = all;
        if (predicate(all)) return all;
      } catch (error) {
        last = { error: error?.message ?? String(error) };
      } finally {
        try {
          store.close();
        } catch {
          // 读取侧关闭失败不影响断言。
        }
      }
    }
    await delay(20);
  }
  throw new Error(
    `model usage condition not met within ${timeout}ms: ${JSON.stringify(last?.totals ?? last)}`,
  );
}

export async function usageSnapshot(home, tenantId) {
  const store = readStore(home, tenantId);
  if (!store) return { all: undefined, summary: undefined };
  try {
    return { all: store.query("all"), summary: store.summary("all") };
  } finally {
    store.close();
  }
}

export function totalsBy(rows, key) {
  return new Map(rows.map((row) => [row[key], row]));
}
