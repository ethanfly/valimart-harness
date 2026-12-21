import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { startGateway } from "../server.mjs";
import { employeeDirectory } from "../employees.mjs";

const prefix = "/desk/model-api";

test("video jobs can be resolved only by their creator across gateway restart", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "huilima-video-"));
  const seen = [];
  const upstream = createServer(async (req, res) => {
    seen.push([req.method, req.url]);
    if (req.method === "POST")
      for await (const _ of req) {
        /* consume upload */
      }
    if (req.url.endsWith("/content?variant=video")) {
      res.writeHead(200, { "Content-Type": "video/mp4", "Set-Cookie": "secret=1" });
      return res.end(Buffer.from([1, 2, 3]));
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    const result = req.url.startsWith("/openai/")
      ? { id: "video_fixture" }
      : { request_id: "native_fixture" };
    return res.end(JSON.stringify(result));
  });
  let gateway;
  t.after(async () => {
    await gateway?.close();
    await new Promise((done) => upstream.close(done));
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  await new Promise((done) => upstream.listen(0, "127.0.0.1", done));
  const tenantId = "test-video";
  const cpaOrigin = `http://127.0.0.1:${upstream.address().port}`;
  const cpaKeyFile = join(root, "cpa.key");
  await writeFile(cpaKeyFile, "fixture-service-key");
  const password = "test-only-video-password";
  const directory = employeeDirectory(join(root, "employees.sqlite"), tenantId);
  try {
    for (const employeeId of ["creator", "peer"])
      await directory.provision({
        employeeId,
        roleId: "design",
        displayName: employeeId,
        password,
      });
  } finally {
    directory.close();
  }
  const options = {
    home: root,
    tenantId,
    krouterOrigin: cpaOrigin,
    cpaOrigin,
    cpaKeyFile,
    port: 0,
  };
  gateway = await startGateway(options);
  async function login(account) {
    const result = await fetch(gateway.origin + "/desk/login", {
      method: "POST",
      redirect: "manual",
      headers: { origin: gateway.origin },
      body: new URLSearchParams({ account, password }),
    });
    assert.equal(result.status, 303);
    await result.body.cancel();
    return result.headers.get("set-cookie").split(";")[0];
  }
  const creator = await login("creator");
  const peer = await login("peer");
  const request = (path, cookie, body) =>
    fetch(gateway.origin + prefix + path, {
      method: body ? "POST" : "GET",
      headers: { cookie, origin: gateway.origin, "content-type": "application/json" },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(4000),
    });
  for (const [path, body] of [
    ["/v1/videos", { prompt: "clouds", request_id: "native_fixture" }],
    ["/openai/v1/videos", { prompt: "clouds", input_reference: { file_id: "external" } }],
    [
      "/v1/videos/edits",
      { prompt: "clouds", video: { url: "https://example.test/video", file_id: "foreign" } },
    ],
    ["/v1/videos/extensions", { prompt: "clouds", video: { url: "file:///secret" } }],
  ]) {
    const rejected = await request(path, creator, body);
    assert.equal(rejected.status, 400);
    await rejected.body.cancel();
  }
  assert.deepEqual(seen, []);
  assert.deepEqual(
    await (await request("/v1/videos/generations", creator, { prompt: "clouds" })).json(),
    { request_id: "native_fixture" },
  );
  assert.deepEqual(
    await (await request("/openai/v1/videos", creator, { prompt: "clouds" })).json(),
    { id: "video_fixture" },
  );
  const collision = await request("/openai/v1/videos", peer, { prompt: "clouds" });
  assert.equal(collision.status, 502);
  await collision.body.cancel();
  await gateway.close();
  gateway = await startGateway(options);
  const beforeReads = seen.length;
  for (const [path, cookie] of [
    ["/openai/v1/videos/video_fixture", peer],
    ["/openai/v1/videos/video_fixture/content", peer],
    ["/openai/v1/videos/unregistered", creator],
    ["/v1/videos/video_fixture", creator],
    ["/v1/videos/native_fixture", peer],
  ]) {
    const denied = await request(path, cookie);
    assert.equal(denied.status, 404);
    await denied.body.cancel();
  }
  assert.equal(seen.length, beforeReads);
  assert.equal(
    (await (await request("/v1/videos/native_fixture", creator)).json()).request_id,
    "native_fixture",
  );
  assert.equal(
    (await (await request("/openai/v1/videos/video_fixture", creator)).json()).id,
    "video_fixture",
  );
  const download = await request("/openai/v1/videos/video_fixture/content?variant=video", creator);
  assert.equal(download.status, 200);
  assert.equal(download.headers.get("content-type"), "video/mp4");
  assert.equal(download.headers.get("set-cookie"), null);
  assert.deepEqual(new Uint8Array(await download.arrayBuffer()), Uint8Array.of(1, 2, 3));
});
