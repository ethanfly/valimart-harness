import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { localFilename, subscriptionsPath } from "../../gateway/test/vertex-import-fixture.mjs";

export async function verifyBrowserImport({ channel, root, gateway, account, privateMarkers }) {
  const requireDesktop = createRequire(
    new URL("../../../packages/desktop/package.json", import.meta.url),
  );
  const { chromium } = requireDesktop("playwright-core");
  const browser = await chromium.launch({ channel, headless: true });
  try {
    const context = await browser.newContext({
      javaScriptEnabled: false,
      locale: "zh-CN",
      serviceWorkers: "block",
    });
    const { origin } = gateway;
    await context.route("**/*", (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    );
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    await page.goto(origin + "/admin/");
    await page.getByLabel("管理员账号").fill(gateway.loginFields.account);
    await page.getByLabel("密码", { exact: true }).fill(gateway.loginFields.password);
    await page.getByRole("button", { name: "登录管理台" }).click();
    await page.getByRole("link", { name: "模型管理", exact: true }).click();
    await page.getByRole("link", { name: "订阅授权", exact: true }).click();
    await page.getByText("导入 Vertex 服务账号", { exact: true }).click();
    const picker = page.getByLabel("Google Cloud 服务账号 JSON 文件");
    const file = join(root, localFilename);
    let posts = 0;
    page.on("request", (req) => {
      if (req.method() === "POST" && req.url() === origin + subscriptionsPath) posts++;
    });
    const selectAndSubmit = async (data) => {
      await writeFile(file, JSON.stringify(data), { mode: 0o600 });
      const [chooser] = await Promise.all([page.waitForEvent("filechooser"), picker.click()]);
      await chooser.setFiles(file);
      await page.getByLabel("地区", { exact: false }).fill("global");
      const [response] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.request().isNavigationRequest() &&
            res.request().method() === "POST" &&
            res.url() === origin + subscriptionsPath,
        ),
        page.getByRole("button", { name: "导入服务账号", exact: true }).click(),
      ]);
      assert.equal((await response.request().allHeaders()).origin, origin);
      assert.match(
        response.request().headers()["content-type"],
        /^multipart\/form-data; boundary=/,
      );
      return response;
    };
    // 先让 CPA 拒绝合成的无效 RSA 密钥，再用原生文件选择器从错误页重新提交。
    const rejection = await selectAndSubmit({ ...account, private_key: "synthetic-invalid-pem" });
    assert.equal(rejection.status(), 422);
    const alert = page.getByRole("alert");
    await alert.waitFor();
    assert.equal(await alert.textContent(), "CPA 未接受此 Vertex 服务账号文件。");
    assert.ok(await picker.isVisible());
    assert.equal(await picker.inputValue(), "");
    assert.ok(await page.getByRole("link", { name: "返回订阅授权页" }).isVisible());
    const errorPage = await page.content();
    assert.ok(privateMarkers.every((value) => !errorPage.includes(value)));
    assert.equal(posts, 1);
    const success = await selectAndSubmit(account);
    assert.equal(success.status(), 303);
    await page.waitForURL(origin + subscriptionsPath + "?imported=1");
    assert.equal(await page.getByRole("status").textContent(), "Vertex 服务账号已导入 CPA。");
    const successPage = await page.content();
    assert.ok(privateMarkers.every((value) => !successPage.includes(value)));
    await page.reload();
    assert.equal(posts, 2);
    return browser.version();
  } finally {
    await browser.close();
  }
}
