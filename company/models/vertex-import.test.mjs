import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { JSDOM } from "jsdom";
import {
  localFilename,
  serviceAccount,
  startImportGateway,
  subscriptionsPath,
  upload,
} from "../gateway/test/vertex-import-fixture.mjs";
import { initializeCPA } from "./init.mjs";
import { start, stop, waitFor } from "./test/runtime.mjs";

test(
  "independent /admin/ imports a synthetic Vertex account into real CPA storage",
  { timeout: 30000 },
  async (t) => {
    const binary = process.env.HUILIMA_CPA_BIN;
    assert.ok(binary, "Set HUILIMA_CPA_BIN to the binary built from the pinned CPA source");
    const root = await mkdtemp(join(tmpdir(), "huilima-vertex-cpa-"));
    let child, ended;
    t.after(async () => {
      child?.kill();
      await ended;
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    });
    const reserve = createServer();
    const port = await start(reserve);
    await stop(reserve);
    const origin = `http://127.0.0.1:${port}`;
    const cpaHome = join(root, "cpa");
    const authDir = join(cpaHome, "auth");
    await initializeCPA(cpaHome, port);
    const authFiles = async () => (await readdir(authDir)).filter((name) => name.endsWith(".json"));
    const managementKey = (await readFile(join(cpaHome, "management.key"), "utf8")).trim();
    const headers = { authorization: `Bearer ${managementKey}` };
    child = spawn(binary, ["-config", join(cpaHome, "config.yaml"), "-local-model"], {
      cwd: root,
      stdio: "ignore",
      windowsHide: true,
      env: {
        SystemRoot: process.env.SystemRoot,
        TMP: root,
        TEMP: root,
        HOME: root,
        USERPROFILE: root,
        HTTP_PROXY: "http://127.0.0.1:1",
        HTTPS_PROXY: "http://127.0.0.1:1",
        NO_PROXY: "127.0.0.1",
      },
    });
    ended = once(child, "close").catch(() => {});
    const inventory = () =>
      fetch(`${origin}/v8/management/credentials?page=1&page_size=10`, {
        headers,
        signal: AbortSignal.timeout(1000),
      });
    await waitFor(async () => {
      assert.equal(child.exitCode, null, "CPA exited before serving its management API");
      const result = await inventory().catch(() => undefined);
      await result?.body?.cancel();
      return result?.status === 200;
    }, "CPA did not start");
    const gateway = await startImportGateway(t, origin, cpaHome);
    const { home, request, admin, employee } = gateway;
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const account = serviceAccount(privateKey.export({ format: "pem", type: "pkcs8" }));
    const privateMarkers = [
      managementKey,
      localFilename,
      account.project_id,
      account.client_email,
      account.private_key_id,
      account.private_key.split("\n")[1],
      authDir,
    ];
    const page = async (path, cookie = admin) => {
      const response = await request(path, cookie);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      const html = await response.text();
      assert.ok(
        privateMarkers.every((value) => !html.includes(value)),
        "gateway page exposed a private field",
      );
      return JSDOM.fragment(html);
    };
    const overview = await page("/admin/");
    const models = await page(
      overview.querySelector('a[href="/admin/settings/models"]').getAttribute("href"),
    );
    const path = models.querySelector('a[href$="/subscriptions"]').getAttribute("href");
    assert.equal(path, subscriptionsPath);
    const form = (await page(path)).querySelector('form[enctype="multipart/form-data"]');
    assert.ok(form, "missing native multipart upload form");
    assert.equal(form.method, "post");
    assert.equal(form.getAttribute("action"), path);
    assert.equal(form.elements.file.type, "file");
    assert.equal(form.elements.file.required, true);
    assert.match(form.elements.file.accept, /\.json/);
    assert.equal(form.elements.location.required, false);
    assert.equal(
      (await page(path.replace("/admin/", "/desk/"), employee)).querySelector('input[type="file"]'),
      null,
    );
    for (const response of [
      await request(path, employee, upload(account)),
      await request(path, admin, upload(account), "https://other.invalid"),
    ])
      assert.equal(response.status, 403);
    const invalid = await request(
      path,
      admin,
      upload({ ...account, private_key: "synthetic-invalid-pem" }),
    );
    assert.equal(invalid.status, 422);
    assert.equal(await invalid.text(), "CPA 未接受此 Vertex 服务账号文件。");
    assert.deepEqual(await authFiles(), []);

    const filename = `vertex-${account.project_id}.json`;
    for (const [input, expected] of [
      ["", "us-central1"],
      ["europe-west4", "europe-west4"],
    ]) {
      const response = await request(form.getAttribute("action"), admin, upload(account, input));
      assert.equal(response.status, 303);
      assert.equal(await response.text(), "");
      const redirect = response.headers.get("location");
      assert.equal(redirect, path + "?imported=1");
      assert.equal(
        (await page(redirect)).querySelector('[role="status"]').textContent,
        "Vertex 服务账号已导入 CPA。",
      );
      assert.deepEqual(await authFiles(), [filename]);
      const saved = JSON.parse(await readFile(join(authDir, filename), "utf8"));
      assert.equal(saved.type, "vertex");
      assert.equal(saved.location, expected);
      assert.ok(saved.service_account.client_x509_cert_url === account.client_x509_cert_url);
      assert.ok(saved.service_account.auth_uri === account.auth_uri);
      assert.ok(saved.project_id === account.project_id && saved.email === account.client_email);
      assert.ok(
        createPublicKey(saved.service_account.private_key).equals(publicKey),
        "CPA did not save the imported RSA key",
      );
    }
    await waitFor(
      async () =>
        (await (await inventory()).json()).files.some(
          (row) => row.provider === "vertex" && row.name === filename,
        ),
      "CPA did not register the saved credential",
    );
    const channel = process.env.HUILIMA_BROWSER_CHANNEL;
    if (channel) {
      assert.ok(["chrome", "msedge"].includes(channel));
      const { verifyBrowserImport } = await import("./test/vertex-import-browser.mjs");
      const version = await verifyBrowserImport({
        channel,
        root,
        gateway,
        account,
        privateMarkers,
      });
      const saved = JSON.parse(await readFile(join(authDir, filename), "utf8"));
      assert.equal(saved.location, "global");
      assert.ok(createPublicKey(saved.service_account.private_key).equals(publicKey));
      t.diagnostic(
        `${channel} ${version}：原生文件选择、422 页内重选、303 返回和 CPA 凭据读回通过。`,
      );
    }
    for (const entry of await readdir(home, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const data = await readFile(join(entry.parentPath, entry.name));
      assert.ok(
        privateMarkers.every((value) => !data.includes(value)),
        "gateway retained an upload or CPA response field",
      );
    }
  },
);
