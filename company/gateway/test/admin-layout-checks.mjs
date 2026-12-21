import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkNarrowCharts } from "./usage-chart-browser-checks.mjs";

const artifacts = fileURLToPath(
  new URL("../../../packages/desktop/.e2e-artifacts/admin-layout/", import.meta.url),
);

export async function checkEmployeePortal(page, screen) {
  const { width } = page.viewportSize();
  const narrow = width === 390;
  await page.emulateMedia({ colorScheme: narrow ? "dark" : "light" });
  await mkdir(artifacts, { recursive: true });
  await page.screenshot({ path: join(artifacts, `employee-${screen}-${width}.png`) });
  if (screen === "login") {
    const account = page.getByLabel("员工账号");
    if (narrow) {
      assert.ok(
        await account.evaluate((field) => parseFloat(getComputedStyle(field).fontSize) >= 16),
      );
    }
    return;
  }
  const services = page.getByRole("navigation", { name: "公司盘服务" });
  assert.deepEqual(await services.getByRole("link").allTextContents(), ["我的任务", "模型目录"]);
  const scopes = page.getByRole("navigation", { name: "记忆范围" });
  assert.equal(await scopes.locator("[aria-current]").textContent(), "个人记忆");
  const search = await page.getByRole("searchbox").boundingBox();
  const find = await page.getByRole("button", { name: "查找" }).boundingBox();
  assert.ok(Math.abs(search.y - find.y) < 1 && search.x + search.width <= find.x);
  assert.ok(await page.locator('form[action="/desk/note"]').count());
  // 用可重复的长文字压测排版，不更改员工目录数据。下一次范围导航重新读取原有资料。
  await page.locator(".row p").evaluate((node) => {
    node.textContent = "员工".repeat(50) + " · " + "staff".repeat(20);
  });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const logout = page.getByRole("button", { name: "退出登录" });
  assert.ok(
    await logout.evaluate(
      (button) => button.offsetHeight < parseFloat(getComputedStyle(button).lineHeight) * 3,
    ),
  );
  await scopes.getByRole("link", { name: "岗位记忆" }).click();
  await page.getByText("此记忆范围为只读。", { exact: true }).waitFor();
  assert.equal(await page.locator('form[action="/desk/note"]').count(), 0);
  await scopes.getByRole("link", { name: "个人记忆" }).click();
  await page.getByRole("searchbox", { name: /个人记忆/ }).waitFor();
}

export async function checkAdminLogin(page, tabToNext) {
  await mkdir(artifacts, { recursive: true });
  const account = page.getByLabel("管理员账号");
  const password = page.getByLabel("密码", { exact: true });
  const submit = page.getByRole("button", { name: "登录管理台" });
  for (const [width, colorScheme] of [
    [320, "dark"],
    [1280, "light"],
  ]) {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme });
    const field = await account.boundingBox();
    const button = await submit.boundingBox();
    assert.ok(Math.abs(2 * field.x + field.width - width) < 2);
    assert.equal(field.width, button.width);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: join(artifacts, `login-${width}-${colorScheme}.png`) });
  }
  await account.focus();
  await tabToNext(page, password);
  await tabToNext(page, submit);
}

export async function checkAdminLayouts(page, origin, { view, employeeRow }) {
  await mkdir(artifacts, { recursive: true });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme });
      const capture = (name) =>
        page.screenshot({ path: join(artifacts, `${name}-${width}-${colorScheme}.png`) });
      await page.goto(origin + "/admin/usage");
      await view(page, "/admin/usage", "使用量统计");
      if (width === 390 && colorScheme === "dark") {
        await checkNarrowCharts(page);
        // 图表验收会切换到浅色，复核该布局后恢复原主题，避免后续截图与文件名不符。
        await view(page, "/admin/usage", "使用量统计");
        await page.emulateMedia({ colorScheme });
      }
      await page.locator(".usage-charts").scrollIntoViewIfNeeded();
      await capture("usage-charts");
      assert.equal(await page.locator("th.usage-outcome").first().isHidden(), width < 704);
      const protocols = page.locator(".usage-table .state");
      assert.ok((await protocols.count()) > 0);
      assert.ok(
        await protocols.evaluateAll((badges) =>
          badges.every((badge) => {
            const cell = badge.closest("td").getBoundingClientRect();
            const label = badge.getBoundingClientRect();
            return (
              label.left >= cell.left &&
              label.right <= cell.right &&
              badge.scrollWidth <= badge.clientWidth
            );
          }),
        ),
        `Protocol names must stay in the model column at ${width}px`,
      );
      await page.locator("#usage-by-model").scrollIntoViewIfNeeded();
      await capture("usage");

      await page.goto(origin + "/admin/employees");
      await view(page, "/admin/employees", "员工管理");
      const staff = await employeeRow(page);
      assert.equal(await staff.getByRole("cell").count(), 5);
      if (width === 390) {
        const [id, role] = await Promise.all([
          staff.locator("td").first().boundingBox(),
          staff.locator("td").nth(2).boundingBox(),
        ]);
        assert.ok(role.y >= id.y + id.height, "Role and usage get their own row on phones");
      }
      await capture("employees");

      await page.getByRole("link", { name: "概览", exact: true }).click();
      await view(page, "/admin/", "网关概览");
      const nav = page.getByRole("navigation", { name: "管理导航" });
      assert.equal(await nav.locator('[aria-current="page"]').getAttribute("href"), "/admin/");
      const main = page.getByRole("main");
      for (const [name, slug] of [
        [/模型端点/, "endpoints"],
        [/工作记忆/, "memory"],
        [/任务渠道/, "tasks"],
      ]) {
        const entry = main.getByRole("link", { name });
        assert.equal(await entry.getAttribute("href"), `/admin/settings/${slug}`);
        assert.ok((await entry.boundingBox()).height >= 44);
      }
      await capture("overview");
      await main.getByRole("link", { name: /模型端点/ }).focus();
      await page.keyboard.press("Enter");
      await view(page, "/admin/settings/endpoints", "模型服务");
      assert.equal(
        await nav.locator('[aria-current="page"]').getAttribute("href"),
        "/admin/settings/endpoints",
      );
    }
  }
}
