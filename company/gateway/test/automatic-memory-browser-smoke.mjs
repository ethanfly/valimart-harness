import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { employeeDirectory } from "../employees.mjs";
import { portalHandler } from "../handler.mjs";
import { createAutomaticMemory } from "../memory/automatic.mjs";
import { createKRouterExtras } from "../memory/krouter-extras.mjs";

// 仅替换会下载依赖、模型和执行推理的 Python 模块；HTTP、鉴权、设置与任务 owner 均用真实实现。
export async function createMemoryAdminFixture() {
  const home = await mkdtemp(join(tmpdir(), "valimart-memory-admin-"));
  const root = join(home, "memory", "extras");
  const site = join(root, "site-packages");
  for (const folder of ["fastembed/rerank", "numpy"])
    await mkdir(join(site, folder), { recursive: true });
  for (const file of [
    "fastembed/__init__.py",
    "fastembed/rerank/__init__.py",
    "fastembed/rerank/cross_encoder.py",
    "numpy/__init__.py",
  ])
    await writeFile(join(site, file), "# download fixture\n");
  await writeFile(
    join(root, "pip.pyz"),
    `import os,time\nfrom pathlib import Path\np=Path(os.environ['HUILIMA_KROUTER_EXTRAS_HOME'])\nfor _ in range(600):\n    if not (p/'download-blocked').exists(): break\n    time.sleep(0.05)\nif (p/'download-failed').exists(): raise RuntimeError('private-secret-upstream-path')\n` +
      "# fixture padding\n".repeat(7000),
  );
  for (const [name, variable] of [
    ["semantic", "KROUTER_SEMANTIC_MODEL"],
    ["rerank", "KROUTER_RERANK_MODEL"],
  ])
    await writeFile(
      join(site, `${name}.py`),
      `import os\nfrom pathlib import Path\ndef pick_source(): return 'fixture'\ndef fetch(source):\n    p=Path(os.environ['${variable}'])/'onnx'/'model.onnx'\n    p.parent.mkdir(parents=True,exist_ok=True)\n    p.write_text('download fixture')\n    return 0\ndef build(vault): return 0\n`,
    );
  const account = "operator",
    password = "memory-fixture-password-123";
  const directory = employeeDirectory(join(home, "employees.sqlite"), "memory-admin");
  await directory.provision({
    employeeId: account,
    displayName: "管理员",
    roleId: "ops",
    password,
  });
  await directory.provision({ employeeId: "peer", displayName: "员工", roleId: "ops", password });
  directory.setSetupStep("complete");
  let restarts = 0;
  const extras = createKRouterExtras({
    home,
    pythonBinary: process.env.KROUTER_PYTHON,
    onChanged: () => {
      restarts++;
    },
  });
  await extras.load();
  const automation = createAutomaticMemory({
    file: join(home, "automatic.sqlite"),
    tenantId: "memory-admin",
    memory: { recall: async () => ({ refused: true }) },
    worker: { record: async () => {}, distill: async () => {}, maintain: async () => {} },
    vaultFor: async () => home,
    principalFor: (id) => directory.employee(id),
    distill: async () => ({ decisions: [], preferences: [], corrections: [], lessons: [] }),
  });
  let handler;
  const server = createServer((req, res) => void handler(req, res));
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const models = [
    { id: "chat-default", name: "普通聊天", protocol: "chat-completions" },
    { id: "maintenance", name: "整理专用", protocol: "responses" },
  ];
  handler = portalHandler({
    origin,
    directory,
    catalog: { entries: async () => ({ models, default: "chat-default" }) },
    memory: {},
    automaticMemory: automation,
    memoryExtras: extras,
    settingsAdmin: account,
  });
  const adminToken = await directory.login(account, password, "admin");
  const staffToken = await directory.login(account, password);
  const peerToken = await directory.login("peer", password, "admin");
  const headers = { origin, cookie: `valimart_admin_local=${adminToken}` };
  const get = (overrides = {}) =>
    fetch(origin + "/admin/settings/memory", {
      headers: { ...headers, ...overrides },
      redirect: "manual",
    });
  const post = (action, data = {}, overrides = {}) =>
    fetch(origin + "/admin/settings/memory", {
      method: "POST",
      headers: { ...headers, ...overrides },
      body: new URLSearchParams({ mode: "krouter-extras", action, ...data }),
      redirect: "manual",
    });
  const ready = async (kind) => {
    const name =
      kind === "semantic"
        ? "jina-embeddings-v2-base-zh-fp16"
        : "jina-reranker-v2-base-multilingual-q";
    const folder = join(root, "cache", "krouter", "models", name, "onnx");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "model.onnx"), "fixture");
  };
  return {
    home,
    root,
    directory,
    automation,
    extras,
    models,
    origin,
    account,
    password,
    adminToken,
    staffToken,
    peerToken,
    get,
    post,
    ready,
    restarts: () => restarts,
    block: () => writeFile(join(root, "download-blocked"), "1"),
    fail: () => writeFile(join(root, "download-failed"), "1"),
    unblock: () => rm(join(root, "download-blocked"), { force: true }),
    async close() {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
      await extras.close();
      await automation.close();
      directory.close();
      await rm(home, { recursive: true, force: true });
    },
  };
}
export async function waitForMemoryState(extras, predicate) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const state = await extras.status();
    if (predicate(state)) return state;
    await new Promise((done) => setTimeout(done, 25));
  }
  throw new Error("memory state timeout");
}

