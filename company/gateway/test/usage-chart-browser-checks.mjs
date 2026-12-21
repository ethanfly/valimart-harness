import assert from "node:assert/strict";

const chart = (page, name) => page.getByRole("figure", { name, exact: true });

export async function checkTokenHighlight(page, amounts) {
  const card = page
    .locator(".usage-highlights dd")
    .filter({ has: page.locator(".usage-token-detail") });
  const detail = card.locator(".usage-token-detail");
  assert.equal((await card.locator(":scope > span").first().textContent()).trim(), amounts[0]);
  assert.deepEqual(await detail.locator(":scope > span").allTextContents(), amounts.slice(1));
  const [totalBox, detailBox] = await Promise.all([
    card.locator(":scope > span").first().boundingBox(),
    detail.boundingBox(),
  ]);
  assert.ok(detailBox.y >= totalBox.y + totalBox.height, "token breakdown sits below the total");
}

export async function chartValues(page, name) {
  return chart(page, name)
    .locator("meter")
    .evaluateAll((meters) => meters.map((meter) => BigInt(meter.getAttribute("value"))));
}

export async function checkDefaultCharts(page) {
  await checkTokenHighlight(page, ["1,550", "输入 1,100", "输出 450"]);
  const daily = await chartValues(page, "请求趋势");
  assert.equal(daily.length, 30);
  assert.deepEqual(
    daily.filter((value) => value > 0n),
    [1n, 1n, 7n],
  );
  const lastDay = chart(page, "请求趋势").locator("meter").last();
  assert.match(await lastDay.getAttribute("aria-label"), /^\d{4}-\d{2}-\d{2} · 7 次请求$/);
  assert.deepEqual(await chartValues(page, "请求结果分布"), [7n, 1n, 1n]);
  assert.deepEqual(await chartValues(page, "模型请求排行"), [6n, 1n, 1n, 1n]);
  const firstModel = chart(page, "模型请求排行").locator("meter").first();
  assert.match(
    await firstModel.getAttribute("aria-label"),
    /chat-alpha · chat-completions · 6 次请求/,
  );
}

export async function checkHistoryChart(page) {
  const history = await chartValues(page, "请求趋势");
  assert.equal(history.length, 23);
  assert.equal(
    history.reduce((total, value) => total + value, 0n),
    11n,
  );
  assert.match(await chart(page, "请求趋势").textContent(), /每柱最多 2 天/);
}

export async function checkNarrowCharts(page) {
  await checkTokenHighlight(page, ["1,550", "输入 1,100", "输出 450"]);
  const result = chart(page, "请求结果分布");
  const models = chart(page, "模型请求排行");
  const [resultBox, modelsBox] = await Promise.all([result.boundingBox(), models.boundingBox()]);
  assert.ok(modelsBox.y >= resultBox.y + resultBox.height, "charts stack on a narrow screen");
  const outcomeColor = () =>
    result
      .locator("meter")
      .first()
      .evaluate((meter) => getComputedStyle(meter).getPropertyValue("--usage-success"));
  const darkColor = await outcomeColor();
  await page.emulateMedia({ colorScheme: "light" });
  assert.notEqual(await outcomeColor(), darkColor, "chart palette adapts to light and dark");
}
