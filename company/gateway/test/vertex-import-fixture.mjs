import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { employeeDirectory } from "../employees.mjs";
import { startGateway } from "../server.mjs";

export const subscriptionsPath = "/admin/settings/models/subscriptions";
export const localFilename = "local-vertex-fixture.json";

export function serviceAccount(privateKey) {
  const email = "vertex-fixture@example.invalid";
  return {
    type: "service_account",
    project_id: "huilima-vertex-fixture",
    private_key_id: "synthetic-key-id",
    private_key: privateKey,
    client_email: email,
    client_id: "100000000000000000001",
    auth_uri: "https://accounts.google.com/o/oauth2/auth",
    token_uri: "https://oauth2.googleapis.com/token",
    auth_provider_x509_cert_url: "https://www.googleapis.com/oauth2/v1/certs",
    client_x509_cert_url: `https://www.googleapis.com/robot/v1/metadata/x509/${encodeURIComponent(email)}`,
    universe_domain: "googleapis.com",
  };
}

export function upload(account, location) {
  const form = new FormData();
  const file = typeof account === "string" ? account : JSON.stringify(account);
  form.set("file", new Blob([file], { type: "application/json" }), localFilename);
  if (location !== undefined) form.set("location", location);
  return form;
}

export async function startImportGateway(t, cpaOrigin, cpaHome) {
  const home = await mkdtemp(join(tmpdir(), "huilima-vertex-gateway-"));
  let gateway;
  t.after(async () => {
    await gateway?.close();
    await rm(home, { recursive: true, force: true, maxRetries: 3 });
  });
  const tenantId = "vertex-fixture";
  const account = "fixture.manager";
  const password = randomBytes(24).toString("hex");
  const directory = employeeDirectory(join(home, "employees.sqlite"), tenantId);
  try {
    await directory.provision({
      employeeId: account,
      roleId: "ops",
      displayName: "管理员",
      password,
    });
    directory.setSetupStep("complete");
  } finally {
    directory.close();
  }
  gateway = await startGateway({
    home,
    tenantId,
    cpaOrigin,
    settingsAdmin: account,
    port: 0,
    cpaKeyFile: join(cpaHome, "service.key"),
    cpaManagementKeyFile: join(cpaHome, "management.key"),
  });
  const { origin } = gateway;
  const request = (path, cookie, body, source = origin) =>
    fetch(origin + path, {
      method: body === undefined ? "GET" : "POST",
      body,
      headers: { cookie, origin: source },
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
    });
  const login = async (path) => {
    const response = await request(path, "", new URLSearchParams({ account, password }));
    assert.equal(response.status, 303);
    return response.headers.get("set-cookie").split(";", 1)[0];
  };
  return {
    home,
    origin,
    request,
    loginFields: { account, password },
    admin: await login("/admin/login"),
    employee: await login("/desk/login"),
  };
}