export async function smoke() {
  const require = createRequire(new URL("../../../packages/desktop/package.json", import.meta.url));
  const { chromium } = require("playwright-core");
  const fixture = await createMemoryAdminFixture();
  const artifacts = fileURLToPath(
    new URL("../../../.omx/artifacts/automatic-memory-admin/", import.meta.url),
  );
  await mkdir(artifacts, { recursive: true });
  let browser;
  try {
    browser = await chromium.launch({
      channel: "chrome",
      headless: true,
      executablePath: process.env.HUILIMA_CHROMIUM_BINARY,
    });
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      colorScheme: "light",
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(fixture.origin + "/admin/login");
    await page.getByLabel("管理员账号").fill(fixture.account);
    await page.getByLabel("密码", { exact: true }).fill(fixture.password);
    await page.getByRole("button", { name: "登录管理台", exact: true }).click();
    await page.getByRole("link", { name: "工作记忆", exact: true }).click();
    const extras = page.locator("[data-memory-extras]");
    await extras.getByRole("heading", { name: "KRouter 4.0.0 检索增强" }).waitFor();
    assert.equal(await extras.getByLabel("语义召回", { exact: true }).isDisabled(), true);
    assert.equal(
      await extras.getByRole("button", { name: "保存检索设置", exact: true }).isDisabled(),
      true,
    );
    await page.screenshot({
      path: join(artifacts, "memory-uninstalled-light.png"),
      fullPage: true,
    });
    const automatic = page.locator("[data-automatic-memory]");
    const decision = automatic.getByLabel("网关判定", { exact: true });
    assert.equal(await decision.isChecked(), true);
    await decision.uncheck();
    const maintenanceModel = automatic.getByRole("combobox", {
      name: "记忆提炼与整理模型",
      exact: true,
    });
    assert.equal(await maintenanceModel.inputValue(), "");
    assert.deepEqual(await maintenanceModel.locator("option").allTextContents(), [
      "跟随默认聊天模型",
      "普通聊天",
      "整理专用",
    ]);
    const decisionModel = automatic.getByRole("combobox", {
      name: "检索判定模型",
      exact: true,
    });
    assert.equal(await decisionModel.inputValue(), "");
    assert.deepEqual(await decisionModel.locator("option").allTextContents(), [
      "跟随记忆提炼与整理模型",
      "普通聊天",
      "整理专用",
    ]);
    const decisionDisableThinking = automatic.getByLabel("检索判定关闭思考", { exact: true });
    const maintenanceDisableThinking = automatic.getByLabel("提炼与整理关闭思考", { exact: true });
    assert.equal(await decisionDisableThinking.isChecked(), true);
    assert.equal(await maintenanceDisableThinking.isChecked(), false);
    await maintenanceModel.selectOption("maintenance");
    await decisionModel.selectOption("chat");
    await maintenanceDisableThinking.check();
    await decisionDisableThinking.uncheck();
    await automatic.getByLabel("自动召回", { exact: true }).uncheck();
    await automatic.getByLabel("整理间隔（小时）").fill("6");
    await automatic.getByRole("button", { name: "保存自动记忆设置", exact: true }).click();
    await page.getByText("设置已保存。", { exact: true }).waitFor();
    assert.equal(fixture.automation.settings().recall, false);
    assert.equal(fixture.automation.settings().decision, false);
    assert.equal(fixture.automation.settings().intervalHours, 6);
    assert.equal(fixture.automation.settings().maintenanceModelId, "maintenance");
    assert.equal(fixture.automation.settings().decisionModelId, "chat");
    assert.equal(fixture.automation.settings().maintenanceDisableThinking, true);
    assert.equal(fixture.automation.settings().decisionDisableThinking, false);
    await page.reload();
    assert.equal(await decision.isChecked(), false);
    assert.equal(await decisionModel.inputValue(), "chat");
    assert.equal(await maintenanceDisableThinking.isChecked(), true);
    assert.equal(await decisionDisableThinking.isChecked(), false);
    await decision.check();
    await decisionDisableThinking.check();
    await maintenanceDisableThinking.uncheck();
    await automatic.getByRole("button", { name: "保存自动记忆设置", exact: true }).click();
    await page.getByText("设置已保存。", { exact: true }).waitFor();
    assert.equal(fixture.automation.settings().decision, true);
    assert.equal(fixture.automation.settings().decisionDisableThinking, true);
    assert.equal(fixture.automation.settings().maintenanceDisableThinking, false);
    assert.equal(await maintenanceModel.inputValue(), "maintenance");
    fixture.models.splice(1, 1);
    await page.reload();
    assert.equal(await maintenanceModel.inputValue(), "maintenance");
    assert.match(await maintenanceModel.locator("option:checked").textContent(), /当前不可用/);
    await automatic.getByRole("button", { name: "保存自动记忆设置", exact: true }).click();
    await page.getByText("设置已保存。", { exact: true }).waitFor();
    assert.equal(fixture.automation.settings().maintenanceModelId, "maintenance");
    await maintenanceModel.selectOption("");
    await automatic.getByRole("button", { name: "保存自动记忆设置", exact: true }).click();
    await page.getByText("设置已保存。", { exact: true }).waitFor();
    assert.equal(fixture.automation.settings().maintenanceModelId, null);
    assert.equal(await maintenanceModel.inputValue(), "");
    assert.equal(await automatic.getByLabel("自动召回", { exact: true }).isChecked(), false);
    await automatic.getByRole("button", { name: "立即提炼与整理", exact: true }).click();
    await page.getByText("整理任务已提交，可刷新查看进度。", { exact: true }).waitFor();
    await fixture.ready("semantic");
    await page.reload();
    assert.equal(
      await extras.getByRole("button", { name: "保存检索设置", exact: true }).isDisabled(),
      false,
    );
    assert.equal(await extras.getByLabel("段落重排", { exact: true }).isDisabled(), true);
    await extras.getByLabel("语义召回", { exact: true }).check();
    await extras.getByRole("button", { name: "保存检索设置", exact: true }).click();
    await page.getByText("设置已保存。", { exact: true }).waitFor();
    assert.equal((await fixture.extras.status()).semantic.enabled, true);
    assert.equal(fixture.restarts(), 1);
    await page.emulateMedia({ colorScheme: "dark" });
    await page.screenshot({ path: join(artifacts, "memory-ready-dark.png"), fullPage: true });
    await fixture.block();
    await extras.getByRole("button", { name: "安装 / 更新模型", exact: true }).click();
    await page.getByText("检索增强任务已启动，可刷新查看进度。", { exact: true }).waitFor();
    await waitForMemoryState(fixture.extras, (state) => state.running?.stage === "dependency");
    await page.reload();
    await extras.getByText("安装 Python 依赖", { exact: true }).waitFor();
    assert.equal(await extras.getByLabel("语义召回", { exact: true }).isDisabled(), true);
    assert.equal(
      await extras.getByRole("button", { name: "保存检索设置", exact: true }).isDisabled(),
      true,
    );
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    await page.screenshot({
      path: join(artifacts, "memory-running-narrow-dark.png"),
      fullPage: true,
    });
    await extras.getByRole("button", { name: "取消任务", exact: true }).click();
    await page.getByText("已请求取消检索增强任务，可刷新查看状态。", { exact: true }).waitFor();
    await waitForMemoryState(fixture.extras, (state) => !state.running);
    await page.reload();
    await extras.getByText("任务已取消。", { exact: true }).waitFor();
    await extras.getByLabel("语义召回", { exact: true }).focus();
    assert.equal(
      await extras
        .getByLabel("语义召回", { exact: true })
        .evaluate((element) => element === document.activeElement),
      true,
    );
    assert.deepEqual(errors, []);
    console.log("screenshots: " + artifacts);
    console.log(
      "automatic memory Chromium smoke: passed (real HTTP/owner/Python; download/inference fixtures)",
    );
  } finally {
    await browser?.close();
    await fixture.close();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  await smoke();
