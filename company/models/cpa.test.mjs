import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, readFile, readdir } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { initializeCPA } from "./init.mjs";
import { verifySubscriptionInventory } from "./test/account-authorization.mjs";
import { respondWithClaudeFixture } from "./test/claude-upstream.mjs";
import { respondWithInteraction, verifyInteractions } from "./test/interactions-upstream.mjs";
import { respondWithVideos, verifyVideos } from "./test/video-upstream.mjs";
import { respondWithImage, verifyImages } from "./test/image-upstream.mjs";
import { verifyRealtimeSecret, verifyResponsesWebsocket } from "./test/responses-websocket.mjs";
import { JSDOM } from "jsdom";
import { gatewayFixture } from "../gateway/test/fixture.mjs";
import { start, stop, waitFor } from "./test/runtime.mjs";

test("CPA initialization refuses overwrite and never gives the client a management credential", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "huilima-cpa-init-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "private");
  await initializeCPA(home);
  const key = await readFile(join(home, "service.key"), "utf8"),
    config = JSON.parse(await readFile(join(home, "config.yaml"), "utf8"));
  assert.equal(config.server.host, "127.0.0.1");
  assert.deepEqual(config.access["api-keys"], [key.trim()]);
  assert.notEqual(config.management["secret-key"], key.trim());
  await assert.rejects(initializeCPA(home), { code: "EEXIST" });
});

