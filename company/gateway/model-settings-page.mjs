import { endpointFamilies, ModelManagementFault } from "../models/management.mjs";
import { body, e } from "./portal.mjs";
import { renderAdminModelPage } from "./admin-pages.mjs";

const fields = {
  add: ["etag", "family", "name", "baseURL", "models", "key"],
  edit: ["etag", "family", "index", "baseURL", "models", "key"],
  remove: ["etag", "family", "index"],
};

export function parseModelSettings(form) {
  const action = form.get("action");
  const allowed = Object.hasOwn(fields, action) ? ["action", ...fields[action]] : [];
  if (
    !allowed.length ||
    [...form.keys()].some((name) => !allowed.includes(name) || form.getAll(name).length !== 1)
  )
    throw new ModelManagementFault(400, "无效的模型管理请求。");
  const text = (name) => (form.get(name) ?? "").trim();
  const command = {
    action,
    etag: text("etag"),
    index: text("index"),
    family: text("family"),
    name: text("name"),
    baseURL: text("baseURL"),
    models: text("models"),
    key: text("key"),
  };
  if (command.baseURL.length > 2048 || command.key.length > 2048 || /\p{Cc}/u.test(command.key))
    throw new ModelManagementFault(400, "端点地址或 API Key 格式不正确。");
  return command;
}

function actionFields(etag, action, item) {
  return `<input type="hidden" name="etag" value="${e(etag)}"><input type="hidden" name="action" value="${action}">${item ? `<input type="hidden" name="family" value="${e(item.family)}"><input type="hidden" name="index" value="${item.index}">` : ""}`;
}
const familyOptions = Object.entries(endpointFamilies)
  .map(([family, label]) => `<option value="${e(family)}">${e(label)}</option>`)
  .join("");
const addressField = (noteId) =>
  `<label>API 地址${noteId ? "（留空保留现有地址）" : ""}<input name="baseURL" type="url" ${noteId ? `aria-describedby="${noteId}" ` : "required "}maxlength="2048" placeholder="https://api.example.com"></label>`;
const modelField = (models = "", allowImage = true) =>
  `<label>模型映射<textarea name="models" rows="3" required placeholder="上游模型 | 员工别名">${e(models)}</textarea></label><small>每行一个模型。可省略别名。${allowImage ? "OpenAI 兼容生图模型填写 <code>上游模型 | 员工别名 | image</code>。无别名时填写 <code>上游模型 | | image</code>。" : ""}</small>`;
const keyField = (label) =>
  `<label>${label}<input name="key" type="password" autocomplete="new-password" maxlength="2048"></label>`;

export function modelSettingsPage({ etag, providers }, saved, base = "/desk") {
  const route = `${base}/settings/models`;
  const entries = providers
    .map((item) => {
      const noteId = `address-note-${item.family}-${item.index}`;
      const keyLabel = item.keyEditable
        ? "API Key（地址不变时留空保留现有密钥）"
        : "新 API Key（仅更换地址时填写）";
      return `<details><summary>${e(item.name)}${item.disabled ? "（已停用）" : ""}</summary><p>${e(endpointFamilies[item.family])} · ${item.origin ? e(item.origin) : "端点地址未显示"} · ${item.keyCount ? `已配置 ${item.keyCount} 个密钥` : "未配置密钥"}</p><form method="post" action="${route}">${actionFields(etag, "edit", item)}${addressField(noteId)}<small id="${noteId}">更换地址会清除原有密钥、自定义请求头和代理设置。${item.family === "openai-compatibility" ? "" : "请输入新端点的 API Key。"}</small>${modelField(item.models, item.family === "openai-compatibility")}${keyField(keyLabel)}<button>保存端点</button></form><details><summary>移除端点</summary><form method="post" action="${route}">${actionFields(etag, "remove", item)}<button class="quiet">确认移除端点</button></form></details></details>`;
    })
    .join("");
  const title = "模型管理";
  const back = `<a href="${base}/settings">返回网关设置</a>`;
  const content = `<nav aria-label="模型管理"><a href="${route}" aria-current="page">自定义端点</a><a href="${route}/subscriptions">订阅授权</a></nav><p>自定义端点同步至公司模型目录。</p>${saved ? '<p role="status">已保存，员工目录将在下次刷新时更新。</p>' : ""}<section><h2>自定义端点</h2>${entries || "<p>尚未配置自定义端点。</p>"}<details><summary>添加端点</summary><form method="post" action="${route}">${actionFields(etag, "add")}<label>API 协议<select name="family">${familyOptions}</select></label><label>供应商名称<input name="name" required maxlength="80"></label>${addressField()}${modelField()}${keyField("API Key（OpenAI 兼容端点可留空）")}<button>添加端点</button></form></details></section>`;
  return base === "/admin"
    ? renderAdminModelPage(title, back + content)
    : body(`${back}<h1>${title}</h1>${content}`, title);
}
