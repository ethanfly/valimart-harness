import { createHash } from "node:crypto";
import { e } from "./portal.mjs";
import { MODEL_REASONING_LEVELS_BY_PROTOCOL } from "./model-options.mjs";

const route = "/admin/settings/endpoints";
const labels = {
  default: "跟随上游",
  none: "关闭 · none",
  minimal: "最少 · minimal",
  low: "低 · low",
  medium: "中 · medium",
  high: "高 · high",
  xhigh: "更高 · xhigh",
  max: "最高 · max",
};
const fields = (action, endpoint, revision) =>
  `<input type="hidden" name="mode" value="model"><input type="hidden" name="action" value="${e(action)}">${endpoint === undefined ? "" : `<input type="hidden" name="endpoint" value="${e(endpoint)}">`}${revision === undefined ? "" : `<input type="hidden" name="revision" value="${e(revision)}">`}`;
const limitValue = (value) => (Number.isSafeInteger(value) && value > 0 ? String(value) : "");
function allowedLevels(protocols = []) {
  const chat = protocols.filter((protocol) => protocol !== "images");
  if (!chat.length) return ["default"];
  return (MODEL_REASONING_LEVELS_BY_PROTOCOL[chat[0]] ?? ["default"]).filter((level) =>
    chat.every((protocol) => MODEL_REASONING_LEVELS_BY_PROTOCOL[protocol]?.includes(level)),
  );
}
function modelParameters(config, levels, form, { mixed, hasChat }) {
  const chosen = (config.reasoningLevels ?? []).filter((level) => levels.includes(level));
  const current = chosen.includes(config.defaultReasoningLevel)
    ? config.defaultReasoningLevel
    : "default";
  const imageOnly = config.imageOnly === true;
  const supportsImage = config.supportsImage === true;
  const gradeCount = chosen.filter((level) => level !== "default").length;
  const summary = imageOnly
    ? "仅生图"
    : `${e(labels[current] ?? labels.default)}${gradeCount ? ` <span class="hint">· ${gradeCount} 档</span>` : ""}${hasChat && supportsImage ? ' <span class="hint">· 支持识图</span>' : ""}`;
  return `<details class="model-reasoning" data-model-reasoning><summary>${summary}</summary>
    <fieldset><legend>模型支持的思考等级</legend><div class="model-reasoning-grades">${levels
      .filter((level) => level !== "default")
      .map(
        (level) =>
          `<label><input type="checkbox" name="reasoningLevel" value="${e(level)}" form="${form}"${chosen.includes(level) ? " checked" : ""}><span>${e(labels[level])}</span></label>`,
      )
      .join("")}</div></fieldset>
    <label>默认等级<select name="defaultReasoningLevel" form="${form}">${levels
      .map(
        (level) =>
          `<option value="${e(level)}"${current === level ? " selected" : ""}${level !== "default" && !chosen.includes(level) ? " disabled" : ""}>${e(labels[level])}</option>`,
      )
      .join(
        "",
      )}</select></label>
    ${mixed || imageOnly ? `<label>模型用途<select name="modelUse" form="${form}"><option value="inherit"${imageOnly ? "" : " selected"}>跟随端点</option><option value="image"${imageOnly ? " selected" : ""}>仅生图</option></select></label>` : ""}
    ${hasChat && !imageOnly ? `<label>图片输入（识图）<select name="supportsImage" form="${form}"><option value="false"${supportsImage ? "" : " selected"}>不支持</option><option value="true"${supportsImage ? " selected" : ""}>支持</option></select></label>` : ""}
    <small class="hint">仅声明模型实际支持的等级；跟随上游不发送思考参数。</small></details>`;
}
function modelRow(entry, rawId, model, index, prefix, levels, revision, useSettings) {
  const form = `${prefix}-save-${index}`;
  const remove = `${prefix}-remove-${index}`;
  const config = entry.modelOptions?.[rawId] ?? {};
  const rawField = `<input type="hidden" name="rawId" value="${e(rawId)}">`;
  return {
    forms: `<form class="model-row-form" hidden id="${form}" method="post" action="${route}">${fields("save-model-options", entry.endpoint, revision)}${rawField}</form><form class="model-row-form" hidden id="${remove}" method="post" action="${route}">${fields("remove-model", entry.endpoint, revision)}${rawField}</form>`,
    row: `<tr data-model-row data-model-id="${e(rawId)}"><td data-label="模型 ID"><code>${e(rawId)}</code></td>
      <td data-label="上下文"><input type="number" inputmode="numeric" min="0" step="1" name="contextWindow" value="${limitValue(config.contextWindow)}" placeholder="${limitValue(model?.contextWindow) || "继承"}" aria-label="${e(rawId)} 上下文" form="${form}"></td>
      <td data-label="最大输出"><input type="number" inputmode="numeric" min="0" step="1" name="maxOutputTokens" value="${limitValue(config.maxOutputTokens)}" placeholder="${limitValue(model?.maxOutputTokens) || "继承"}" aria-label="${e(rawId)} 最大输出" form="${form}"></td>
      <td data-label="${useSettings.column}">${modelParameters(config, levels, form, useSettings)}</td>
      <td data-label="操作"><div class="model-row-actions"><button type="submit" class="secondary" form="${form}">保存</button><button type="submit" class="danger" form="${remove}" aria-label="移除 ${e(rawId)}">移除</button></div></td></tr>`,
  };
}
function picker(entry, prefix, revision, automatic) {
  return `<dialog class="model-picker" id="${prefix}-picker" aria-labelledby="${prefix}-title" aria-describedby="${prefix}-description">
    <header class="model-picker-header"><h2 id="${prefix}-title">选择要加入的模型</h2><button type="button" class="quiet" data-model-close aria-label="关闭模型选择">关闭</button></header>
    <p class="hint" id="${prefix}-description">${automatic ? "当前为自动发现，确认选择后改为手动列表。" : "只加入本次勾选的模型，已有模型不受影响。"}取消或关闭不会修改配置。</p>
    <form method="post" action="${route}" data-model-picker-form>${fields("add-selected-models", entry.endpoint, revision)}
      <label class="model-picker-search">搜索模型<input type="search" data-model-search autocomplete="off" spellcheck="false" placeholder="按模型 ID 搜索"></label>
      <div class="model-picker-tools"><button type="button" class="quiet" data-model-select-visible disabled>选择当前可见候选</button><button type="button" class="text-button" data-model-clear disabled>清空选择</button><span class="hint" data-model-selection-count>已选 0 个</span></div>
      <p class="hint" role="status" aria-live="polite" data-model-discovery-status>准备拉取模型…</p>
      <div class="model-picker-list" data-model-candidates role="group" aria-label="上游模型"></div>
      <button type="button" class="secondary" data-model-retry hidden>重新拉取</button>
      <footer class="model-picker-footer"><button type="button" class="quiet" data-model-close>取消</button><button type="submit" data-model-confirm disabled>加入已选模型</button></footer>
    </form></dialog>`;
}

