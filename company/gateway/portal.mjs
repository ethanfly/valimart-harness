import { MODEL_PROTOCOLS } from "./models.mjs";

export const title = "Valimart Harness";
export const scopes = Object.freeze({
  personal: "个人记忆",
  role: "岗位记忆",
  company: "公司记忆",
});
export const e = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
export const body = (content, pageTitle = "", { login = false } = {}) =>
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${pageTitle ? `${e(pageTitle)} · ` : ""}${title}</title><link rel="icon" href="/desk/valimart-petal.png"><link rel="stylesheet" href="/desk/style.css"></head><body${login ? ' class="login-page"' : ""}><header class="gateway-chrome"><span class="gateway-brand"><img src="/desk/valimart-petal.png" width="24" height="24" alt=""><span>${title}</span></span></header><main${login ? ' class="login-layout"' : ""}>${content}</main></body></html>`;

const adminLink = (label) =>
  `<a href="/admin/" target="_blank" rel="noopener noreferrer">${label}</a>`;

export function loginPage(message = "", { localSetup = false } = {}) {
  return body(
    `<div class="login-shell">
      <img class="login-mark" src="/desk/valimart-petal.png" width="40" height="40" alt="">
      <div class="login-form">
        <h1>员工登录</h1>
        <p class="login-hint">使用公司分配的账号登录。</p>
        ${message ? `<p id="login-error" role="alert">${e(message)}</p>` : ""}
        <form method="post" action="/desk/login"${message ? ' aria-describedby="login-error"' : ""}>
          <label>员工账号<input required autocomplete="username" name="account" maxlength="100" autofocus></label>
          <label>密码<input required type="password" autocomplete="current-password" name="password" maxlength="512"></label>
          <button type="submit">登录</button>
        </form>
        ${localSetup ? `<p class="setup-link">${adminLink("配置本机网关")}</p>` : ""}
      </div>
    </div>`,
    "员工登录",
    { login: true },
  );
}
export function memoryPage(
  staff,
  scope,
  { lookup, flash, canManageTasks, memoryEnabled = true } = {},
) {
  const adminLinks = canManageTasks === true ? adminLink("管理台") : "";
  const home = `<div class="row employee-heading">
    <div><h1>${memoryEnabled ? "工作记忆" : "公司盘"}</h1><p>${e(staff.displayName)} · ${e(staff.roleId)}</p></div>
    <form method="post" action="/desk/logout"><button class="quiet">退出登录</button></form>
    </div><nav class="employee-services" aria-label="公司盘服务"><a href="/desk/tasks">我的任务</a><a href="/desk/models">模型目录</a>${adminLinks}</nav>`;
  if (!memoryEnabled) return body(home);
  const tabs = Object.entries(scopes)
    .map(
      ([id, label]) =>
        `<a href="/desk/?scope=${id}"${id === scope ? ' aria-current="page"' : ""}>${label}</a>`,
    )
    .join("");
  const result = lookup
    ? `<section aria-label="查询结果"><h2>查询结果</h2>${lookup.refused ? "<p>这个记忆库没有找到答案。</p>" : `<p>${e(lookup.how)}</p><small>来源：${e(lookup.page)}</small>`}</section>`
    : "";
  const note = staff.writableScopes.includes(scope)
    ? `<details><summary>记下一条</summary><form method="post" action="/desk/note">
        <input type="hidden" name="scope" value="${scope}"><label>写入${scopes[scope]}<textarea name="text" required rows="3" maxlength="500"></textarea></label><button>保存</button>
      </form></details>`
    : '<p class="readonly-hint">此记忆范围为只读。</p>';
  return body(
    `${home}<div class="employee-memory">
      <nav aria-label="记忆范围">${tabs}</nav>
      ${flash ? `<p role="status">${e(flash)}</p>` : ""}
      <form class="memory-search" method="post" action="/desk/recall">
        <input type="hidden" name="scope" value="${scope}">
        <label>在${scopes[scope]}中查找<input name="text" type="search" required maxlength="2048"></label>
        <button>查找</button>
      </form>${result}${note}</div>`,
  );
}
export const stylesheet = `
:root {
  color-scheme: light dark;
  --ui-font-size: 14px;
  --text-ui-base: var(--ui-font-size);
  --text-ui-caption: calc(var(--ui-font-size) - 1px);
  --text-ui-xl: calc(var(--ui-font-size) + 4px);
  --text-mobile-input-safe: 16px;
  font: var(--text-ui-base)/1.55 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei UI",sans-serif;
  --ink: light-dark(#202520,#e8ece8);
  --line: light-dark(#dfe4df,#39413c);
  --muted: light-dark(#58645c,#a5afa6);
  --brand: light-dark(#3b6653,#b8d6c5);
  --button-ink: light-dark(#fff,#152019);
  --surface: light-dark(#fff,#222824);
  --canvas: light-dark(#f7f8f6,#191d1a);
  color: var(--ink);
  background: var(--canvas);
}
* {
  box-sizing: border-box;
}
body {
  margin: 0;
  min-height: 100dvh;
}
header {
  font-size: var(--text-ui-caption);
}
.gateway-chrome {
  position: sticky;
  top: 0;
  z-index: 5;
  display: flex;
  align-items: center;
  justify-content: center;
  height: 48px;
  padding: 0 12px;
  background: var(--canvas);
  color: var(--muted);
  user-select: none;
  -webkit-app-region: drag;
}
.gateway-brand {
  position: absolute;
  left: 18px;
  display: flex;
  align-items: center;
  gap: 9px;
  white-space: nowrap;
  font-weight: 600;
}
.gateway-brand img,
.login-mark {
  filter: brightness(0) saturate(100%) invert(32%) sepia(17%) saturate(746%) hue-rotate(95deg);
}
@media (prefers-color-scheme: dark) {
  .gateway-brand img,
  .login-mark {
    filter: none;
  }
}
.login-page main {
  margin: 0 auto;
}
.login-layout {
  display: grid;
  place-items: center;
  min-height: calc(100dvh - 48px);
  max-width: none;
  padding: 20px 18px 48px;
}
.login-shell {
  width: min(100%,390px);
  padding: clamp(24px,5vw,36px);
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
}
.login-mark {
  display: block;
  width: 40px;
  height: 40px;
  margin-bottom: 20px;
}
.login-hint {
  margin: 5px 0 24px;
  color: var(--muted);
  font-size: var(--text-ui-caption);
}
.login-form h1 {
  font-size: var(--text-ui-xl);
  letter-spacing: -.025em;
  margin: 0;
}
.login-form form {
  gap: 17px;
}
.login-form label {
  display: grid;
  gap: 7px;
  font-size: var(--text-ui-caption);
  font-weight: 600;
}
.login-form input {
  width: 100%;
  min-width: 0;
  min-height: 44px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 9px;
  background: var(--canvas);
  color: var(--ink);
  font: inherit;
  font-size: var(--text-ui-base);
  font-weight: 400;
}
.login-form input:focus {
  outline: 2px solid color-mix(in srgb,var(--brand) 46%,transparent);
  outline-offset: 1px;
  border-color: var(--brand);
}
.login-form button {
  width: 100%;
  min-height: 44px;
  margin-top: 3px;
  border: 0;
  border-radius: 9px;
  background: var(--brand);
  color: var(--button-ink);
  font: inherit;
  font-weight: 650;
  cursor: pointer;
  transition: filter .15s ease,transform .15s ease;
}
.login-form button:hover {
  filter: brightness(.96);
}
.login-form button:active {
  transform: translateY(1px);
}
.login-form [role="alert"] {
  margin: 0 0 16px;
  padding: 10px 12px;
  border: 1px solid light-dark(#f2d4ce,#59332e);
  border-radius: 9px;
  color: light-dark(#8d3028,#ffc1b9);
  background: light-dark(#fff6f4,#30211f);
}
.setup-link {
  margin: 1rem 0 0;
  text-align: center;
}
main {
  max-width: 48rem;
  margin: clamp(1.5rem,6vh,4rem) auto;
  padding: 0 22px;
}
h1 {
  font-size: 1.5rem;
  letter-spacing: -.02em;
  margin: 0;
}
h2 {
  font-size: 1.05rem;
}
p,small {
  overflow-wrap: anywhere;
}
.row,nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
}
.row p {
  margin: .35rem 0 0;
  color: var(--muted);
}
/* 长姓名和岗位会挤压退出按钮，允许身份列自身断行，操作保持完整。 */
.employee-heading > div, .memory-search label { min-width: 0; }
.employee-heading form { flex: none; }
.employee-heading button, .employee-memory button { white-space: nowrap; }
.employee-heading p, .readonly-hint { font-size: var(--text-ui-caption); color: var(--muted); }
.employee-services {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(0,1fr);
  gap: .65rem;
  border: 0;
  margin-block: 1.5rem 1rem;
}
.employee-services a {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 44px;
  padding-inline: 1rem;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: .65rem;
  color: var(--brand);
  font-weight: 550;
}
.employee-services a::after {
  content: "";
  width: .4rem;
  height: .4rem;
  border-block-start: 1.5px solid;
  border-inline-end: 1.5px solid;
  transform: rotate(45deg);
}
.employee-services a:is(:focus-visible, :hover) { border-color: var(--brand); }
.employee-memory {
  padding: 0 1.5rem 1.25rem;
  border: 1px solid var(--line);
  border-radius: .85rem;
  background: var(--surface);
}
.employee-memory nav { gap: 1.6rem; margin-top: 0; }
.employee-memory nav a { display: inline-flex; min-height: 44px; align-items: center; }
.employee-memory [aria-current] { color: var(--brand); }
.employee-memory :is(input,textarea) { background: var(--canvas); }
.memory-search { grid-template-columns: minmax(0, 1fr) auto; gap: .75rem; align-items: end; }
.memory-search input, .memory-search button { width: 100%; min-height: 44px; padding-block: .5rem; }
.employee-memory details { padding-top: .6rem; }
.employee-memory summary { padding-block: .5rem; color: var(--brand); font-weight: 550; }
.employee-memory [role="status"] { color: var(--brand); }
nav {
  justify-content: flex-start;
  flex-wrap: wrap;
  border-bottom: 1px solid var(--line);
  margin: 1.2rem 0 1.5rem;
}
nav a {
  padding: .55rem .1rem;
  text-decoration: none;
  color: var(--muted);
}
nav a:hover {
  color: var(--ink);
}
a[aria-current] {
  font-weight: 650;
  color: var(--ink);
  box-shadow: inset 0 -2px var(--brand);
}
form {
  display: grid;
  gap: 1rem;
}
label {
  display: grid;
  gap: .4rem;
}
input,select,textarea,button {
  font: inherit;
  color: inherit;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: .55rem;
  padding: .65rem .8rem;
}
button {
  color: var(--button-ink);
  background: var(--brand);
  border-color: transparent;
  width: fit-content;
  cursor: pointer;
}
.quiet {
  color: var(--ink);
  background: transparent;
  border-color: var(--line);
}
details,section {
  border-top: 1px solid var(--line);
  margin-top: 1.4rem;
  padding-top: 1rem;
}
summary {
  cursor: pointer;
}
details form {
  margin-top: 1rem;
}
small {
  display: block;
  color: var(--muted);
}
.task-list {
  padding: 0;
  list-style: none;
}
.task-list li+li {
  margin-top: 1rem;
}
.task-facts {
  display: grid;
  grid-template-columns: auto minmax(0,1fr);
  gap: .35rem 1rem;
}
.task-facts dd {
  margin: 0;
}
.task-text {
  white-space: pre-wrap;
}
.task-list,.task-facts dd,h1 {
  overflow-wrap: anywhere;
}
.tool-preview {
  display: block;
  max-width: 100%;
  height: auto;
}
:focus-visible {
  outline: 2px solid Highlight;
  outline-offset: 3px;
}
@media(max-width:600px) {
  .gateway-brand {
    left: 12px;
  }
  .login-layout {
    min-height: calc(100dvh - 48px);
    padding: 16px;
  }
  .login-shell {
    padding: 26px 22px;
  }
  .login-form input, .employee-memory :is(input,textarea) { font-size: var(--text-mobile-input-safe); }
  .employee-heading button, .employee-memory :is(button,summary) { min-height: 44px; }
  .employee-services { gap: .4rem; }
  .employee-services a { padding-inline: .55rem; font-size: var(--text-ui-caption); }
  .employee-memory { padding: 0 1rem .8rem; }
  .employee-memory nav { gap: .5rem; justify-content: space-between; }
}
@media(prefers-reduced-motion:reduce) {
  *,*::before,*::after {
    scroll-behavior: auto!important;
    transition: none!important;
  }
}
.protocols {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 18px;
  min-width: 0;
  border: 1px solid var(--line);
  border-radius: .55rem;
}
.protocols label {
  display: inline-flex;
  align-items: center;
}
.endpoint-actions {
  display: flex;
  flex-wrap: wrap;
  gap: .75rem;
}
a {
  color: var(--brand);
}
input,select,textarea {
  min-width: 0;
  max-width: 100%;
}
textarea {
  resize: vertical;
}
.task-list li {
  padding: 12px 0;
  border-bottom: 1px solid var(--line);
}
`;

export function modelsPage({ models, unavailable, default: current }) {
  return body(
    `<a href="/desk/">返回公司盘</a><h1>可用模型</h1><p>来自公司网关 · 共 ${models.length} 个</p>
    <a href="/desk/models">刷新目录</a>
    ${unavailable ? '<p role="status">部分模型服务暂不可用。</p>' : ""}
    ${current ? "" : "<p>当前没有可用的默认模型。</p>"}
    ${models.length ? `<ul>${models.map((m) => `<li>${e(m.name ?? m.id)} · ${m.protocols.map(e).join("、")}${m.id === current ? " · 默认" : ""}</li>`).join("")}</ul>` : "<p>当前没有可用模型。</p>"}`,
  );
}

const modelAction = (action) =>
  `<input type="hidden" name="mode" value="model"><input type="hidden" name="action" value="${action}">`;

export function modelSettings(endpoints, directory) {
  const editor = (entry) => `<form method="post" action="/desk/settings">
    ${modelAction("save-endpoint")}
    <label>端点根地址<input type="url" required name="endpoint" maxlength="512" placeholder="https://models.example.internal"${entry ? ` value="${e(entry.endpoint)}" readonly` : ""}></label>
    <fieldset class="protocols"><legend>兼容协议（至少一项）</legend>
      ${[...MODEL_PROTOCOLS].map((p) => `<label><input type="checkbox" name="protocol-${p}"${entry?.protocols.includes(p) ? " checked" : ""}>${p}</label>`).join("")}
      <label><input type="checkbox" name="supportsWebSocket"${entry?.supportsWebSocket ? " checked" : ""}>支持 WebSocket（需勾选 Responses，沿用端点地址）</label>
    </fieldset>
    <button>${entry ? "保存兼容协议" : "添加端点"}</button>
  </form>`;
  const rows = endpoints
    .map(
      (entry) => `<li><details>
    <summary>${e(entry.endpoint)}${entry.enabled ? "" : " · 已停用"}</summary>
    ${editor(entry)}
    <form class="endpoint-actions" method="post" action="/desk/settings">
      <input type="hidden" name="mode" value="model">
      <input type="hidden" name="endpoint" value="${e(entry.endpoint)}">
      <input type="hidden" name="enabled" value="${entry.enabled ? "0" : "1"}">
      <button class="quiet" name="action" value="toggle-endpoint">${entry.enabled ? "停用" : "启用"}</button>
      <button class="quiet" name="action" value="delete-endpoint">删除</button>
    </form>
  </details></li>`,
    )
    .join("");
  const options = directory.models
    .filter((m) => m.protocol !== "images")
    .map(
      (m) =>
        `<option value="${e(m.id)}"${m.id === directory.default ? " selected" : ""}>${e(m.name ?? m.id)} · ${e(m.protocol)}${m.name && m.name !== m.id ? ` · ${e(m.id)}` : ""}</option>`,
    )
    .join("");
  return `<section aria-labelledby="model-endpoints"><h2 id="model-endpoints">模型端点</h2>
    ${rows ? `<ul class="task-list">${rows}</ul>` : "<p>尚未配置端点。</p>"}
    ${editor()}
  </section>
  <section aria-labelledby="default-model"><h2 id="default-model">默认模型</h2>
    ${directory.unavailable ? '<p role="status">部分模型服务暂不可用。</p>' : ""}
    <form method="post" action="/desk/settings">${modelAction("set-default")}
      <label>默认对话模型<select name="model"><option value="">不设置</option>${options}</select></label>
      <button>保存默认模型</button>
    </form>
  </section>`;
}
