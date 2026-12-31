import { e } from "../portal.mjs";
const LABELS = {
  recall: ["自动召回", "每次发消息前查询个人、岗位和公司记忆。"],
  record: ["自动记录", "记录可见对话并脱敏，原始摘录进入个人记忆。"],
  distill: ["自动提炼", "用已配置的公司模型提炼决定、偏好、纠正和经验。"],
  maintain: ["定时整理", "更新索引和主题，整理候选记忆。"],
};
const ERRORS = {
  "model-unavailable": "等待配置可用的聊天模型",
  "record-failed": "记录未完成，将自动重试",
  "distill-failed": "提炼未完成，将自动重试",
  "maintenance-failed": "整理未完成，将自动重试",
  "maintenance-model-required": "整理等待可用的聊天模型",
  "maintenance-not-configured": "整理等待完成配置",
  "maintenance-retryable": "整理未完成，将自动重试",
  "maintenance-pending": "正在分批整理，稍后自动继续",
  "distill-skipped": "部分历史块提炼失败，已跳过",
};
const time = (value) =>
  value ? new Date(value).toLocaleString("zh-CN", { hour12: false }) : "尚未运行";
// 聊天模型：排除图片协议；目录缺失或不可用时不编造选项。
const chatModels = (catalog) =>
  (catalog?.models ?? []).filter((model) => model?.protocol !== "images" && model?.id);