test(
  "real CPA: gateway model administration, subscription authorization and inventory, employee catalog and inference",
  { timeout: 90000 },
  async (t) => {
    const binary = process.env.HUILIMA_CPA_BIN;
    assert.ok(binary, "Set HUILIMA_CPA_BIN to the binary built from the pinned CPA source");
    const root = await mkdtemp(join(tmpdir(), "huilima-cpa-real-"));
    const cleanup = [() => rm(root, { recursive: true, force: true, maxRetries: 3 })];
    t.after(async () => {
      for (const fn of cleanup.reverse()) await fn();
    });
    const upstreamKey = randomBytes(28).toString("hex");
    const rotatedUpstreamKey = randomBytes(28).toString("hex");
    const upstreamHeader = randomBytes(28).toString("hex");
    const migratedRequests = [];
    const claudeRequests = [];
    const interactionRequests = [];
    const videoRequests = [];
    const imageRequests = [];
    const seen = [];
    const upstream = createServer(async (req, res) => {
      let body = "";
      for await (const c of req) body += c;
      if (req.url.startsWith("/providers/xai/videos/") || req.url === "/fixture.mp4")
        return respondWithVideos(req, res, videoRequests, upstreamKey);
      if (req.url.startsWith("/image-compat/v1/images/"))
        return respondWithImage(req, res, body, upstreamKey, imageRequests);
      const input = JSON.parse(body);
      if (req.url.startsWith("/providers/interactions/v1beta/interactions")) {
        return respondWithInteraction(req, res, input, upstreamKey, interactionRequests);
      }
      if (req.url.startsWith("/native/v1/messages")) {
        claudeRequests.push({
          model: input.model,
          key:
            req.headers["x-api-key"] === upstreamKey ||
            req.headers.authorization === `Bearer ${upstreamKey}`,
        });
        respondWithClaudeFixture(res, input);
        return;
      }
      if (req.url.startsWith("/migrated/") || req.url.startsWith("/secured/")) {
        migratedRequests.push({
          path: req.url,
          authorization:
            req.headers.authorization === undefined
              ? "none"
              : req.headers.authorization === `Bearer ${upstreamKey}`
                ? "original"
                : req.headers.authorization === `Bearer ${rotatedUpstreamKey}`
                  ? "replacement"
                  : "unexpected",
          customHeaderPresent: req.headers["x-fixture-token"] !== undefined,
        });
      }
      seen.push({
        path: req.url,
        auth:
          req.headers.authorization ===
          `Bearer ${input.model === "actual-renamed-model" ? rotatedUpstreamKey : upstreamKey}`,
        stream: input.stream === true,
        model: input.model,
      });
      if (req.url === "/v1/responses/compact") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: "cmp_fixture", object: "response.compaction", output: [] }));
        return;
      }
      if (input.stream) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        const chunk = (delta, finishReason = null) =>
          `data: ${JSON.stringify({
            id: "chatcmpl-fixture-sse",
            object: "chat.completion.chunk",
            created: 1000,
            model: input.model,
            choices: [{ index: 0, delta, finish_reason: finishReason }],
          })}\n\n`;
        res.write(chunk({ role: "assistant", content: "company-" }));
        res.write(chunk({ content: "fixture-answer" }));
        res.end(chunk({}, "stop") + "data: [DONE]\n\n");
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          id: "chatcmpl-fixture",
          object: "chat.completion",
          created: 1000,
          model: input.model,
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "company-fixture-answer" },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
        }),
      );
    });
    const upstreamPort = await start(upstream);
    cleanup.push(() => stop(upstream));
    const reserve = createServer();
    const port = await start(reserve);
    await stop(reserve);
    const origin = `http://127.0.0.1:${port}`;
    const configDir = join(root, "private");
    await initializeCPA(configDir, port);
    const keyFile = join(configDir, "service.key");
    const accessKey = (await readFile(keyFile, "utf8")).trim();
    const managementKeyFile = join(configDir, "management.key");
    const managementKey = (await readFile(managementKeyFile, "utf8")).trim();
    const headers = { authorization: `Bearer ${accessKey}` };
    const startCPA = async () => {
      const proc = spawn(binary, ["-config", join(configDir, "config.yaml"), "-local-model"], {
        cwd: root,
        windowsHide: true,
        stdio: "ignore",
      });
      const ended = once(proc, "close").catch(() => {});
      const close = async () => {
        proc.kill();
        await ended;
      };
      cleanup.push(close);
      await waitFor(async () => {
        assert.equal(proc.exitCode, null, "CPA exited before accepting requests");
        const result = await fetch(`${origin}/v1/models`, {
          headers,
          signal: AbortSignal.timeout(500),
        }).catch(() => undefined);
        await result?.body?.cancel();
        return result?.status === 200;
      }, "CPA did not start");
      return close;
    };
    const closeInitialCPA = await startCPA();
    assert.equal((await fetch(`${origin}/v1/models`)).status, 401);

    const managementPath = "/v8/management";
    const configRoute = "/config/api-keys/openai-compatibility";
    const manage = (route, { method = "GET", body, etag } = {}) =>
      fetch(`${origin}${managementPath}${route}`, {
        method,
        headers: {
          authorization: `Bearer ${managementKey}`,
          ...(body !== undefined && { "content-type": "application/json" }),
          ...(etag && { "if-match": etag }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(5000),
      });
    const operatorConfig = await manage("/config");
    assert.equal(operatorConfig.status, 200);
    const initialETag = operatorConfig.headers.get("etag");
    assert.ok(initialETag && !initialETag.startsWith("W/"));
    await operatorConfig.body.cancel();
    for (const [method, route] of [
      ["GET", "/config"],
      ["PUT", configRoute],
    ]) {
      const denied = await fetch(`${origin}${managementPath}${route}`, {
        headers,
        method,
        ...(method === "PUT" && { body: "[]" }),
      });
      assert.equal(denied.status, 401);
      await denied.body.cancel();
    }
    const previousImageModel = process.env.HUILIMA_CPA_IMAGE_MODEL;
    t.after(() => {
      if (previousImageModel === undefined) delete process.env.HUILIMA_CPA_IMAGE_MODEL;
      else process.env.HUILIMA_CPA_IMAGE_MODEL = previousImageModel;
    });
    process.env.HUILIMA_CPA_IMAGE_MODEL = "huilima-image";
    const gateway = await gatewayFixture({
      cpaOrigin: origin,
      cpaKeyFile: keyFile,
      cpaManagementKeyFile: managementKeyFile,
    });
    cleanup.push(gateway.close);
    const settings = "/desk/settings/models";
    const get = (path, cookie = "") =>
      fetch(gateway.origin + path, {
        headers: { cookie },
        signal: AbortSignal.timeout(8000),
      });
    const login = async (account) => {
      const result = await fetch(gateway.origin + "/desk/login", {
        method: "POST",
        headers: { origin: gateway.origin },
        body: new URLSearchParams({ account: account.employeeId, password: account.password }),
        redirect: "manual",
        signal: AbortSignal.timeout(8000),
      });
      assert.equal(result.status, 303);
      return result.headers.get("set-cookie").split(";", 1)[0];
    };
    assert.equal((await get("/desk/models")).status, 401);
    assert.equal((await get(settings)).status, 401);
    const adminCookie = await login(gateway.staff);
    const cookie = await login(gateway.peer);
    const submit = (body, session = adminCookie, source = gateway.origin) =>
      fetch(gateway.origin + settings, {
        method: "POST",
        headers: { cookie: session, origin: source },
        body: new URLSearchParams(body),
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      });
    assert.equal((await get(settings, cookie)).status, 403);
    assert.equal((await submit({ action: "remove" }, cookie)).status, 403);
    assert.equal(
      (await submit({ action: "remove" }, adminCookie, "https://other.invalid")).status,
      403,
    );
    const gatewaySettings = await get("/desk/settings", adminCookie);
    assert.equal(gatewaySettings.status, 200);
    assert.match(await gatewaySettings.text(), /href="\/desk\/settings\/models"/);
    const subscriptions = `${settings}/subscriptions`;
    const subscriptionForm = (fields, session = adminCookie, source = gateway.origin) =>
      fetch(gateway.origin + subscriptions, {
        method: "POST",
        headers: { cookie: session, origin: source },
        body: new URLSearchParams(fields),
        redirect: "manual",
        signal: AbortSignal.timeout(12_000),
      });
    const subscriptionPage = async () => {
      const response = await get(subscriptions, adminCookie);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      const html = await response.text();
      assert.ok(!html.includes(managementKey) && !html.includes(accessKey));
      return new JSDOM(html).window.document;
    };
    const startSubscription = async (provider = "codex") => {
      const response = await subscriptionForm({ action: "start", provider });
      assert.equal(response.status, 303);
      const active = await subscriptionPage();
      const open = active.querySelector('a[target="_blank"]').getAttribute("href");
      const id = active.querySelector('input[name="id"]').value;
      return { open, id };
    };
    assert.equal((await get(subscriptions, cookie)).status, 403);
    assert.equal(
      (await subscriptionForm({ action: "start", provider: "codex" }, cookie)).status,
      403,
    );
    assert.equal(
      (
        await subscriptionForm(
          { action: "start", provider: "codex" },
          adminCookie,
          "https://other.invalid",
        )
      ).status,
      403,
    );
    const available = [...(await subscriptionPage()).querySelectorAll("option")].map(
      (entry) => entry.value,
    );
    assert.deepEqual(available.sort(), [
      "antigravity",
      "claude",
      "codex",
      "copilot",
      "devin",
      "kimi",
      "kimi-ai",
      "meta",
      "xai",
    ]);
    const first = await startSubscription();
    assert.equal((await subscriptionForm({ action: "start", provider: "codex" })).status, 409);
    assert.equal((await get(first.open, cookie)).status, 403);
    assert.equal((await get(first.open, await login(gateway.staff))).status, 404);
    const open = (path, accept) =>
      fetch(gateway.origin + path, {
        headers: { cookie: adminCookie, accept },
        redirect: "manual",
        signal: AbortSignal.timeout(8000),
      });
    const launch = await open(first.open, "application/json");
    assert.equal(launch.status, 200);
    const signInUrl = (await launch.json()).url;
    const signIn = new URL(signInUrl);
    assert.equal(signIn.origin, "https://auth.openai.com");
    const webLaunch = await open(first.open, "text/html");
    assert.equal(webLaunch.status, 303);
    assert.equal(webLaunch.headers.get("location"), signInUrl);
    assert.equal(webLaunch.headers.get("referrer-policy"), "no-referrer");
    const state = signIn.searchParams.get("state");
    assert.ok(state);
    const callback = new URL(signIn.searchParams.get("redirect_uri"));
    callback.search = new URLSearchParams({ state: "wrong-state", error: "access_denied" });
    assert.equal(
      (await subscriptionForm({ action: "callback", id: first.id, callback: callback.href }))
        .status,
      400,
    );
    assert.equal((await subscriptionForm({ action: "status", id: first.id })).status, 303);
    assert.match(
      (await subscriptionPage()).querySelector('[role="status"]').textContent,
      /等待授权/,
    );
    callback.searchParams.set("state", state);
    const wrongHost = new URL(callback);
    wrongHost.hostname = "other.invalid";
    assert.equal(
      (await subscriptionForm({ action: "callback", id: first.id, callback: wrongHost.href }))
        .status,
      400,
    );
    assert.equal(
      (await subscriptionForm({ action: "callback", id: first.id, callback: callback.href }))
        .status,
      303,
    );
    await waitFor(
      async () => {
        assert.equal((await subscriptionForm({ action: "status", id: first.id })).status, 303);
        return /授权未成功/.test(
          (await subscriptionPage()).querySelector('[role="status"]').textContent,
        );
      },
      "CPA did not process the denied callback",
      8000,
    );
    assert.equal((await open(first.open, "application/json")).status, 404);
    const second = await startSubscription();
    assert.equal((await subscriptionForm({ action: "cancel", id: first.id })).status, 404);
    assert.equal((await subscriptionForm({ action: "cancel", id: second.id })).status, 303);
    assert.match(
      (await subscriptionPage()).querySelector('[role="status"]').textContent,
      /已取消授权/,
    );
    assert.deepEqual(await readdir(join(configDir, "auth")), ["kv.db"]);

    const page = async () => {
      const result = await get(settings, adminCookie);
      assert.equal(result.status, 200);
      assert.equal(result.headers.get("cache-control"), "no-store");
      const markup = await result.text();
      for (const key of [accessKey, upstreamKey, rotatedUpstreamKey, upstreamHeader, managementKey])
        assert.ok(!markup.includes(key), "settings disclosed a credential");
      const doc = new JSDOM(markup).window.document;
      return { etag: doc.querySelector('input[name="etag"]').value, doc };
    };
    const committed = async (command) => {
      const result = await submit(command);
      assert.equal(result.status, 303, await result.text());
      assert.equal(result.headers.get("location"), `${settings}?saved=1`);
    };
    const employeeDirectory = async () => {
      const response = await fetch(`${gateway.origin}/desk/model-api/v1/models`, {
        headers: { cookie },
        signal: AbortSignal.timeout(6000),
      });
      assert.equal(response.status, 200);
      return (await response.json()).data;
    };
    const expectedModel = (id) => ({ id, object: "model", name: id, protocol: "chat-completions", protocols: ["chat-completions", "images", "messages", "responses"] });
    const waitForModel = (id) =>
      waitFor(
        async () => {
          const directory = await employeeDirectory();
          return id ? directory.length === 1 && directory[0].id === id : directory.length === 0;
        },
        `employee directory did not converge to ${id ?? "empty"}`,
        23_000,
      );
    const initial = await page();
    assert.equal(initial.etag, initialETag);
    assert.deepEqual(await employeeDirectory(), []);
    const badEndpoint = await submit({
      action: "add",
      etag: initial.etag,
      name: "local-fixture",
      baseURL: `http://user:${upstreamKey}@127.0.0.1:${upstreamPort}/v1`,
      models: "actual-local-model | huilima-chat",
      key: upstreamKey,
    });
    assert.equal(badEndpoint.status, 400);
    assert.ok(!(await badEndpoint.text()).includes(upstreamKey));
    await committed({
      action: "add",
      etag: initial.etag,
      name: "local-fixture",
      baseURL: `http://127.0.0.1:${upstreamPort}/v1`,
      models: "actual-local-model | huilima-chat",
      key: upstreamKey,
    });
    const published = await page();
    assert.notEqual(published.etag, initial.etag);
    assert.equal(
      published.doc.querySelector('textarea[name="models"]').value,
      "actual-local-model | huilima-chat",
    );
    const staleForm = await submit({ action: "remove", index: "0", etag: initial.etag });
    assert.equal(staleForm.status, 409);
    await staleForm.body.cancel();
    const staleWrite = await manage(configRoute, { method: "PUT", etag: initialETag, body: [] });
    assert.equal(staleWrite.status, 412);
    await staleWrite.body.cancel();
    await waitForModel("huilima-chat");
    assert.deepEqual(await employeeDirectory(), [expectedModel("huilima-chat")]);
    for (const [query, clientHeaders] of [
      ["", { "anthropic-version": "2023-06-01" }],
      ["", { "user-agent": "claude-cli" }],
      ["", { "user-agent": "grok-shell" }],
      ["?client_version=0.133.0", {}],
    ]) {
      const path = "/v1/models" + query;
      const [native, employee] = await Promise.all([
        fetch(origin + path, {
          headers: { ...clientHeaders, authorization: `Bearer ${accessKey}` },
          signal: AbortSignal.timeout(6000),
        }),
        fetch(gateway.origin + "/desk/model-api" + path, {
          headers: { ...clientHeaders, cookie },
          signal: AbortSignal.timeout(6000),
        }),
      ]);
      assert.equal(native.status, 200);
      assert.equal(employee.status, 200);
      const expected = await native.json();
      assert.ok(
        (query ? expected.models : expected.data)?.length > 0,
        `missing native models ${query}`,
      );
      assert.deepEqual(await employee.json(), expected);
    }
    assert.deepEqual(await employeeDirectory(), [expectedModel("huilima-chat")]);
    const models = await fetch(gateway.origin + "/desk/models", { headers: { cookie } });
    assert.equal(models.status, 200);
    const html = await models.text();
    assert.match(html, /huilima-chat/);
    for (const secret of [accessKey, upstreamKey, managementKey]) {
      assert.ok(!html.includes(secret), "employee portal disclosed a credential");
    }
    const relay = (route, model, request) =>
      fetch(
        `${gateway.origin}/desk/model-api/${route.startsWith("v1beta/") ? route : `v1/${route}`}`,
        {
          method: "POST",
          headers: { cookie, origin: gateway.origin, "content-type": "application/json" },
          body: JSON.stringify({ ...request, model }),
          signal: AbortSignal.timeout(10_000),
        },
      );
    for (const [route, body] of [
      ["chat/completions", { messages: [{ role: "user", content: "hello" }] }],
      ["messages", { max_tokens: 20, messages: [{ role: "user", content: "hello" }] }],
      ["responses", { input: "hello" }],
    ]) {
      const res = await relay(route, "huilima-chat", body);
      assert.equal(res.status, 200);
      const message = await res.json();
      const answer = {
        "chat/completions": () => message.choices[0].message.content,
        messages: () => message.content[0].text,
        responses: () => message.output.find((item) => item.type === "message").content[0].text,
      };
      assert.equal(answer[route](), "company-fixture-answer");

      const stream = await relay(route, "huilima-chat", { ...body, stream: true });
      assert.equal(stream.status, 200);
      assert.match(stream.headers.get("content-type") ?? "", /^text\/event-stream\b/);
      const lines = (await stream.text())
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim());
      const frames = lines.filter((line) => line !== "[DONE]").map((line) => JSON.parse(line));
      const delta = {
        "chat/completions": (frame) => frame.choices?.[0]?.delta?.content,
        messages: (frame) => (frame.type === "content_block_delta" ? frame.delta?.text : undefined),
        responses: (frame) =>
          frame.type === "response.output_text.delta" ? frame.delta : undefined,
      };
      assert.equal(frames.map(delta[route]).join(""), "company-fixture-answer", route);
      if (route === "chat/completions") {
        assert.equal(lines.at(-1), "[DONE]");
      } else {
        assert.equal(
          frames.at(-1)?.type,
          route === "messages" ? "message_stop" : "response.completed",
        );
      }
    }
    assert.deepEqual(
      seen,
      [false, true, false, true, false, true].map((stream) => ({
        path: "/v1/chat/completions",
        auth: true,
        stream,
        model: "actual-local-model",
      })),
    );
    const completed = await relay("completions", "huilima-chat", { prompt: "hello" });
    assert.equal(completed.status, 200);
    assert.equal((await completed.json()).choices[0].text, "company-fixture-answer");
    assert.equal(seen.at(-1).path, "/v1/chat/completions");
    const beforeCount = seen.length;
    const counted = await relay("messages/count_tokens", "huilima-chat", {
      messages: [{ role: "user", content: "hello" }],
    });
    assert.equal(counted.status, 200);
    assert.ok((await counted.json()).input_tokens > 0);
    assert.equal(seen.length, beforeCount, "CPA should count tokens locally for this endpoint");
    const compact = await relay("responses/compact", "huilima-chat", { input: "hello" });
    assert.equal(compact.status, 200);
    assert.equal((await compact.json()).id, "cmp_fixture");
    assert.deepEqual(seen.at(-1), {
      path: "/v1/responses/compact",
      auth: true,
      stream: false,
      model: "actual-local-model",
    });
    const gemini = "v1beta/models/huilima-chat";
    const contents = [{ role: "user", parts: [{ text: "hello" }] }];
    const blocked = await relay(`${gemini}:generateContent?key=ignored`, undefined, { contents });
    assert.equal(blocked.status, 404);
    await blocked.body.cancel();
    const generate = await relay(`${gemini}:generateContent`, undefined, { contents });
    assert.equal(generate.status, 200);
    const geminiText = (frame) =>
      frame.candidates?.[0]?.content?.parts?.map(({ text }) => text).join("") ?? "";
    assert.equal(geminiText(await generate.json()), "company-fixture-answer");
    const geminiStream = await relay(`${gemini}:streamGenerateContent?alt=sse`, undefined, {
      contents,
    });
    assert.equal(geminiStream.status, 200);
    assert.match(geminiStream.headers.get("content-type") ?? "", /^text\/event-stream\b/);
    const geminiFrames = (await geminiStream.text())
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => JSON.parse(line.slice(5)));
    assert.equal(geminiFrames.map(geminiText).join(""), "company-fixture-answer");
    assert.ok(seen.at(-1).auth);
    const geminiCount = await relay(`${gemini}:countTokens`, undefined, { contents });
    assert.equal(geminiCount.status, 200);
    assert.ok((await geminiCount.json()).totalTokens > 0);
    await verifyResponsesWebsocket(gateway, cookie);
    await verifyRealtimeSecret(gateway, cookie);
    const scopeWrite = await manage("/config/routing/retry/request-retry", {
      method: "PUT",
      etag: published.etag,
      body: 2,
    });
    assert.equal(scopeWrite.status, 200);
    await scopeWrite.body.cancel();
    const fresh = await page();
    await committed({
      action: "edit",
      index: "0",
      etag: fresh.etag,
      models: "actual-renamed-model | huilima-renamed",
      key: rotatedUpstreamKey,
    });
    const unaffected = await manage("/config/routing/retry/request-retry");
    assert.equal(await unaffected.json(), 2);
    await waitForModel("huilima-renamed");
    const changed = await relay("chat/completions", "huilima-renamed", {
      messages: [{ role: "user", content: "hello" }],
    });
    assert.equal(changed.status, 200);
    assert.equal((await changed.json()).choices[0].message.content, "company-fixture-answer");
    assert.deepEqual(seen.at(-1), {
      path: "/v1/chat/completions",
      auth: true,
      stream: false,
      model: "actual-renamed-model",
    });
    const edit = {
      action: "edit",
      index: "0",
      models: "actual-renamed-model | huilima-renamed",
    };
    const beforeHeader = await page();
    const providerSnapshot = async () => {
      const response = await manage("/config");
      assert.equal(response.status, 200);
      return (await response.json())["api-keys"]["openai-compatibility"][0];
    };
    const apiAddress = `http://127.0.0.1:${upstreamPort}/v1`;
    const nativeEdit = await manage(configRoute, {
      method: "PUT",
      etag: beforeHeader.etag,
      body: [{ ...(await providerSnapshot()), headers: { "X-Fixture-Token": upstreamHeader } }],
    });
    assert.equal(nativeEdit.status, 200);
    await nativeEdit.body.cancel();
    const editForm = await page();
    const addressField = editForm.doc.querySelector(
      'details form:has([value="edit"]) input[name="baseURL"]',
    );
    assert.equal(
      addressField?.value,
      "",
      "edit form must allow changing the address without showing the old path",
    );
    const migratedAddress = `http://127.0.0.1:${upstreamPort}/migrated/v1`;
    const staleAddress = await submit({
      ...edit,
      etag: beforeHeader.etag,
      baseURL: migratedAddress,
    });
    assert.equal(staleAddress.status, 409);
    await staleAddress.body.cancel();
    const invalidAddress = await submit({
      ...edit,
      etag: editForm.etag,
      baseURL: `${migratedAddress}?key=secret`,
    });
    assert.equal(invalidAddress.status, 400);
    await invalidAddress.body.cancel();
    await committed({ ...edit, etag: editForm.etag, baseURL: apiAddress });
    const preserved = await providerSnapshot();
    assert.ok(
      preserved.keys[0]["api-key"] === rotatedUpstreamKey,
      "current address lost its API key",
    );
    assert.ok(
      preserved.headers["X-Fixture-Token"] === upstreamHeader,
      "current address lost its custom header",
    );
    const chat = async () => {
      const response = await relay("chat/completions", "huilima-renamed", {
        messages: [{ role: "user", content: "hello" }],
      });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).choices[0].message.content, "company-fixture-answer");
    };
    await committed({ ...edit, etag: (await page()).etag, baseURL: migratedAddress });
    const migrated = await providerSnapshot();
    assert.equal(migrated["base-url"], migratedAddress);
    assert.ok(!migrated.keys?.length && !Object.keys(migrated.headers ?? {}).length);
    await waitFor(async () => {
      await chat();
      return migratedRequests.length !== 0;
    }, "CPA did not hot-reload the new keyless address");
    assert.deepEqual(migratedRequests.at(-1), {
      path: "/migrated/v1/chat/completions",
      authorization: "none",
      customHeaderPresent: false,
    });
    const securedAddress = `http://127.0.0.1:${upstreamPort}/secured/v1`;
    await committed({
      ...edit,
      etag: (await page()).etag,
      baseURL: securedAddress,
      key: rotatedUpstreamKey,
    });
    await waitFor(async () => {
      await chat();
      return migratedRequests.at(-1)?.path.startsWith("/secured/");
    }, "CPA did not hot-reload the new keyed address");
    assert.deepEqual(migratedRequests.at(-1), {
      path: "/secured/v1/chat/completions",
      authorization: "replacement",
      customHeaderPresent: false,
    });
    await committed({ action: "remove", index: "0", etag: (await page()).etag });
    await waitForModel();
    assert.deepEqual(await employeeDirectory(), []);

    const protocols = await page();
    assert.ok(protocols.doc.querySelector('select[name="family"] option[value="claude"]'));
    const claudeEndpoint = {
      action: "add",
      family: "claude",
      etag: protocols.etag,
      name: "native-fixture",
      baseURL: `http://127.0.0.1:${upstreamPort}/native`,
      models: "claude-sonnet-4-5 | huilima-native",
    };
    const missingNativeKey = await submit(claudeEndpoint);
    assert.equal(missingNativeKey.status, 400);
    await missingNativeKey.body.cancel();
    const rejectedFamily = await submit({
      ...claudeEndpoint,
      family: "unmanaged/provider",
      key: upstreamKey,
    });
    assert.equal(rejectedFamily.status, 400);
    await rejectedFamily.body.cancel();
    await committed({ ...claudeEndpoint, key: upstreamKey });
    await waitForModel("huilima-native");
    const native = await relay("chat/completions", "huilima-native", {
      messages: [{ role: "user", content: "hello" }],
    });
    assert.equal(native.status, 200);
    assert.equal((await native.json()).choices[0].message.content, "native-claude-answer");
    assert.deepEqual(claudeRequests, [{ model: "claude-sonnet-4-5", key: true }]);
    const nativePage = await page();
    assert.ok(nativePage.doc.querySelector('form input[name="family"][value="claude"]'));
    const unkeyedMigration = await submit({
      ...edit,
      family: "claude",
      etag: nativePage.etag,
      baseURL: `http://127.0.0.1:${upstreamPort}/other-native`,
    });
    assert.equal(unkeyedMigration.status, 400);
    await unkeyedMigration.body.cancel();
    await committed({ action: "remove", family: "claude", index: "0", etag: nativePage.etag });
    await waitForModel();

    for (const [family, model] of Object.entries({
      gemini: "gemini-2.5-flash",
      interactions: "gemini-3.1-pro-preview",
      vertex: "gemini-2.5-flash",
      codex: "gpt-5.4",
      xai: "grok-4.3",
      meta: "muse-spark-1.3",
    })) {
      const current = await page();
      assert.ok(current.doc.querySelector(`select[name="family"] option[value="${family}"]`));
      const baseURL = `http://127.0.0.1:${upstreamPort}/providers/${family}`;
      await committed({
        ...claudeEndpoint,
        family,
        etag: current.etag,
        baseURL,
        models: `${model} | huilima-${family}${family === "xai" ? "\ngrok-imagine-video" : ""}`,
        key: upstreamKey,
      });
      const response = await manage("/config");
      assert.equal(response.status, 200);
      const { [family]: groups, ["openai-compatibility"]: compat } = (await response.json())[
        "api-keys"
      ];
      assert.ok(!compat?.length);
      assert.equal(groups.length, 1);
      assert.equal(groups[0]["base-url"], baseURL);
      assert.equal(groups[0].models.find(({ name }) => name === model)?.alias, `huilima-${family}`);
      assert.ok(groups[0].keys[0]["api-key"] === upstreamKey, `${family} credential was not saved`);
      if (family === "xai")
        await verifyVideos(gateway, cookie, videoRequests, employeeDirectory, waitFor);
      if (family === "interactions") {
        await waitForModel("huilima-interactions");
        await verifyInteractions(relay, model, interactionRequests);
      }
      await committed({ action: "remove", family, index: "0", etag: response.headers.get("etag") });
    }

    await verifyImages({
      gateway,
      cookie,
      page,
      submit,
      committed,
      upstreamPort,
      upstreamKey,
      employeeDirectory,
      origin,
      headers,
      relay,
      imageRequests,
    });

    await verifySubscriptionInventory({
      configDir,
      upstreamPort,
      subscriptionPage,
      subscriptionForm,
      waitFor,
      closeInitialCPA,
      startCPA,
      cookie,
      adminCookie,
      gateway,
    });
  },
);
