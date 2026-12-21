import { e } from "./portal.mjs";

// 网关员工使用量统计（specs/huilima/gateway-usage-statistics.md）的管理台只读投影。
// 账本未注入或读取失败时显示“暂不可用”，不得伪装为 0；没有 usage 回执的 token 同样显示未知。
// 计数名称与 company/gateway/model-usage.mjs 的聚合字段一一对应。
export const usageUnavailable = "使用量统计暂不可用，请稍后重试。";

const RANGE_LABELS = [
  ["7d", "7 天"],
  ["30d", "30 天"],
  ["all", "全部"],
];
const RANGE_TITLES = { "7d": "最近 7 天", "30d": "最近 30 天" };
const RANGE_DAYS = { "7d": 7, "30d": 30 };
const DAY_MS = 86400000;
const MAX_TREND_BARS = 30;
// 账本契约（specs/huilima/gateway-usage-statistics.md）：计数器普通值为 number，
// 超过 JS 安全整数的精确聚合为 BigInt。格式化不得经 Number() 中转以免丢精度；
// 混合类型的四则运算必须显式转换，否则抛 TypeError。
const fmt = (value) => (value ?? 0).toLocaleString("en-US");
const diffOf = (left, right) => {
  const a = left ?? 0;
  const b = right ?? 0;
  return typeof a === "bigint" || typeof b === "bigint" ? BigInt(a) - BigInt(b) : a - b;
};
const isZero = (value) => value === 0 || value === 0n;
const fmtDuration = (ms) => {
  if (ms < 1000) return `${fmt(ms)} 毫秒`;
  // BigInt 与 number 相除会抛错；展示精度仅一位小数，转 number 即可。
  const seconds = Number(ms) / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} 秒`;
  const minutes = seconds / 60;
  if (minutes < 60) return `${minutes.toFixed(1)} 分钟`;
  return `${(minutes / 60).toFixed(1)} 小时`;
};
// 两个各自安全的 number 相加也可能超过 MAX_SAFE_INTEGER，确认 token 合计统一按 BigInt 运算。
const confirmedTokens = (totals) =>
  BigInt(totals.inputTokens ?? 0) + BigInt(totals.outputTokens ?? 0);
// cache 字段是输入 breakdown，不重复相加；只有成功响应明确携带 usage 时才计入确认 token。
const tokensText = (totals) =>
  totals.usageRequestCount > 0
    ? `${fmt(confirmedTokens(totals))}（输入 ${fmt(totals.inputTokens)} · 输出 ${fmt(totals.outputTokens)}）`
    : "未知（没有 usage 回执）";
function tokenHighlight(totals) {
  if (!(totals.usageRequestCount > 0)) return e(tokensText(totals));
  return `<span>${fmt(confirmedTokens(totals))}</span>
    <span class="usage-token-detail"><span>输入 ${fmt(totals.inputTokens)}</span> <span>输出 ${fmt(totals.outputTokens)}</span></span>`;
}
// 从未观察到缓存字段（cacheUsageRequestCount 为 0）时显示未知；上报的 0 保留为 0。
const cacheText = (totals) =>
  totals.cacheUsageRequestCount > 0
    ? `${fmt(totals.cacheReadInputTokens)} / ${fmt(totals.cacheCreationInputTokens)}`
    : "未知";
const usageHref = (range, employee) => {
  const params = new URLSearchParams({ range });
  if (employee) params.set("employee", employee);
  return `/admin/usage?${params}`;
};
const factRow = (label, value) => `<div><dt>${e(label)}</dt><dd>${value}</dd></div>`;
const statusSection = (text) =>
  `<section><p class="message" role="status">${e(text)}</p></section>`;

const utcMidnight = (day) => Date.parse(`${day}T00:00:00Z`);
const isoDay = (time) => new Date(time).toISOString().slice(0, 10);
const axisCount = new Intl.NumberFormat("zh-CN", { notation: "compact", maximumFractionDigits: 1 });

function chartMeter(value, max, label, tone = "") {
  const description = e(`${label} · ${fmt(value)} 次请求`);
  return `<meter class="usage-meter${tone ? ` is-${tone}` : ""}" value="${value}" max="${max}" aria-label="${description}" title="${description}"></meter>`;
}

function chart(id, heading, caption, content) {
  return `<figure class="usage-chart" aria-labelledby="${id}">
    <figcaption><h2 id="${id}">${e(heading)}</h2><p class="hint">${e(caption)}</p></figcaption>
    ${content}
  </figure>`;
}

function requestTrend({ range, fromDay, byDay }) {
  // 查询按日倒序返回实际有记录的桶；图表按完整 UTC 日历向前展开。
  const entries = byDay.map(({ day, requestCount }) => [utcMidnight(day), BigInt(requestCount)]);
  const from = fromDay ? utcMidnight(fromDay) : entries.at(-1)?.[0];
  const length = RANGE_DAYS[range] ?? (entries[0]?.[0] - from) / DAY_MS + 1;
  if (
    !Number.isFinite(from) ||
    !Number.isFinite(length) ||
    length < 1 ||
    entries.some(([day]) => !Number.isFinite(day))
  )
    return "";

  const bucketDays = Math.ceil(length / MAX_TREND_BARS);
  const counts = Array.from({ length: Math.ceil(length / bucketDays) }, () => 0n);
  for (const [day, count] of entries)
    counts[Math.floor((day - from) / DAY_MS / bucketDays)] += count;
  const peak = counts.reduce((highest, count) => (count > highest ? count : highest), 1n);
  const bars = counts.map((count, index) => {
    const start = index * bucketDays;
    const end = Math.min(start + bucketDays, length) - 1;
    const first = isoDay(from + start * DAY_MS);
    const label = start === end ? first : `${first} 至 ${isoDay(from + end * DAY_MS)}`;
    return chartMeter(count, peak, label);
  });
  const firstDay = isoDay(from);
  const lastDay = isoDay(from + (length - 1) * DAY_MS);
  const dates = `<time datetime="${firstDay}">${firstDay}</time>${firstDay === lastDay ? "" : `<time datetime="${lastDay}">${lastDay}</time>`}`;
  return chart(
    "usage-request-trend",
    "请求趋势",
    bucketDays === 1 ? "按 UTC 日统计 · 单位：次" : `按 UTC 日期段统计 · 每柱最多 ${bucketDays} 天`,
    `<div class="usage-plot">
      <div class="usage-axis" aria-hidden="true"><span title="${fmt(peak)}">${axisCount.format(peak)}</span><span>0</span></div>
      <div class="usage-trend-bars">${bars.join("")}</div>
      <div class="usage-dates">${dates}</div>
    </div>`,
  );
}

function rankedBars(rows, max) {
  return `<ul class="usage-bars">${rows
    .map(
      ({ label, detail, value, tone }) => `
    <li><div class="usage-bar-caption"><span>${e(label)}${detail ? ` <small>${e(detail)}</small>` : ""}</span><strong>${fmt(value)}</strong></div>
    ${chartMeter(value, max, detail ? `${label} · ${detail}` : label, tone)}</li>`,
    )
    .join("")}</ul>`;
}

function usageCharts(report) {
  const { totals, byModel } = report;
  const outcomes = [
    { label: "成功", value: totals.successCount, tone: "success" },
    { label: "失败", value: totals.failureCount, tone: "failure" },
    { label: "取消", value: totals.cancelledCount, tone: "cancelled" },
  ];
  // 账本已经按请求量降序、模型和协议稳定排序。
  const models = byModel.slice(0, 5).map((row) => ({
    label: row.model || "未提供公开模型",
    detail: row.protocol,
    value: row.requestCount,
  }));
  return `<div class="usage-charts">
    ${requestTrend(report)}
    ${chart("usage-request-outcomes", "请求结果分布", "占所选范围内请求的比例", rankedBars(outcomes, totals.requestCount))}
    ${chart("usage-model-ranking", "模型请求排行", "前 5 名 · 按模型和协议统计", rankedBars(models, models[0]?.value ?? 1))}
  </div>`;
}

const METRIC_HEAD =
  '<th scope="col" class="num">请求</th>' +
  '<th scope="col" class="num usage-outcome">成功</th>' +
  '<th scope="col" class="num usage-outcome">失败</th>' +
  '<th scope="col" class="num usage-outcome">取消</th>' +
  '<th scope="col" class="num">输入 token</th>' +
  '<th scope="col" class="num">输出 token</th>' +
  '<th scope="col" class="num">无 usage 回执</th>';
// 没有 usage 回执的行：token 状态未知，不得显示为 0；有回执的行保留上报值（含 0）。
const tokenCell = (totals, value) =>
  `<td class="num">${totals.usageRequestCount > 0 ? fmt(value) : e("未知")}</td>`;
const metricCells = (totals) =>
  `<td class="num">${fmt(totals.requestCount)}</td>` +
  `<td class="num usage-outcome">${fmt(totals.successCount)}</td>` +
  `<td class="num usage-outcome">${fmt(totals.failureCount)}</td>` +
  `<td class="num usage-outcome">${fmt(totals.cancelledCount)}</td>` +
  tokenCell(totals, totals.inputTokens) +
  tokenCell(totals, totals.outputTokens) +
  `<td class="num">${fmt(diffOf(totals.requestCount, totals.usageRequestCount))}</td>`;

function usageTable(id, heading, labelHeader, rows) {
  return `<section><h2 id="${e(id)}">${e(heading)}</h2>
    <table class="usage-table"><thead><tr><th scope="col">${e(labelHeader)}</th>${METRIC_HEAD}</tr></thead>
    <tbody>${rows.join("")}</tbody></table></section>`;
}

const dayRows = (rows) =>
  rows.map((row) => `<tr><td><code>${e(row.day)}</code></td>${metricCells(row)}</tr>`);
// 原生推理缺少经目录验证的公开模型 ID 时账本 model 为空字符串，页面给出确定说明。
const modelRows = (rows) =>
  rows.map(
    (row) =>
      `<tr><td>${
        row.model ? `<code>${e(row.model)}</code>` : e("未提供公开模型")
      } <span class="state">${e(row.protocol ?? "")}</span></td>${metricCells(row)}</tr>`,
  );
// 展示姓名仅在管理员查询时关联当前目录；找不到账号时使用其 ID。
const employeeRows = (rows, range, names) =>
  rows.map((row) => {
    const name = names.get(row.employee);
    const href = e(usageHref(range, row.employee));
    return `<tr><td><a href="${href}">${e(name ?? row.employee)}</a>${
      name ? ` <small>${e(row.employee)}</small>` : ""
    }</td>${metricCells(row)}</tr>`;
  });

export function renderUsagePage({
  range,
  employee,
  employeeName,
  employeeNames = new Map(),
  filterInvalid,
  report,
  allTime,
  employeeChoices = [],
}) {
  const scope = employee
    ? ` · 员工 ${employeeName ? `${employeeName}（${employee}）` : employee}`
    : "";
  const tabs = RANGE_LABELS.map(
    ([value, label]) =>
      `<a href="${e(usageHref(value, employee))}"${value === range ? ' aria-current="page"' : ""}>${e(label)}</a>`,
  ).join("");
  const choices = new Set(employeeChoices.map((person) => person.employeeId));
  const options = [
    `<option value=""${employee ? "" : " selected"}>全部员工</option>`,
    ...employeeChoices.map(
      (person) =>
        `<option value="${e(person.employeeId)}"${
          person.employeeId === employee ? " selected" : ""
        }>${e(person.displayName)}（${e(person.employeeId)}）</option>`,
    ),
  ];
  // 筛选值不在当前目录（例如已删除账号的历史）时仍保留其 ID，不泄露目录以外信息。
  if (employee && !choices.has(employee))
    options.push(`<option value="${e(employee)}" selected>${e(employee)}</option>`);
  const controls = `<section class="service-card usage-controls">
    <nav aria-label="统计范围">${tabs}</nav>
    <form class="usage-filter" method="get" action="/admin/usage">
      <input type="hidden" name="range" value="${e(range)}">
      <label>员工筛选<select name="employee">${options.join("")}</select></label>
      <button type="submit">筛选</button>
    </form>
  </section>`;
  const allTimeSection = allTime
    ? `<section><h2>全历史摘要</h2><p class="hint">不受统计范围影响${
        employee ? " · 仅当前员工" : ""
      }。</p><dl class="facts">${
        factRow("累计请求", `${fmt(allTime.requestCount)} 次`) +
        factRow("已知 token 回执", `${fmt(allTime.usageRequestCount)} 次`) +
        factRow("已上游确认的 token", e(tokensText(allTime))) +
        factRow(
          "没有 usage 回执的请求",
          `${fmt(diffOf(allTime.requestCount, allTime.usageRequestCount))} 次`,
        )
      }</dl></section>`
    : `<section><h2>全历史摘要</h2><p class="hint" role="status">${e(usageUnavailable)}</p></section>`;
  let content;
  if (filterInvalid) {
    content = statusSection("员工筛选无效，没有匹配的统计记录。");
  } else if (!report) {
    content = statusSection(usageUnavailable);
  } else {
    const empty = isZero(report.totals.requestCount);
    const windowNote =
      report.range === "all"
        ? `全部保留历史${scope}`
        : `${RANGE_TITLES[report.range]} · 自 ${report.fromDay}（UTC）${scope}`;
    content =
      (empty
        ? statusSection(
            employee ? "该员工在所选范围内没有推理请求记录。" : "所选范围内没有推理请求记录。",
          )
        : `<section><h2>范围汇总</h2><p class="hint">${e(windowNote)}</p><dl class="facts usage-summary usage-highlights">${
            factRow("请求", `${fmt(report.totals.requestCount)} 次`) +
            factRow("有 usage 回执", `${fmt(report.totals.usageRequestCount)} 次`) +
            factRow("已上游确认的 token", tokenHighlight(report.totals))
          }</dl>${usageCharts(report)}<dl class="facts usage-summary">${
            factRow("成功", fmt(report.totals.successCount)) +
            factRow("失败", fmt(report.totals.failureCount)) +
            factRow("取消", fmt(report.totals.cancelledCount)) +
            factRow("缓存读取 / 写入", e(cacheText(report.totals))) +
            factRow(
              "没有 usage 回执的请求",
              `${fmt(diffOf(report.totals.requestCount, report.totals.usageRequestCount))} 次`,
            ) +
            factRow("总耗时", e(fmtDuration(report.totals.durationMs)))
          }</dl></section>`) +
      allTimeSection +
      (empty
        ? ""
        : usageTable("usage-by-day", "按日", "日期", dayRows(report.byDay)) +
          usageTable("usage-by-model", "按模型", "模型", modelRows(report.byModel)) +
          usageTable(
            "usage-by-employee",
            "按员工",
            "员工",
            employeeRows(report.byEmployee, report.range, employeeNames),
          ));
  }
  return `<p class="page-description">仅统计经公司网关转发的模型推理请求；不读取客户端本地用量，不代表供应商账单、余额或配额。</p>${controls}${content}`;
}

// 概览只读取全历史汇总（summary），不展开按日/按模型/按员工分组。
export function renderUsageOverview(usage) {
  const heading =
    '<div class="section-header"><h2>模型使用量</h2><a href="/admin/usage">查看使用量统计</a></div>';
  if (!usage || usage.state !== "ready" || !usage.totals)
    return `<section>${heading}<p class="hint" role="status">${e(usageUnavailable)}</p></section>`;
  const totals = usage.totals;
  return `<section>${heading}<dl class="facts">${factRow(
    "累计请求",
    `${fmt(totals.requestCount)} 次`,
  )}${factRow("已知 token 回执", `${fmt(totals.usageRequestCount)} 次`)}</dl></section>`;
}

// 员工目录的批量摘要单元格：所选默认范围（30 天）的请求/token 概要与钻取链接。
export function usageDirectoryCell(usage, employeeId) {
  if (!usage || usage.state !== "ready" || !usage.byEmployee)
    return `<span class="hint">${e("暂不可用")}</span>`;
  const href = e(`/admin/usage?${new URLSearchParams({ employee: employeeId })}`);
  const totals = usage.byEmployee.get(employeeId);
  if (!totals) return `<a href="${href}">${e("暂无记录")}</a>`;
  const tokens =
    totals.usageRequestCount > 0 ? `已确认 ${fmt(confirmedTokens(totals))} tokens` : "token 未知";
  return `<a href="${href}">${fmt(totals.requestCount)} 次</a><small>${e(tokens)}</small>`;
}
