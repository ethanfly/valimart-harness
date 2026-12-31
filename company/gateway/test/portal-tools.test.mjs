import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { employeeDirectory } from "../employees.mjs";
import { startGateway } from "../server.mjs";

const imageApi = "/desk/tool-api/v1/image";
const searchApi = "/desk/tool-api/v1/search";
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN0sAAAAASUVORK5CYII=";

async function listen(t, respond) {
  const calls = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const call = {
      method: req.method,
      path: req.url,
      headers: req.headers,
      body: JSON.parse(Buffer.concat(chunks).toString() || "null"),
    };
    calls.push(call);
    res.setHeader("content-type", "application/json");
    respond(call, res);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(
    () =>
      new Promise((done) => {
        server.close(done);
        server.closeAllConnections();
      }),
  );
  return { origin: `http://127.0.0.1:${server.address().port}`, calls };
}

async function gatewayFixture(t, options, env = {}) {
  const root = await mkdtemp(join(tmpdir(), "huilima-tools-"));
  let gateway;
  t.after(async () => {
    await gateway?.close();
    await rm(root, { recursive: true, force: true });
  });
  const standardStaff = {
    tenantId: "fixture-company",
    employeeId: "fixture.employee",
    roleId: "design",
    displayName: "Fixture",
    password: "local-fixture-password",
    writableScopes: [],
  };
  const directory = employeeDirectory(join(root, "employees.sqlite"), standardStaff.tenantId);
  try {
    await directory.provision(standardStaff);
    if (options?.settingsAdmin) directory.setSetupStep("complete");
  } finally {
    directory.close();
  }
  const cpaKeyFile = join(root, "cpa-key");
  const searchKeyFile = join(root, "search-key");
  await writeFile(cpaKeyFile, "fixture-cpa-key");
  await writeFile(searchKeyFile, "fixture-search-key");
  const restore = [];
  try {
    for (const [name, value] of Object.entries({
      HUILIMA_CPA_IMAGE_MODEL: undefined,
      HUILIMA_ANYSEARCH_ORIGIN: undefined,
      HUILIMA_ANYSEARCH_KEY_FILE: undefined,
      ...env,
      ...(env.HUILIMA_ANYSEARCH_ORIGIN && { HUILIMA_ANYSEARCH_KEY_FILE: searchKeyFile }),
    })) {
      const previous = process.env[name];
      const set = (value) => {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      };
      restore.push(() => set(previous));
      set(value);
    }
    gateway = await startGateway({
      home: root,
      tenantId: standardStaff.tenantId,
      port: 0,
      krouterOrigin: "http://127.0.0.1:1",
      ...options,
      ...(options?.cpaOrigin && { cpaKeyFile }),
    });
  } finally {
    restore.forEach((reset) => reset());
  }
  const request = (
    path,
    {
      data,
      body = data && new URLSearchParams(data),
      method = body === undefined ? "GET" : "POST",
      contentType,
      cookie,
      origin = gateway.origin,
      signal,
    } = {},
  ) =>
    fetch(`${gateway.origin}${path}`, {
      redirect: "manual",
      headers: {
        ...(cookie && { cookie }),
        ...(method === "POST" && origin && { origin }),
        ...(contentType && { "content-type": contentType }),
      },
      method,
      body,
      ...(typeof body?.[Symbol.asyncIterator] === "function" && { duplex: "half" }),
      signal: AbortSignal.any([AbortSignal.timeout(10000), ...(signal ? [signal] : [])]),
    });
  const login = async (audience = "desk") => {
    const response = await request(`/${audience}/login`, {
      data: { account: standardStaff.employeeId, password: standardStaff.password },
    });
    assert.equal(response.status, 303);
    return response.headers.get("set-cookie").split(";", 1)[0];
  };
  const json = (path, value, options) =>
    request(path, { body: JSON.stringify(value), contentType: "application/json", ...options });
  return { request, json, login };
}

async function assertJsonError(response, status, message) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { error: { message } });
}