const modelLabel = (model) => model.name || model.displayName || model.id;
export function renderAutomaticMemory(status, extras, catalog) {
  if (!status)
    return '<section><h2>自动记忆</h2><p class="hint">自动记忆服务暂不可用。</p></section>';
  const { settings, capabilities } = status;
  const flags = Object.entries(LABELS)
    .map(
      ([key, [title, hint]]) =>
        `<label class="memory-toggle"><input type="checkbox" name="${key}" aria-label="${title}"${settings[key] ? " checked" : ""}${capabilities[key] ? "" : " disabled"}><span><strong>${title}</strong><small>${hint}</small></span></label>`,
    )
    .join("");

  const extraSection = extras ? renderMemoryExtras(extras) : "";
  // 外部 KRouter 没有网关管理的整理模型，不渲染选择器。
  const models = capabilities.record ? chatModels(catalog) : [];
  const modelOptions = (saved, fallbackLabel) =>
    capabilities.record
      ? [
          `<option value=""${!saved ? " selected" : ""}>${e(fallbackLabel)}</option>`,
          ...(saved && !models.some((model) => model.id === saved)
            ? [`<option value="${e(saved)}" selected>${e(saved)}（当前不可用）</option>`]
            : []),
          ...models.map(
            (model) =>
              `<option value="${e(model.id)}"${model.id === saved ? " selected" : ""}>${e(modelLabel(model))}</option>`,
          ),
        ]
      : [];
  const maintenanceOptions = modelOptions(settings.maintenanceModelId ?? "", "跟随默认聊天模型");
  const decisionOptions = modelOptions(settings.decisionModelId ?? "", "跟随记忆提炼与整理模型");
  const picker = maintenanceOptions.length
    ? `<input type="hidden" name="decisionControl" value="1">
      <input type="hidden" name="thinkingControl" value="1">
      <label class="field">记忆提炼与整理模型<select name="maintenanceModel" aria-label="记忆提炼与整理模型">${maintenanceOptions.join("")}</select><small>用于会话提炼与定时整理，建议选择强模型。未选择时跟随默认聊天模型。模型不可用时保留已保存的选择。</small></label>
      <label class="memory-toggle"><input type="checkbox" name="maintenanceDisableThinking" aria-label="提炼与整理关闭思考"${settings.maintenanceDisableThinking ? " checked" : ""}><span><strong>提炼与整理关闭思考</strong><small>开启后向提炼与整理模型发送关闭思考参数；使用强推理模型时通常保持关闭。</small></span></label>
      <label class="memory-toggle"><input type="checkbox" name="decision" aria-label="网关判定"${settings.decision ? " checked" : ""}><span><strong>网关判定</strong><small>将问题和最多 5 段脱敏候选交给下方判定模型筛选。模型超时或不可用时保留本地检索结果。</small></span></label>
      <label class="field">检索判定模型<select name="decisionModel" aria-label="检索判定模型">${decisionOptions.join("")}</select><small>用于自动召回与主动检索的候选筛选，建议选择低延迟快模型。未选择时跟随记忆提炼与整理模型。模型不可用时保留已保存的选择。</small></label>
      <label class="memory-toggle"><input type="checkbox" name="decisionDisableThinking" aria-label="检索判定关闭思考"${settings.decisionDisableThinking ? " checked" : ""}><span><strong>检索判定关闭思考</strong><small>默认开启。按协议发送关闭思考参数，缩短判定耗时并避免输出预算被思考耗尽。</small></span></label>`
    : "";
  return `${extraSection}<section class="memory-automation" data-automatic-memory><h2>自动记忆</h2><p class="hint">自动写入仅限个人记忆。模型提炼内容保留来源并标为候选，岗位与公司记忆继续只读。</p>${!capabilities.record ? '<p class="hint">当前连接外部 KRouter，可自动召回。完整记录、提炼与整理需要网关内嵌模式，以便安全管理个人记忆库。</p>' : ""}<form class="fields" method="post" action="/admin/settings/memory"><input type="hidden" name="mode" value="automatic-memory">${flags}${picker}<label class="field">整理间隔（小时）<input type="number" name="intervalHours" value="${e(settings.intervalHours)}" min="1" max="168" required><small>1 至 168 小时。会话空闲 30 秒后可提炼，无需等到定时整理。</small></label><div class="form-actions"><button type="submit" name="action" value="save">保存自动记忆设置</button><button class="secondary" type="submit" name="action" value="run-now"${capabilities.maintain ? "" : " disabled"}>立即提炼与整理</button></div></form><dl class="facts"><div><dt>当前状态</dt><dd>${status.running ? e({ record: "记录中", distill: "提炼中", maintain: "整理中" }[status.running] ?? "处理中") : e(ERRORS[status.error] ?? "已就绪")}</dd></div><div><dt>待记录 / 待提炼</dt><dd>${status.pendingRecord} / ${status.pendingDistill}</dd></div>${status.skipped ? `<div><dt>已跳过</dt><dd>${status.skipped}</dd></div>` : ""}<div><dt>最近记录</dt><dd>${e(time(status.lastRecord))}</dd></div><div><dt>最近提炼</dt><dd>${e(time(status.lastDistill))}</dd></div><div><dt>最近整理</dt><dd>${e(time(status.lastMaintenance))}</dd></div></dl><p class="hint">提炼与整理使用上方选择的强模型（未选时跟随默认聊天模型）；检索判定可单独配置低延迟快模型（未选时跟随提炼与整理模型）。没有模型或服务暂不可用时保留待办并重试；刷新本页查看进度。输入 #不记 可停止该会话后续的自动记录。</p></section>`;
}
const EXTRA_ERRORS = {
  cancelled: "任务已取消。",
  timeout: "任务超时，请检查网络后重试。",
  busy: "已有检索增强任务正在运行，请等待完成或取消任务。",
  "runtime-unavailable": "Python 运行环境不可用，请检查网关安装。",
  "dependency-install-failed": "依赖安装失败，请检查网络和磁盘空间后重试。",
  "model-download-failed": "模型下载失败，请检查网络和磁盘空间后重试。",
  "index-build-failed": "索引重建失败，请重试。",
  "settings-unavailable": "检索设置暂不可用，请检查网关目录权限。",
  "extras-not-ready": "检索增强尚未就绪，请先安装对应依赖和模型。",
  "operation-failed": "检索增强任务失败，请查看状态后重试。",
};
const EXTRA_STAGES = {
  install: "准备安装",
  rebuild: "准备重建索引",
  dependency: "安装 Python 依赖",
  "semantic-model": "下载语义召回模型",
  "rerank-model": "下载段落重排模型",
  index: "更新记忆索引",
};
function renderMemoryExtras(extras) {
  const running = Boolean(extras.running);
  const ready = (key) => extras[key]?.ready === true;
  const enabled = (key) => ready(key) && extras[key]?.enabled === true;
  const progress =
    typeof extras.running?.progress === "number" && Number.isFinite(extras.running.progress)
      ? Math.max(0, Math.min(100, Math.round(extras.running.progress)))
      : null;
  const task = running
    ? `${extras.running.operation === "rebuild" ? "重建索引中" : "安装检索增强中"} · ${EXTRA_STAGES[extras.running.stage] ?? "处理中"}`
    : "空闲";
  const toggles = [
    ["semantic", "语义召回", "将向量检索与 BM25 结果融合。"],
    ["rerank", "段落重排", "用多语种段落模型重排候选记忆。"],
  ]
    .map(
      ([key, title, hint]) =>
        `<label class="memory-toggle"><input type="checkbox" name="${key}" aria-label="${title}"${enabled(key) ? " checked" : ""}${ready(key) && !running ? "" : " disabled"}><span><strong>${title}</strong><small>${hint}</small></span></label>`,
    )
    .join("");
  return `<section class="memory-extras" data-memory-extras><h2>KRouter${extras.version ? " " + e(extras.version) : ""} 检索增强</h2>
    <dl class="facts"><div><dt>版本</dt><dd>${e(extras.version ?? "未知")}</dd></div>
    <div><dt>语义召回模型</dt><dd>${ready("semantic") ? "已安装" : "未安装"} · ${enabled("semantic") ? "已启用" : "已关闭"}</dd></div>
    <div><dt>段落重排模型</dt><dd>${ready("rerank") ? "已安装" : "未安装"} · ${enabled("rerank") ? "已启用" : "已关闭"}</dd></div>
    <div><dt>任务</dt><dd>${e(task)}</dd></div></dl>
    ${running ? `<div class="memory-task-progress"><span>${e(EXTRA_STAGES[extras.running.stage] ?? "处理中")}</span><progress aria-label="检索增强任务进度" max="100"${progress === null ? "" : ` value="${progress}"`}></progress><span>${progress === null ? "准备中" : `${progress}%`}</span></div>` : ""}
    ${extras.error ? `<p class="hint" role="status">${e(EXTRA_ERRORS[extras.error] ?? EXTRA_ERRORS["operation-failed"])}</p>` : ""}
    <p class="hint">语义召回可查找不同措辞下的相关记忆；段落重排优化候选顺序。CPU 本地运行，首次安装需要下载约 600 MB 模型和 Python 依赖，并占用本机磁盘与内存。未安装时关键词召回照常工作。<a href="/admin/settings/memory">刷新状态</a></p>
    <form class="fields" method="post" action="/admin/settings/memory"><input type="hidden" name="mode" value="krouter-extras">${toggles}
    <div class="form-actions"><button name="action" value="settings"${!running && (ready("semantic") || ready("rerank")) ? "" : " disabled"}>保存检索设置</button>
    <button class="secondary" name="action" value="install"${running ? " disabled" : ""}>安装 / 更新模型</button>
    <button class="secondary" name="action" value="rebuild"${ready("semantic") && !running ? "" : " disabled"}>重建索引</button>
    ${running ? '<button class="secondary" name="action" value="cancel">取消任务</button>' : ""}</div></form></section>`;
}
export const automaticMemoryStyles = `.memory-toggle{display:flex;align-items:flex-start;gap:12px;padding:12px 0;border-bottom:1px solid var(--line)}.memory-toggle input{margin:4px 0;width:16px;height:16px;accent-color:var(--brand);flex:0 0 auto}.memory-toggle span{display:grid;gap:4px}.memory-toggle strong{font-weight:500}.memory-toggle small{color:var(--muted);line-height:1.5}.memory-automation .facts{margin-top:24px}.memory-task-progress{display:flex;align-items:center;flex-wrap:wrap;gap:12px;color:var(--muted)}.memory-task-progress progress{flex:1 1 100px;min-width:0;max-width:100%;accent-color:var(--brand)}.memory-extras .form-actions{flex-wrap:wrap}`;
