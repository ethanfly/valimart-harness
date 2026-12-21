import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { initializeCPA } from "../../models/init.mjs";
import { start, stop } from "../../models/test/runtime.mjs";
import {
  serviceAccount,
  startImportGateway,
  subscriptionsPath,
  upload,
} from "./vertex-import-fixture.mjs";

// 只发送请求头。网关必须在收到任何文件内容之前返回最终拒绝响应。
async function headersOnly(url, headers) {
  const req = request(url, { method: "POST", headers, signal: AbortSignal.timeout(3000) });
  const response = once(req, "response");
  req.flushHeaders();
  try {
    const [res] = await response;
    res.resume();
    return res.statusCode;
  } finally {
    req.destroy();
  }
}

test("Vertex subscription upload through the gateway", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "huilima-vertex-upstream-"));
  const cpaHome = join(root, "private");
  const account = serviceAccount("synthetic-private-marker");
  const upstreamRoute = "/v8/management/oauth/import?provider=vertex";
  const privateReply = "private-upstream-diagnostic";
  const forwards = [];
  let reply = 200;
  let responseBody = { status: "ok", "auth-file": privateReply };
  let key;
  let duringForward;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const fields = await new Response(Buffer.concat(chunks), { headers: req.headers }).formData();
    const file = fields.get("file");
    const { quota_project_id: quotaProject, ...data } = JSON.parse(await file.text());
    forwards.push({
      url: req.url,
      method: req.method,
      authorized: req.headers.authorization === `Bearer ${key}`,
      cookie: req.headers.cookie,
      fields: [...fields.keys()],
      filename: file.name,
      type: file.type,
      matches:
        Object.keys(data).length === Object.keys(account).length &&
        Object.entries(account).every(([field, value]) => data[field] === value),
      ...(quotaProject !== undefined && { quotaProject }),
      location: fields.get("location"),
    });
    await duringForward?.();
    res.writeHead(reply, {
      "content-type": "application/json",
      ...(reply === 307 && { location: "/different-destination" }),
    });
    res.end(JSON.stringify(responseBody));
  });
  t.after(async () => {
    await stop(server);
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const port = await start(server);
  await initializeCPA(cpaHome, port);
  key = (await readFile(join(cpaHome, "management.key"), "utf8")).trim();
  const gateway = await startImportGateway(t, `http://127.0.0.1:${port}`, cpaHome);
  const { origin, admin, employee } = gateway;
  const post = (body, path = subscriptionsPath) => gateway.request(path, admin, body);
  const desk = subscriptionsPath.replace("/admin/", "/desk/");
  const headers = {
    "content-type": "multipart/form-data; boundary=fixture",
    "content-length": "512",
  };

  await t.test("admin audience and exact Origin are required before reading the body", async () => {
    const employeeInAdminCookie = admin.split("=", 1)[0] + "=" + employee.split("=")[1];
    for (const [path, cookie, source] of [
      [subscriptionsPath, "", origin],
      [subscriptionsPath, employee, origin],
      [subscriptionsPath, employeeInAdminCookie, origin],
      [subscriptionsPath, admin, undefined],
      [subscriptionsPath, admin, "null"],
      [subscriptionsPath, admin, "https://other.invalid"],
      [desk, employee, origin],
    ]) {
      assert.equal(
        await headersOnly(origin + path, { ...headers, cookie, ...(source && { origin: source }) }),
        403,
      );
    }
    assert.equal(forwards.length, 0);
  });

  await t.test(
    "malformed files, alternate destinations and ambiguous fields never reach CPA",
    async () => {
      const inputs = [
        new FormData(),
        upload("{bad"),
        upload("[]"),
        upload(""),
        upload({ ...account, type: "external_account" }),
        upload({ ...account, project_id: "../other" }),
        upload({ ...account, token_uri: "https://other.invalid/token" }),
        upload(account, "https://other.invalid"),
        upload(account, "a".repeat(33)),
      ];
      for (const [field, value] of [
        ["file", "local-path.json"],
        ["location", "global"],
        ["path", "local-path.json"],
        ["provider", "codex"],
      ]) {
        const form = upload(account, "global");
        form.append(field, value);
        inputs.push(form);
      }
      const pointer = new FormData();
      pointer.set("file", "local-path.json");
      inputs.push(pointer);
      const badEncoding = upload(account);
      badEncoding.set("file", new Blob([Buffer.from([0xff])]), "x.json");
      inputs.push(badEncoding);
      for (const body of inputs) {
        const result = await post(body);
        assert.equal(result.status, 400);
        assert.equal(await result.text(), "请检查 Vertex 服务账号 JSON 文件和地区。");
      }
      assert.equal(
        (await post(upload(account), `${subscriptionsPath}?provider=vertex`)).status,
        400,
      );
      assert.equal((await post(JSON.stringify(account))).status, 415);
      assert.equal(forwards.length, 0);
    },
  );

  await t.test("file and envelope limits cover declared and chunked bodies", async () => {
    assert.equal((await post(upload(" ".repeat(16 * 1024 + 1)))).status, 413);
    assert.equal(
      await headersOnly(origin + subscriptionsPath, {
        ...headers,
        "content-length": 32769,
        origin,
        cookie: admin,
      }),
      413,
    );
    const req = request(origin + subscriptionsPath, {
      method: "POST",
      headers: { "content-type": headers["content-type"], cookie: admin, origin },
      signal: AbortSignal.timeout(3000),
    });
    const response = once(req, "response");
    req.write(Buffer.alloc(16384));
    req.end(Buffer.alloc(16385));
    const [res] = await response;
    res.resume();
    assert.equal(res.statusCode, 413);
    assert.equal(forwards.length, 0);
  });

  await t.test(
    "one fixed management POST carries only a rebuilt file and optional location",
    async () => {
      const response = await post(upload(account, "europe-west4"));
      assert.equal(response.status, 303);
      assert.equal(response.headers.get("location"), subscriptionsPath + "?imported=1");
      assert.equal(await response.text(), "");
      assert.deepEqual(forwards, [
        {
          url: upstreamRoute,
          method: "POST",
          authorized: true,
          cookie: undefined,
          fields: ["file", "location"],
          filename: "service-account.json",
          type: "application/json",
          matches: true,
          location: "europe-west4",
        },
      ]);
    },
  );

  await t.test(
    "ordinary account metadata does not constrain import or override CPA inputs",
    async () => {
      const form = upload({
        ...account,
        quota_project_id: "sample-other-project",
        metadata: { label: "示例" },
        Token_URI: "https://other.invalid",
        installed: {},
      });
      assert.equal((await post(form)).status, 303);
      assert.equal(forwards.at(-1).matches, true);
      assert.equal(forwards.at(-1).quotaProject, "sample-other-project");
    },
  );

  await t.test(
    "CPA's minimal service account fields do not require an email or OAuth metadata",
    async () => {
      const minimal = {
        project_id: "fixture.example:domain-project",
        private_key: account.private_key,
      };
      const response = await post(upload(minimal, " Global "));
      assert.equal(response.status, 303);
      assert.equal(forwards.at(-1).location, "global");
    },
  );

  await t.test(
    "CPA rejection, redirect and unconfirmed success have fixed errors and no retry",
    async () => {
      for (const [code, status] of [
        [400, 422],
        [500, 503],
        [307, 503],
        [200, 503],
      ]) {
        reply = code;
        responseBody = { status: "error", message: privateReply, email: account.client_email };
        const before = forwards.length;
        const response = await post(upload(account, ""));
        assert.equal(response.status, status);
        const message = await response.text();
        assert.equal(
          message,
          status === 422 ? "CPA 未接受此 Vertex 服务账号文件。" : "模型管理服务暂不可用。",
        );
        assert.equal(forwards.length, before + 1);
        assert.equal(forwards.at(-1).url, upstreamRoute);
        assert.deepEqual(forwards.at(-1).fields, ["file"]);
      }
    },
  );
  await t.test(
    "a browser sees the original denial if its admin session is revoked mid-import",
    async () => {
      reply = 400;
      duringForward = async () => {
        const loggedOut = await gateway.request("/admin/logout", admin, new URLSearchParams());
        assert.equal(loggedOut.status, 303);
      };
      const before = forwards.length;
      const response = await fetch(origin + subscriptionsPath, {
        method: "POST",
        headers: { origin, cookie: admin, accept: "text/html" },
        body: upload(account),
        redirect: "manual",
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(forwards.length, before + 1);
      assert.equal(response.status, 401);
      assert.equal(await response.text(), "请重新登录。");
      const afterLogout = await post(upload(account));
      assert.equal(afterLogout.status, 403);
      assert.equal(forwards.length, before + 1);
    },
  );
});