test("a full Qwen native generation endpoint keeps its configured prefix and receives native messages", async (t) => {
  const model = "qwen-image-3.0-pro";
  const path = "/team/v1/services/aigc/multimodal-generation/generation";
  let calls = 0;
  const upstream = await listen(t, (call, res) => {
    if (call.path !== path) return res.writeHead(404).end();
    assert.equal(call.body.model, model);
    assert.equal(call.body.parameters.response_format, "b64_json");
    calls++;
    if (call.body.input.messages[0].content[0].text === "filtered")
      return res.end(JSON.stringify({ output: { choices: [{ finish_reason: "content_filter" }] } }));
    res.end(JSON.stringify({ output: { choices: [{ finish_reason: "stop", message: { content: [{ image: "data:image/png;base64," + png }] } }] } }));
  });
  const { request, json, login } = await gatewayFixture(t, { settingsAdmin: "fixture.employee" }, { HUILIMA_CPA_IMAGE_MODEL: model });
  const save = await request("/admin/settings/endpoints", { cookie: await login("admin"), data: {
    mode: "model", action: "save-endpoint", endpoint: upstream.origin + path, "protocol-images": "on", models: model,
  } });
  assert.equal(save.status, 303);
  const cookie = await login();
  const response = await json(imageApi, { prompt: "example prompt" }, { cookie });
  assert.equal(calls, 1);
  assert.deepEqual(upstream.calls.at(-1).body.input.messages, [{ role: "user", content: [{ text: "example prompt" }] }]);
  assert.equal(response.status, 200);
  assert.equal(Buffer.from(await response.arrayBuffer()).toString("base64"), png);

  const api = "/desk/model-api/v1/images/generations";
  const desktop = await json(api, { model, prompt: "desktop", n: 1, size: "1536x1024" }, { cookie });
  assert.equal(desktop.status, 200);
  assert.deepEqual(await desktop.json(), { data: [{ b64_json: png }] });
  assert.equal(calls, 2);
  assert.deepEqual(upstream.calls.at(-1).body.input.messages, [{ role: "user", content: [{ text: "desktop" }] }]);
  assert.equal(upstream.calls.at(-1).body.parameters.size, "1536*1024");
  const filtered = await json(api, { model, prompt: "filtered" }, { cookie });
  await assertJsonError(filtered, 503, "模型服务暂不可用。");
});

test("DashScope public Qwen image endpoint uses its native API and returns a bounded PNG", async (t) => {
  const host = "https://dashscope.aliyuncs.com";
  const model = "qwen-image-3.0";
  const nativePath = "/api/v1/services/aigc/multimodal-generation/generation";
  const transport = globalThis.fetch;
  let generations = 0;
  t.mock.method(globalThis, "fetch", (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.origin !== host) return transport(input, init);
    if (url.pathname === "/compatible-mode/v1/models") return Response.json({ data: [{ id: model }] });
    assert.equal(url.pathname, nativePath);
    assert.equal(init.headers.get("authorization"), "Bearer fixture-image-key");
    assert.equal(init.redirect, "error");
    const body = JSON.parse(init.body);
    assert.deepEqual(body.input.messages, [{ role: "user", content: [{ text: "example prompt" }] }]);
    assert.equal(body.model, model);
    assert.equal(body.parameters.response_format, "b64_json");
    generations++;
    return Response.json({ output: { choices: [{ finish_reason: "stop", message: { content: [{ image: `data:image/png;base64,${png}` }] } }] } });
  });
  const adminId = "fixture.employee";
  const { request, json, login } = await gatewayFixture(t, { settingsAdmin: adminId }, { HUILIMA_CPA_IMAGE_MODEL: model });
  const cookie = await login("admin");
  const save = await request("/admin/settings/endpoints", { cookie, data: {
    mode: "model", action: "save-endpoint", endpoint: `${host}/compatible-mode`, "protocol-images": "on", apiKey: "fixture-image-key", models: model,
  } });
  assert.equal(save.status, 303);
  const response = await json(imageApi, { prompt: "example prompt" }, { cookie: await login() });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.equal(Buffer.from(await response.arrayBuffer()).toString("base64"), png);
  assert.equal(generations, 1);
});

