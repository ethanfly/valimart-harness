import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { employeeDirectory } from "../employees.mjs";
import { modelRegistry } from "../models.mjs";
import { startGateway } from "../server.mjs";

export async function smoke() {
  const require = createRequire(new URL("../../../packages/desktop/package.json", import.meta.url));
  const { chromium } = require("playwright-core");
  const home = await mkdtemp(join(tmpdir(), "valimart-admin-services-"));
  const artifacts = fileURLToPath(
    new URL("../../../packages/desktop/.e2e-artifacts/admin-services/", import.meta.url),
  );
  await mkdir(artifacts, { recursive: true });
  const account = "operator",
    password = randomBytes(22).toString("hex");
  const key = randomBytes(24).toString("hex");
  const directory = employeeDirectory(join(home, "employees.sqlite"), "browser-tests");
  let browser, gateway;
  const upstream = createServer((req, res) => {
    if (req.url === "/v1/models") {
      res.setHeader("content-type", "application/json");
      return res.end(
        JSON.stringify({
          data: ["demo-reasoner", "candidate-alpha", "candidate-beta"].map((id) => ({
            id,
            context_window: 131072,
            max_output_tokens: 16384,
          })),
        }),
      );
    }
    res.writeHead(404).end();
  });
  try {
    await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const endpoint = `http://127.0.0.1:${upstream.address().port}`;
    await directory.provision({
      employeeId: account,
      roleId: "ops",
      displayName: "测试管理员",
      password,
    });
    directory.setSetupStep("complete");
    const registry = modelRegistry(directory.db, "browser-tests");
    registry.putEndpoint({
      endpoint,
      protocols: ["responses"],
      apiKey: key,
      headers: { "X-API-Key": key + "-header" },
      models: ["demo-reasoner"],
    });
    gateway = await startGateway({
      home,
      tenantId: "browser-tests",
      settingsAdmin: account,
      port: 0,
    });
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.HUILIMA_CHROMIUM_BINARY,
    });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      colorScheme: "dark",
      locale: "zh-CN",
    });
    const errors = [];
    context.on("weberror", (error) => errors.push(error.error().message));
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(gateway.origin + "/admin/login");
    await page.getByLabel("管理员账号").fill(account);
    await page.getByLabel("密码", { exact: true }).fill(password);
    await page.getByRole("button", { name: "登录管理台", exact: true }).click();
    await page.getByRole("link", { name: "模型服务", exact: true }).click();
    assert.ok(!(await page.content()).includes(key));
    assert.ok(!(await page.content()).includes(key + "-header"));
    assert.equal(await page.locator('textarea[name="headers"]').first().inputValue(), "");
    const connection = page.locator(".endpoint-card .connection-settings");
    const websocket = connection.getByRole("checkbox", { name: "支持 WebSocket", exact: true });
    await connection.locator("summary").click();
    assert.equal(await websocket.isChecked(), false);
    await websocket.click();
    await page.keyboard.press("Tab");
    assert.equal(await connection.locator('textarea[name="headers"]').evaluate((node) => node === document.activeElement), true);
    await page.keyboard.press("Shift+Tab");
    assert.equal(await websocket.evaluate((node) => node.matches(":focus-visible")), true);
    await connection.getByRole("button", { name: "保存端点" }).click();
    await page.getByText("设置已保存。", { exact: true }).waitFor();
    await page.reload();
    await connection.locator("summary").click();
    assert.equal(await websocket.isChecked(), true);
    assert.equal(registry.getEndpoint(endpoint).supportsWebSocket, true);
    assert.equal(registry.getEndpoint(endpoint).apiKey, key);
    await websocket.uncheck();
    await connection.getByRole("button", { name: "保存端点" }).click();
    await page.getByText("设置已保存。", { exact: true }).waitFor();
    assert.ok(!registry.getEndpoint(endpoint).supportsWebSocket);
    const original = registry.getEndpointSnapshot(endpoint);
    assert.equal(await page.locator('.endpoint-card textarea[name="models"]').count(), 0);
    assert.equal(await page.locator('.add-resource textarea[name="models"]').count(), 1);
    await page.getByRole("button", { name: "拉取模型", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "选择要加入的模型" });
    await dialog.getByLabel("candidate-alpha", { exact: true }).waitFor();
    assert.equal(await dialog.getByLabel("candidate-alpha", { exact: true }).isChecked(), false);
    assert.equal(
      await dialog.locator('input[name="selectedModel"][value="demo-reasoner"]').isDisabled(),
      true,
    );
    await page.screenshot({ path: join(artifacts, "model-picker-dark.png"), fullPage: true });
    await page.keyboard.press("Escape");
    assert.deepEqual(registry.getEndpointSnapshot(endpoint), original);
    await page.getByRole("button", { name: "拉取模型", exact: true }).click();
    await dialog.getByLabel("candidate-alpha", { exact: true }).waitFor();
    await dialog.getByLabel("搜索模型", { exact: true }).fill("alpha");
    await dialog.getByRole("button", { name: "选择当前可见候选", exact: true }).click();
    await dialog.getByRole("button", { name: "加入已选模型（1）", exact: true }).click();
    await page.getByText("设置已保存。", { exact: true }).waitFor();
    assert.deepEqual(registry.getEndpoint(endpoint).models, ["demo-reasoner", "candidate-alpha"]);
    assert.equal(await page.locator('[data-model-row][data-model-id="candidate-beta"]').count(), 0);
    const defaults = page.locator(".model-capacity-defaults");
    await defaults.locator('input[name="contextWindow"]').fill("65536");
    await defaults.locator('input[name="maxOutputTokens"]').fill("8192");
    await defaults.getByRole("button", { name: "保存统一默认", exact: true }).click();
    await page.getByText("设置已保存。", { exact: true }).waitFor();
    const modelDetails = page.locator('[data-model-row][data-model-id="demo-reasoner"]');
    await modelDetails.locator('input[name="contextWindow"]').fill("262144");
    await modelDetails.locator('input[name="maxOutputTokens"]').fill("32768");
    await modelDetails.locator("[data-model-reasoning] > summary").click();
    await modelDetails.getByLabel("低 · low", { exact: true }).check();
    await modelDetails.getByLabel("高 · high", { exact: true }).check();
    await modelDetails.locator('select[name="defaultReasoningLevel"]').selectOption("high");
    await modelDetails.getByRole("combobox", { name: /图片输入（识图）/ }).selectOption("true");
    await modelDetails.getByRole("button", { name: "保存", exact: true }).click();
    await page.getByText("设置已保存。", { exact: true }).waitFor();
    assert.equal(
      registry.getEndpoint(endpoint).modelOptions["demo-reasoner"].contextWindow,
      262144,
    );
    assert.equal(registry.getEndpoint(endpoint).modelOptions["demo-reasoner"].supportsImage, true);
    assert.match(await modelDetails.locator("[data-model-reasoning] > summary").textContent(), /支持识图/);
    await page.screenshot({ path: join(artifacts, "models-dark.png"), fullPage: true });
    await page
      .locator('[data-model-row][data-model-id="candidate-alpha"]')
      .getByRole("button", { name: "移除 candidate-alpha", exact: true })
      .click();
    await page.getByText("设置已保存。", { exact: true }).waitFor();
    assert.deepEqual(registry.getEndpoint(endpoint).models, ["demo-reasoner"]);

    await page.getByRole("link", { name: "共享技能", exact: true }).click();
    const addSkill = page.locator("form[data-skill-editor]").last();
    await addSkill.locator('input[name="name"]').fill("review-skill");
    await addSkill.locator('input[type="file"]').setInputFiles({
      name: "review-skill.md",
      mimeType: "text/markdown",
      buffer: Buffer.from("# Review\n请检查代码边界与回归。"),
    });
    await addSkill
      .locator("[data-file-status]")
      .getByText(/已读取/)
      .waitFor();
    await addSkill.getByRole("button", { name: "添加技能", exact: true }).click();
    await page.getByRole("heading", { name: "review-skill", exact: true }).waitFor();
    const skillRow = page
      .locator("article.resource-row")
      .filter({ has: page.getByRole("heading", { name: "review-skill", exact: true }) });
    await skillRow.getByText("编辑内容", { exact: true }).click();
    await skillRow.locator('textarea[name="content"]').fill("# Review\nUpdated checklist");
    await skillRow.getByRole("button", { name: "保存修改", exact: true }).click();
    assert.equal(
      directory.shareConfig().skills[0].content.replace(/\r\n/g, "\n"),
      "# Review\nUpdated checklist",
    );
    await page.screenshot({ path: join(artifacts, "skills-dark.png"), fullPage: true });

    await page.getByRole("link", { name: "MCP 服务器", exact: true }).click();
    const addMcp = page
      .locator("form")
      .filter({ has: page.getByRole("button", { name: "添加服务器", exact: true }) });
    await addMcp.locator('input[name="name"]').fill("company-docs");
    await addMcp.locator('input[name="url"]').fill("https://docs.example.invalid/mcp");
    await addMcp.getByRole("button", { name: "添加服务器", exact: true }).click();
    await page.getByRole("heading", { name: "company-docs", exact: true }).waitFor();
    await page.getByText("Raw JSON · 导入或直接编辑", { exact: true }).click();
    await page.locator('textarea[name="payload"]').fill(
      JSON.stringify(
        {
          mcpServers: {
            "company-search": { type: "sse", url: "https://search.example.invalid/events" },
          },
        },
        null,
        2,
      ),
    );
    await page.getByRole("button", { name: "保存 MCP JSON", exact: true }).click();
    await page.getByRole("heading", { name: "company-search", exact: true }).waitFor();
    assert.equal(directory.shareConfig().skills[0].name, "review-skill");
    assert.equal(directory.shareConfig().mcpServers[0].type, "sse");
    await page.screenshot({ path: join(artifacts, "mcp-dark.png"), fullPage: true });
    await page.getByRole("button", { name: "删除 company-search", exact: true }).click();
    assert.equal(directory.shareConfig().mcpServers.length, 0);
    await page.getByRole("link", { name: "共享技能", exact: true }).click();
    await page.getByRole("button", { name: "删除 review-skill", exact: true }).click();
    assert.equal(directory.shareConfig().skills.length, 0);

    for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width: 390, height: 844 });
      for (const [slug, title] of [
        ["endpoints", "模型服务"],
        ["memory", "工作记忆"],
        ["tasks", "禅道任务"],
        ["skills", "共享技能"],
        ["mcp", "MCP 服务器"],
      ]) {
        await page.goto(`${gateway.origin}/admin/settings/${slug}`);
        await page.getByRole("heading", { level: 1, name: title, exact: true }).waitFor();
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          true,
          `${title} ${colorScheme} must fit narrow screen`,
        );
        assert.ok(!(await page.content()).includes(key));
        if (slug === "endpoints")
          await page.screenshot({
            path: join(artifacts, `models-${colorScheme}-narrow.png`),
            fullPage: true,
          });
      }
      await page.screenshot({
        path: join(artifacts, `mcp-${colorScheme}-narrow.png`),
        fullPage: true,
      });
    }
    assert.deepEqual(errors, []);
    console.log(
      "PASS real Chromium: readonly model picker/cancel/search/subset confirm, unified capacity defaults, combined model table/save/remove, masked secrets, skill/MCP editing, light/dark narrow layouts",
    );
  } finally {
    await browser?.close();
    await gateway?.close();
    directory.close();
    upstream.closeAllConnections();
    await new Promise((resolve) => upstream.close(resolve));
    await rm(home, { recursive: true, force: true, maxRetries: 3 });
  }
}
if (import.meta.main && !process.env.NODE_TEST_CONTEXT) await smoke();
