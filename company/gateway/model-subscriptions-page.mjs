import { body, e } from "./portal.mjs";
import { renderAdminModelPage } from "./admin-pages.mjs";

const labels = {
  wait: "等待授权。完成后回到此页查询状态。",
  ok: "CPA 已确认授权完成。员工模型将在下次刷新时同步。",
  error: "授权未成功或已过期，请重新发起。",
  cancelled: "已取消授权。",
};
const fields = (id, action) =>
  `<input type="hidden" name="id" value="${e(id)}"><input type="hidden" name="action" value="${action}">`;

function currentSection(flow, route) {
  if (!flow) return "";
  const code = flow.code ? `<p>设备码：<code>${e(flow.code)}</code></p>` : "";
  const open = flow.canOpen
    ? `<p><a href="${route}/open?flow=${e(flow.id)}" target="_blank" rel="noopener noreferrer">在浏览器授权</a></p>`
    : "";
  const callback = flow.canPaste
    ? `<details><summary>提交浏览器回调</summary><p>若浏览器跳转到本地地址后无法打开页面，请复制地址栏的完整地址，粘贴到这里。</p><form method="post" action="${route}" autocomplete="off">${fields(flow.id, "callback")}<label>回调地址<input type="url" name="callback" maxlength="8192" required></label><button>提交回调</button></form></details>`
    : "";
  return `<section><h2>${e(flow.label)}</h2><p role="status">${labels[flow.phase]}</p>${code}${open}${callback}${flow.phase === "wait" ? `<section><form method="post" action="${route}">${fields(flow.id, "status")}<button>查询授权状态</button></form><form method="post" action="${route}">${fields(flow.id, "cancel")}<button class="quiet">取消授权</button></form></section>` : ""}</section>`;
}

function accountForm(route, ref, action, label, extra = "") {
  return `<form method="post" action="${route}"><input type="hidden" name="action" value="${action}"><input type="hidden" name="account" value="${e(ref)}">${extra}<button class="quiet">${label}</button></form>`;
}

function accountList(accounts, busy, route) {
  const rows = accounts?.map(({ label, fingerprint, disabled, ref, canBindSiwc }) => {
    const authorization =
      ref && !busy
        ? `<details><summary>授权管理</summary>${accountForm(route, ref, "recover", "重新授权")}${canBindSiwc ? accountForm(route, ref, "bind-siwc", "绑定 Sign in with ChatGPT") : ""}</details>`
        : "";
    const button = ref
      ? accountForm(
          route,
          ref,
          "set-disabled",
          disabled ? "恢复" : "暂停",
          `<input type="hidden" name="disabled" value="${!disabled}">`,
        )
      : "<small>请在 CPA 原生管理中维护</small>";
    return `<li class="row"><div><strong>${e(label)}</strong><small>${e(fingerprint)} · ${disabled ? "已停用" : "已启用"}</small>${authorization}</div>${button}</li>`;
  });
  return `<section aria-label="已保存的订阅账号"><h2>已保存的订阅账号</h2>${
    !rows
      ? "<p>暂时无法读取完整的账号列表，请刷新或使用 CPA 原生管理。</p>"
      : rows.length
        ? `<p>启用状态不代表授权仍有效或还有额度。</p><ul class="task-list">${rows.join("")}</ul>`
        : "<p>暂无已保存的订阅账号。</p>"
  }</section>`;
}

function vertexImportForm(route, error) {
  return `<section><details${error ? " open" : ""}><summary>导入 Vertex 服务账号</summary>
    ${error ? `<p class="message error" role="alert">${e(error)}</p>` : ""}
    <form class="fields" method="post" action="${route}" enctype="multipart/form-data" autocomplete="off">
      <label>Google Cloud 服务账号 JSON 文件<input type="file" name="file" accept=".json,application/json" aria-describedby="vertex-file-help" required></label>
      <small id="vertex-file-help">文件上限 16 KiB。同一项目再次导入会替换已保存的凭据。</small>
      <label>地区（可选，默认 us-central1）<input name="location" maxlength="32" placeholder="us-central1"></label>
      <button type="submit">导入服务账号</button>
    </form></details></section>`;
}

export function vertexImportErrorPage(route, message) {
  return renderAdminModelPage(
    "订阅授权",
    `<a href="${route}">返回订阅授权页</a>${vertexImportForm(route, message)}`,
  );
}

export function subscriptionsPage({ current, providers, accounts, imported }, base = "/desk") {
  const models = `${base}/settings/models`;
  const route = `${models}/subscriptions`;
  const options = providers
    .map(([id, label]) => `<option value="${e(id)}">${e(label)}</option>`)
    .join("");
  const title = "订阅授权";
  const back = `<a href="${models}">返回模型管理</a>`;
  const content = `<p>使用获授权的供应商账号登录。订阅凭据由 CPA 保存。</p>${currentSection(current, route)}${options ? `<section><form method="post" action="${route}"><input type="hidden" name="action" value="start"><label>订阅供应商<select name="provider" required>${options}</select></label><button>开始授权</button></form></section>` : ""}${accountList(accounts, current?.phase === "wait", route)}`;
  return base === "/admin"
    ? renderAdminModelPage(
        title,
        back +
          (imported ? '<p class="message" role="status">Vertex 服务账号已导入 CPA。</p>' : "") +
          content +
          vertexImportForm(route),
      )
    : body(`${back}<h1>${title}</h1>${content}`, title);
}