test("admin configures the conversation image model and AnySearch key without exposing credentials", async (t) => {
  const upstream = await listen(t, (call, res) => {
    if (call.path === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "fixture-image" }] }));
    if (call.path === "/v1/images/generations") return res.end(JSON.stringify({ data: [{ b64_json: png }] }));
    assert.equal(call.path, "/v1/search");
    assert.equal(call.headers.authorization, "Bearer fixture-anysearch-key");
    assert.deepEqual(call.body, { query: "search", max_results: 5 });
    return res.end(JSON.stringify({ code: 0, data: { results: [{ title: "Source", url: "https://example.org/source", snippet: "Evidence" }] } }));
  });
  const { request, json, login } = await gatewayFixture(t, { cpaOrigin: upstream.origin, settingsAdmin: "fixture.employee" }, { HUILIMA_ANYSEARCH_ORIGIN: upstream.origin });
  const admin = await login("admin");
  const employee = await login();
  const path = "/admin/settings/endpoints";
  const data = { mode: "portal-tools", imageModel: "fixture-image", anySearchKey: "fixture-anysearch-key" };
  assert.equal((await json(imageApi, { prompt: "render" }, { cookie: employee })).status, 503);
  assert.equal((await request(path, { cookie: employee, data })).status, 403);
  assert.equal((await request(path, { cookie: admin, data: { ...data, imageModel: "missing" } })).status, 400);
  assert.equal((await request(path, { cookie: admin, data })).status, 303);
  const settings = await (await request(path, { cookie: admin })).text();
  assert.doesNotMatch(settings, /fixture-anysearch-key/);
  assert.match(settings, /AnySearch API Key/);
  assert.equal((await json(imageApi, { prompt: "render" }, { cookie: employee })).headers.get("content-type"), "image/png");
  const saved = { ...data, anySearchKey: "" };
  assert.equal((await request(path, { cookie: admin, data: saved })).status, 303);
  const search = await json(searchApi, { query: "search" }, { cookie: employee });
  assert.deepEqual(await search.json(), { results: [{ title: "Source", url: "https://example.org/source", description: "Evidence" }] });
  assert.equal((await request(path, { cookie: admin, data: { ...saved, clearAnySearchKey: "on" } })).status, 303);
  assert.equal((await json(searchApi, { query: "search" }, { cookie: employee })).status, 503);
  assert.equal((await request("/desk/tools", { cookie: employee })).headers.get("location"), "/desk/");
});

test("an explicitly selected Images endpoint without a models API serves company image generation", async (t) => {
  const model = "fixture-standalone-image";
  const upstream = await listen(t, (call, res) => {
    if (call.path !== "/v1/images/generations") return res.writeHead(404).end();
    assert.equal(call.body.model, model);
    return res.end(JSON.stringify({ data: [{ b64_json: png }] }));
  });
  const { request, json, login } = await gatewayFixture(t, { settingsAdmin: "fixture.employee" });
  const cookie = await login("admin");
  const path = "/admin/settings/endpoints";
  const saved = await request(path, { cookie, data: {
    mode: "model", action: "save-endpoint", endpoint: `${upstream.origin}/v1/images/generations`,
    "protocol-images": "on", models: model,
  } });
  assert.equal(saved.status, 303);
  const settings = await (await request(path, { cookie })).text();
  const option = new JSDOM(settings).window.document.querySelector('[name="imageModel"] option:nth-child(2)');
  assert.ok(option?.textContent.includes(model));
  assert.equal((await request(path, { cookie, data: { mode: "portal-tools", imageModel: option.value } })).status, 303);
  const output = await json(imageApi, { prompt: "render" }, { cookie: await login() });
  assert.equal(output.status, 200);
  assert.equal(Buffer.from(await output.arrayBuffer()).toString("base64"), png);
});