/** Endpoint fragment; mount outside its configuration form and load the external script once. */
export function renderEndpointModels(entry, catalog, revision) {
  const prefix = `endpoint-models-${createHash("sha256").update(entry.endpoint).digest("hex").slice(0, 20)}`;
  const available = (catalog?.models ?? []).filter((model) => model.endpoint === entry.endpoint);
  const explicit = Array.isArray(entry.models);
  // Images 关闭时，自动发现的目录会隐藏仅生图模型，保留管理行以便重新编辑用途。
  const managedImageIds = explicit ? [] : Object.entries(entry.modelOptions ?? {})
    .filter(([, options]) => options.imageOnly === true)
    .map(([rawId]) => rawId);
  const discovered = available.map((model) => model.rawId);
  const rawIds = [...new Set(explicit ? entry.models : [...discovered, ...managedImageIds])]
    .filter((id) => typeof id === "string" && id.length > 0);
  const byId = new Map(available.map((model) => [model.rawId, model]));
  const levels = allowedLevels(entry.protocols);
  const hasChat = entry.protocols?.some((protocol) => protocol !== "images") ?? false;
  const mixed = hasChat && entry.protocols.includes("images");
  const hasUseSettings = mixed || rawIds.some((rawId) => entry.modelOptions?.[rawId]?.imageOnly === true);
  const useSettings = { mixed, hasChat, column: hasChat || hasUseSettings ? "模型参数" : "思考" };
  const rows = rawIds.map((rawId, index) =>
    modelRow(entry, rawId, byId.get(rawId), index, prefix, levels, revision, useSettings),
  );
  return `<div class="endpoint-models" data-model-management data-endpoint="${e(entry.endpoint)}" data-model-selected="${e(JSON.stringify(explicit ? entry.models : []))}">
    <div class="model-toolbar"><h3>模型 <span class="hint">${rawIds.length} 个${explicit ? "" : " · 自动发现"}</span></h3><button type="button" class="secondary" data-model-discover aria-haspopup="dialog" aria-controls="${prefix}-picker">拉取模型</button></div>
    ${explicit ? "" : '<p class="hint model-auto-notice">当前为自动发现，确认选择后改为手动列表。</p>'}
    <p class="hint model-capacity-hint">容量单位 tokens；留空或填 0 继承统一默认或模型元数据。${hasChat ? "展开模型参数可设置识图和思考。" : hasUseSettings ? "展开可调整模型用途。" : ""}</p>
    ${rows.map((row) => row.forms).join("")}<div class="model-table-wrap"><table class="model-table"><caption class="model-sr-only">${e(entry.endpoint)} 的模型与参数</caption><colgroup><col class="model-id-col"><col class="model-capacity-col"><col class="model-capacity-col"><col class="model-reasoning-col"><col class="model-actions-col"></colgroup><thead><tr><th scope="col">模型 ID</th><th scope="col">上下文</th><th scope="col">最大输出</th><th scope="col">${useSettings.column}</th><th scope="col">操作</th></tr></thead><tbody>${rows.length ? rows.map((row) => row.row).join("") : '<tr><td colspan="5" class="hint model-empty">尚未添加模型。从上游选择或手动添加 ID。</td></tr>'}</tbody></table></div>
    <form class="model-manual" method="post" action="${route}" data-model-manual>${fields("add-selected-models", entry.endpoint, revision)}<label class="model-manual-id">手动添加模型 ID<input name="selectedModel" required maxlength="512" autocomplete="off" spellcheck="false" placeholder="输入一个模型 ID"></label><button type="submit" class="secondary">添加 ID</button></form>
    ${picker(entry, prefix, revision, !explicit)}</div>`;
}

/** Current enterprise-wide defaults; zero and missing values mean inheritance. */
export function renderModelCapacityDefaults(limits = {}) {
  return `<section class="service-card model-capacity-defaults"><div class="section-header"><h2>统一默认容量</h2><span class="hint">所有端点与模型共用</span></div>
    <form class="fields" method="post" action="${route}">${fields("save-model-defaults")}<div class="form-grid"><label class="field">上下文窗口<input type="number" name="contextWindow" min="0" step="1" inputmode="numeric" value="${limitValue(limits?.contextWindow)}" placeholder="使用模型元数据"></label><label class="field">最大输出长度<input type="number" name="maxOutputTokens" min="0" step="1" inputmode="numeric" value="${limitValue(limits?.maxOutputTokens)}" placeholder="使用模型元数据"></label></div>
    <p class="hint">留空或填 0 使用模型元数据；逐模型设置优先于统一默认。元数据缺失时，客户端仍以 32,768 / 4,096 tokens 作为后备值。</p><div class="form-actions"><button type="submit">保存统一默认</button></div></form></section>`;
}
