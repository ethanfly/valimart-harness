import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

async function verifyAccountAuthorization({
  configDir,
  email,
  codexFileName,
  codexAccessToken,
  codexRefreshToken,
  savedAccounts,
  command,
  waitFor,
  subscriptionForm,
  subscriptionPage,
  cookie,
  adminCookie,
  gateway,
}) {
  // CPA constructs recovery and SIWC URLs locally. Never send synthetic credentials to OpenAI.
  await writeFile(
    join(configDir, "auth", codexFileName),
    JSON.stringify({
      type: "codex",
      auth_kind: "oauth",
      email,
      access_token: codexAccessToken,
      refresh_token: codexRefreshToken,
      expired: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      last_refresh: new Date().toISOString(),
      proxy_url: "http://127.0.0.1:1",
    }),
    { flag: "wx", mode: 0o600 },
  );
  const codexRow = async () =>
    [...(await savedAccounts()).querySelectorAll("li")].find(
      (row) => row.querySelector("strong")?.textContent === "Codex",
    );
  await waitFor(async () => Boolean(await codexRow()), "CPA did not load the Codex fixture");
  const recover = command(await codexRow(), "recover");
  const bind = command(await codexRow(), "bind-siwc");
  assert.equal(recover.account, bind.account);
  assert.equal((await subscriptionForm(recover, cookie)).status, 403);
  assert.equal((await subscriptionForm(bind, adminCookie, "https://other.invalid")).status, 403);

  const currentFlow = async () => {
    const doc = await subscriptionPage();
    const id = doc.querySelector('input[name="id"]').value;
    const open = doc.querySelector('a[target="_blank"]').getAttribute("href");
    const launch = await fetch(`${gateway.origin}${open}`, {
      headers: { cookie: adminCookie },
      redirect: "manual",
    });
    assert.equal(launch.status, 303);
    return { id, url: new URL(launch.headers.get("location")) };
  };
  assert.equal((await subscriptionForm(recover)).status, 303);
  const recovery = await currentFlow();
  assert.equal(recovery.url.hostname, "auth.openai.com");
  assert.equal((await subscriptionForm(bind)).status, 409);
  assert.equal((await subscriptionForm({ action: "cancel", id: recovery.id })).status, 303);

  assert.equal((await subscriptionForm(bind)).status, 303);
  const siwc = await currentFlow();
  assert.equal(siwc.url.hostname, "auth.openai.com");
  assert.equal(siwc.url.searchParams.get("redirect_uri"), "http://127.0.0.1:1455/auth/callback");
  const siwcCallback = new URL(siwc.url.searchParams.get("redirect_uri"));
  siwcCallback.searchParams.set("state", siwc.url.searchParams.get("state"));
  siwcCallback.searchParams.set("error", "access_denied");
  assert.equal(
    (await subscriptionForm({ action: "callback", id: siwc.id, callback: siwcCallback })).status,
    303,
  );
  assert.match(
    (await subscriptionPage()).querySelector('[role="status"]').textContent,
    /授权未成功/,
  );
}

export async function verifySubscriptionInventory({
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
}) {
  const privateName = "private-fixture-identity.json";
  const email = "private-fixture-email@example.invalid";
  const file = join(configDir, "auth", privateName);
  // A synthetic file exercises persistence, not an authorized vendor account.
  // No token is present and the executor's optional base URL is explicitly local.
  await writeFile(
    file,
    JSON.stringify({
      type: "devin",
      auth_kind: "oauth",
      email,
      base_url: `http://127.0.0.1:${upstreamPort}`,
    }),
    { flag: "wx", mode: 0o600 },
  );
  const codexFileName = "private-codex-fixture.json";
  const codexAccessToken = randomBytes(28).toString("hex");
  const codexRefreshToken = randomBytes(28).toString("hex");
  const savedAccounts = async () => {
    const doc = await subscriptionPage();
    const section = doc.querySelector('section[aria-label="已保存的订阅账号"]');
    const html = section.outerHTML;
    for (const value of [email, privateName, codexFileName, codexAccessToken, codexRefreshToken])
      assert.ok(!html.includes(value), "subscription inventory disclosed private identity");
    return section;
  };
  await waitFor(
    async () => (await savedAccounts()).querySelector("form") !== null,
    "CPA did not expose the synthetic subscription as an independent credential",
  );
  const command = (section, action = "set-disabled") => {
    const form = section.querySelector(`form:has(input[name="action"][value="${action}"])`);
    assert.ok(form, `Missing ${action} form`);
    return Object.fromEntries(
      [...form.querySelectorAll("input")].map(({ name, value }) => [name, value]),
    );
  };
  const active = await savedAccounts();
  assert.match(active.textContent, /Devin.*已启用/);
  const pause = command(active);
  assert.equal(pause.disabled, "true");
  assert.equal((await subscriptionForm(pause, cookie)).status, 403);
  assert.equal((await subscriptionForm(pause, adminCookie, "https://other.invalid")).status, 403);
  assert.equal((await subscriptionForm({ ...pause, account: "a".repeat(64) })).status, 409);
  assert.equal((await subscriptionForm(pause)).status, 303);
  assert.equal((await subscriptionForm(pause)).status, 409);
  assert.equal(JSON.parse(await readFile(file, "utf8")).disabled, true);
  assert.match((await savedAccounts()).textContent, /已停用/);

  await closeInitialCPA();
  await startCPA();
  const afterRestart = await savedAccounts();
  assert.match(afterRestart.textContent, /Devin.*已停用/);
  const resume = command(afterRestart);
  assert.equal(resume.disabled, "false");
  assert.equal((await subscriptionForm(resume)).status, 303);
  assert.equal(JSON.parse(await readFile(file, "utf8")).disabled, false);
  assert.match((await savedAccounts()).textContent, /Devin.*已启用/);

  await verifyAccountAuthorization({
    configDir,
    email,
    codexFileName,
    codexAccessToken,
    codexRefreshToken,
    savedAccounts,
    command,
    waitFor,
    subscriptionForm,
    subscriptionPage,
    cookie,
    adminCookie,
    gateway,
  });
}