test("a shared endpoint keeps explicitly marked image models out of chat and routes image generation", async (t) => {
  const chatId = "fixture-chat";
  const imageIds = ["fixture-flare", "fixture-sunburst"];
  const endpointIds = [chatId, ...imageIds];
  const upstream = await listen(t, (call, res) => {
    if (call.path === "/v1/models")
      return res.end(JSON.stringify({ data: endpointIds.map((id) => ({ id })) }));
    if (call.path === "/v1/chat/completions" && call.body.model === chatId)
      return res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Ready" } }] }));
    if (call.path === "/v1/images/generations" && imageIds.includes(call.body.model))
      return res.end(JSON.stringify({ data: [{ b64_json: png }] }));
    res.writeHead(404).end();
  });
  const { request, json, login } = await gatewayFixture(t, { settingsAdmin: "fixture.employee" });
  const admin = await login("admin");
  const employee = await login();
  const path = "/admin/settings/endpoints";
  const modelApi = "/desk/model-api/v1";
  const save = async (data, status = 303) => {
    const response = await request(path, { cookie: admin, data });
    assert.equal(response.status, status);
  };
  const endpointData = {
    mode: "model", action: "save-endpoint", endpoint: upstream.origin,
    "protocol-chat-completions": "on",
  };
  const page = async () => {
    const response = await request(path, { cookie: admin });
    assert.equal(response.status, 200);
    return new JSDOM(await response.text()).window.document;
  };
  const saveOptions = async (rawId, fields) => {
    const form = (await page()).querySelector(`form [name="rawId"][value="${rawId}"]`).form;
    await save({
      mode: "model", action: "save-model-options", endpoint: upstream.origin,
      rawId, revision: form.elements.namedItem("revision").value, ...fields,
    });
  };
  const modelIds = async (view = "") => {
    const response = await request(`${modelApi}/models${view}`, { cookie: employee });
    assert.equal(response.status, 200);
    return (await response.json()).data.map(({ id }) => id).sort();
  };

  await save({ ...endpointData, "protocol-images": "on", models: endpointIds.join("\n") });
  for (const id of imageIds) await saveOptions(id, { modelUse: "image" });
  // 只修改容量或连接配置时，既有模型用途仍需生效。
  await saveOptions(imageIds[0], { contextWindow: "8192" });
  await save({ ...endpointData, "protocol-images": "on" });

  assert.deepEqual(await modelIds("?view=chat"), [chatId]);
  const images = (await page()).querySelector('select[name="imageModel"]');
  assert.deepEqual([...images.options].map(({ value }) => value), ["", ...imageIds]);
  await save({ mode: "portal-tools", imageModel: chatId }, 400);
  await save({ mode: "portal-tools", imageModel: imageIds[1] });
  const imageOrder = async () => {
    const response = await request(`${modelApi}/models`, { cookie: employee });
    return (await response.json()).data.filter((m) => m.protocol === "images").map((m) => m.id);
  };
  assert.deepEqual(await imageOrder(), [imageIds[1], imageIds[0]]);
  assert.deepEqual(await modelIds("?view=chat"), [chatId]);
  const chatPath = `${modelApi}/chat/completions`;
  const chat = { messages: [{ role: "user", content: "Say ready" }] };
  assert.equal((await json(chatPath, { ...chat, model: imageIds[1] }, { cookie: employee })).status, 400);
  assert.equal((await json(chatPath, { ...chat, model: chatId }, { cookie: employee })).status, 200);
  assert.equal((await json(`${modelApi}/images/generations`, { model: chatId, prompt: "Draw" }, { cookie: employee })).status, 400);
  const output = await json(imageApi, { prompt: "Draw" }, { cookie: employee });
  assert.equal(output.status, 200);
  assert.equal(Buffer.from(await output.arrayBuffer()).toString("base64"), png);
  assert.deepEqual(upstream.calls.filter(({ method }) => method === "POST").map(({ body }) => body.model), [chatId, imageIds[1]]);
  const explicit = await json(`${modelApi}/images/generations`, { model: imageIds[0], prompt: "explicit" }, { cookie: employee });
  assert.deepEqual(await explicit.json(), { data: [{ b64_json: png }] });
  assert.equal(upstream.calls.at(-1).body.model, imageIds[0]);
  await save({ mode: "portal-tools", imageModel: "" });
  assert.deepEqual(await imageOrder(), imageIds);

  await save(endpointData);
  assert.deepEqual(await modelIds(), [chatId]);
  await save({ ...endpointData, "protocol-images": "on" });
  assert.deepEqual(await modelIds(), endpointIds);
});

