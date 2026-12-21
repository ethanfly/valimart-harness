import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import test from "node:test";
import { startGateway } from "../server.mjs";

async function fixtureServer(handler) {
  const server = createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  };
}

async function expectProbe(request, path, status, body) {
  const response = await request(path);
  assert.equal(response.status, status, path);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(await response.text(), body);
}

test(
  "capability probes recover independently and never block gateway liveness",
  { timeout: 30_000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "huilima-readiness-"));
    let memoryRequests = 0;
    let redirects = 0;
    let memoryMode = "hang";
    let catalogRequests = 0;
    let gateway;
    let unconfigured;
    const memory = await fixtureServer((req, res) => {
      if (req.url === "/follow") {
        redirects++;
        return res.end("ignored");
      }
      assert.equal(req.url, "/healthz");
      assert.equal(req.headers.authorization, undefined);
      memoryRequests++;
      if (memoryMode === "hang") return;
      if (memoryMode === "redirect") {
        res.writeHead(302, { Location: "/follow" });
        return res.end();
      }
      res.end(JSON.stringify({ ok: true, banks: { privateBank: true } }));
    });
    const models = await fixtureServer((req, res) => {
      assert.equal(req.url, "/v1/models");
      catalogRequests++;
      if (req.headers.authorization !== "Bearer company-key") {
        res.writeHead(401);
        return res.end("private authorization error");
      }
      res.end(JSON.stringify({ data: [{ id: "private-model" }] }));
    });
    t.after(async () => {
      await gateway?.close();
      await unconfigured?.close();
      await Promise.all([memory.close(), models.close()]);
      await rm(root, { recursive: true, force: true });
    });

    const key = join(root, "key");
    await writeFile(key, "wrong-key");
    gateway = await startGateway({
      tenantId: "company",
      home: root,
      krouterOrigin: memory.origin,
      cpaOrigin: models.origin,
      cpaKeyFile: key,
      port: 0,
    });
    const request = (path) => fetch(gateway.origin + path, { signal: AbortSignal.timeout(8_000) });
    const probes = Array.from({ length: 16 }, () =>
      expectProbe(request, "/readyz/memory", 503, "unavailable"),
    );
    const memoryOutage = Promise.all(probes);
    // 立即注册 rejection，后面还要验证默认通道可用。
    memoryOutage.catch(() => {});
    await expectProbe(request, "/healthz", 200, "ok");
    const login = await request("/desk/");
    assert.equal(login.status, 200);
    assert.match(await login.text(), /员工登录/);
    await expectProbe(request, "/readyz/models", 503, "unavailable");
    assert.equal(catalogRequests, 1);
    await memoryOutage;
    assert.equal(memoryRequests, 1);

    await writeFile(key, "company-key");
    await wait(2_100);
    await expectProbe(request, "/readyz/models", 200, "ok");
    await expectProbe(request, "/readyz/models", 200, "ok");
    assert.equal(catalogRequests, 2);
    memoryMode = "redirect";
    await expectProbe(request, "/readyz/memory", 503, "unavailable");
    assert.equal(redirects, 0);
    memoryMode = "ok";
    await wait(2_100);
    await expectProbe(request, "/readyz/memory", 200, "ok");
    assert.equal(memoryRequests, 3);

    unconfigured = await startGateway({
      tenantId: "company",
      home: join(root, "memory-only"),
      krouterOrigin: memory.origin,
      port: 0,
    });
    await expectProbe(
      (path) => fetch(unconfigured.origin + path),
      "/readyz/models",
      404,
      "disabled",
    );
    assert.equal(catalogRequests, 2);
  },
);