test("conversation tools return projected JSON or PNG and fixed JSON errors", async (t) => {
  let releaseImage;
  const { promise: imageStarted, resolve: startImage } = Promise.withResolvers();
  const cpa = await listen(t, (call, res) => {
    if (call.path === "/v1/models")
      return res.end(JSON.stringify({ data: [{ id: "fixture-image" }] }));
    const finish = () =>
      res.end(JSON.stringify({ data: [{ b64_json: png, revised_prompt: "private" }] }));
    if (call.body.prompt === "revoke") {
      releaseImage = finish;
      startImage();
      return;
    }
    res.setHeader("set-cookie", "private=1");
    finish();
  });
  const search = await listen(t, (call, res) => {
    if (call.body.query === "oversized") return res.end(" ".repeat(256 * 1024 + 1));
    const result = { title: "Title & source", url: "https://example.org/", content: "Summary" };
    res.end(
      JSON.stringify({
        code: 0,
        data: {
          results: [
            { title: "Bad", url: "https://user:pass@example.org" },
            { ...result, extra: "private" },
          ],
        },
      }),
    );
  });
  const { request, json, login } = await gatewayFixture(
    t,
    { cpaOrigin: cpa.origin },
    {
      HUILIMA_CPA_IMAGE_MODEL: "fixture-image",
      HUILIMA_ANYSEARCH_ORIGIN: search.origin,
    },
  );
  const cookie = await login();
  await assertJsonError(await json(searchApi, { query: "test" }), 401, "请重新登录。");
  for (const origin of ["https://other.invalid", null]) {
    await assertJsonError(
      await json(searchApi, { query: "test" }, { cookie, origin }),
      403,
      "来源不匹配",
    );
  }
  await assertJsonError(await request(searchApi, { cookie }), 405, "不支持的工具操作。");
  await assertJsonError(
    await request(searchApi, { cookie, data: { query: "not JSON" } }),
    415,
    "不支持的请求格式",
  );
  for (const body of [
    "null",
    "[]",
    "{}",
    '{"query":',
    '{"query":1}',
    '{"query":["a"]}',
    '{"prompt":"wrong tool field"}',
    '{"query":"a","extra":"b"}',
    '{"query":"a","query":"b"}',
    JSON.stringify({ query: "😀".repeat(151) }),
    JSON.stringify({ query: "a ".repeat(76) }),
  ]) {
    const response = await json(searchApi, undefined, { cookie, body });
    await assertJsonError(response, 400, "请检查输入内容和长度。");
  }
  await assertJsonError(
    await json(searchApi + "?query=test", { query: "test" }, { cookie }),
    400,
    "工具只接受 JSON 输入。",
  );
  await assertJsonError(
    await json(imageApi, { prompt: "x".repeat(32_768) }, { cookie }),
    413,
    "内容太长",
  );
  async function* oversizedBody() {
    yield Buffer.alloc(16_384, 0x20);
    yield Buffer.alloc(16_385, 0x20);
  }
  await assertJsonError(
    await json(imageApi, undefined, { cookie, body: oversizedBody() }),
    413,
    "内容太长",
  );
  assert.equal(cpa.calls.length, 0);
  assert.equal(search.calls.length, 0);

  const found = await json(searchApi, { query: '  cafe "quoted" \\ slash  ' }, { cookie });
  assert.equal(found.status, 200);
  assert.equal(found.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(found.headers.get("cache-control"), "no-store");
  assert.deepEqual(await found.json(), {
    results: [{ title: "Title & source", url: "https://example.org/", description: "Summary" }],
  });
  assert.equal(search.calls[0].body.query, 'cafe "quoted" \\ slash');
  assert.equal(search.calls[0].headers.cookie, undefined);
  await assertJsonError(
    await json(searchApi, { query: "oversized" }, { cookie }),
    502,
    "网页搜索暂不可用，请稍后再试。",
  );

  const image = await json(imageApi, { prompt: "test" }, { cookie });
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("content-type"), "image/png");
  assert.equal(image.headers.get("cache-control"), "no-store");
  assert.equal(image.headers.get("set-cookie"), null);
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), Buffer.from(png, "base64"));
  assert.equal(cpa.calls.find((call) => call.method === "POST").headers.cookie, undefined);

  const pending = json(imageApi, { prompt: "revoke" }, { cookie });
  try {
    await Promise.race([imageStarted, pending.then(() => assert.fail("image did not reach CPA"))]);
    const busy = await json(imageApi, { prompt: "parallel" }, { cookie });
    assert.equal(busy.status, 429);
    await busy.text();
    assert.equal((await request("/desk/logout", { cookie, data: {} })).status, 303);
  } finally {
    releaseImage?.();
  }
  await assertJsonError(await pending, 401, "请重新登录。");
});
