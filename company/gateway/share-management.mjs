import { createHash } from "node:crypto";
import { normalizeShareConfig } from "./share-config-schema.mjs";
import { e } from "./portal.mjs";

export class Fault extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export { Fault as SharedManagementFault };

const emptyConfig = () => ({ skills: [], mcpServers: [] });
function checkedConfig(raw) {
  if (
    raw &&
    ((raw.skills !== undefined && !Array.isArray(raw.skills)) ||
      (raw.mcpServers !== undefined && !Array.isArray(raw.mcpServers)))
  )
    throw new Fault(503, "共享配置格式不正确，请先修复存储中的配置。");
  const config = normalizeShareConfig(raw ?? emptyConfig());
  if (!config) throw new Fault(503, "共享配置无法读取，请先修复存储中的配置。");
  return config;
}
function revision(config) {
  return createHash("sha256").update(JSON.stringify(config)).digest("hex");
}
function parseJson(text, label) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Fault(400, `${label}必须是有效的 JSON。`);
  }
}
function rawServers(text) {
  const parsed = parseJson(text, "MCP 配置");
  let servers = parsed;
  if (!Array.isArray(parsed)) {
    if (!parsed || typeof parsed !== "object" || !("mcpServers" in parsed))
      throw new Fault(400, "请提供服务器数组或包含 mcpServers 的 JSON 对象。");
    servers = parsed.mcpServers;
  }
  if (servers && typeof servers === "object" && !Array.isArray(servers)) {
    servers = Object.entries(servers).map(([name, server]) => {
      if (!server || typeof server !== "object" || Array.isArray(server))
        throw new Fault(400, "每个 MCP 服务器必须是对象。");
      if (server.name !== undefined && server.name !== name)
        throw new Fault(400, "MCP 对象键与服务器名称不一致。");
      return { ...server, name };
    });
  }
  if (!Array.isArray(servers)) throw new Fault(400, "mcpServers 必须是数组或名称映射对象。");
  return servers.map((server) =>
    server && typeof server === "object" && !Array.isArray(server)
      ? { ...server, type: server.type === undefined ? "http" : server.type }
      : server,
  );
}

/** Main owns HTTP admission; this function rechecks session and version inside the directory transaction. */
export function saveSharedManagement(data, { directory, admitted }, kind) {
  const checkSession = () => {
    if (!admitted()) throw new Fault(401, "请重新登录管理台。");
  };
  checkSession();
  if (!["skills", "mcp"].includes(kind)) throw new Fault(400, "未知的共享资源类型。");
  if (!directory?.shareConfig || !directory.saveShareConfig || !directory.writeTransaction)
    throw new Fault(503, "共享配置存储未启用。");
  return directory.writeTransaction(() => {
    checkSession();
    const current = checkedConfig(directory.shareConfig());
    if (data.get("revision") !== revision(current))
      throw new Fault(409, "共享配置已更新，请刷新页面后重新修改。");
    const key = kind === "skills" ? "skills" : "mcpServers";
    const rows = [...current[key]];
    const action = data.get("action");
    const original = data.get("originalName") ?? "";
    const index = rows.findIndex((row) => row.name === original);
    if (action === "import") {
      if (kind !== "mcp") throw new Fault(400, "技能请通过列表或 Markdown 文件编辑。");
      current[key] = rawServers(data.get("payload") ?? "");
    } else if (action === "delete") {
      if (index < 0) throw new Fault(409, "资源已不存在，请刷新页面。");
      rows.splice(index, 1);
      current[key] = rows;
    } else if (action === "upsert") {
      if (original && index < 0) throw new Fault(409, "资源已不存在，请刷新页面。");
      const name = (data.get("name") ?? "").trim();
      if (rows.some((row, i) => row.name === name && i !== index))
        throw new Fault(400, "名称已存在，请使用不同的名称。");
      const row =
        kind === "skills"
          ? { name, content: data.get("content") ?? "" }
          : {
              name,
              type: data.get("type"),
              url: (data.get("url") ?? "").trim(),
              headers: parseJson(data.get("headers")?.trim() || "{}", "请求头"),
            };
      if (index < 0) rows.push(row);
      else rows[index] = row;
      current[key] = rows;
    } else throw new Fault(400, "未知的资源操作。");
    const normalized = normalizeShareConfig(current);
    if (!normalized)
      throw new Fault(
        400,
        "配置无效：请检查名称、数量、内容长度、URL、传输类型和请求头。共享 MCP 仅支持 HTTP / SSE，stdio 请在客户端本地配置，不允许远程命令及凭据头。",
      );
    directory.saveShareConfig(normalized);
    return { revision: revision(normalized) };
  });
}

const nameField = (name = "") =>
  `<label class="field"><span class="field-label">名称</span><input name="name" value="${e(name)}" required maxlength="64" pattern="[a-zA-Z0-9][a-zA-Z0-9._\\-]{0,63}" placeholder="例如 company-guidelines"><span class="hint">字母或数字开头，支持英文、数字、点、下划线和短横线。</span></label>`;
const hidden = (config, action, original = "") =>
  `<input type="hidden" name="revision" value="${revision(config)}"><input type="hidden" name="action" value="${action}"><input type="hidden" name="originalName" value="${e(original)}">`;
const deleteForm = (config, kind, name) =>
  `<form method="post" action="/admin/settings/${kind}" class="form-actions">${hidden(config, "delete", name)}<button class="button danger" type="submit" aria-label="删除 ${e(name)}">删除</button></form>`;
function skillForm(config, skill) {
  return `<form class="fields" method="post" action="/admin/settings/skills" data-skill-editor>${hidden(config, "upsert", skill?.name)}
    <div class="form-grid">${nameField(skill?.name)}
    <label class="field"><span class="field-label">上传 Markdown</span><input type="file" accept=".md,text/markdown,text/plain" data-skill-file><span class="hint">选择 .md 文件填入下方内容，确认后保存。上限 128 KiB。</span></label></div>
    <label class="field"><span class="field-label">技能内容</span><textarea name="content" rows="12" required maxlength="32768" spellcheck="false" placeholder="# 技能说明">${e(skill?.content ?? "")}</textarea><span class="hint">最多 32,768 个字符。客户端 Agent 按员工权限接收共享技能。</span></label>
    <p class="hint" role="status" aria-live="polite" data-file-status></p>
    <div class="form-actions"><button class="button" type="submit">${skill ? "保存修改" : "添加技能"}</button></div>
  </form>`;
}
export function renderSkillManagement(data = {}) {
  const config = checkedConfig(data.shareConfig);
  const list = config.skills
    .map(
      (skill) =>
        `<article class="resource-row"><div class="resource-header"><div class="resource-label"><h3>${e(skill.name)}</h3><p class="hint">${skill.content.length.toLocaleString("zh-CN")} 字符</p></div><div class="actions"><span class="badge">共享 Skill</span>${deleteForm(config, "skills", skill.name)}</div></div><details><summary>编辑内容</summary>${skillForm(config, skill)}</details></article>`,
    )
    .join("");
  return `<section class="service-card"><div class="resource-header"><h2>共享技能</h2><span class="badge">${config.skills.length} / 64</span></div><p class="hint">统一维护公司共享技能，与员工本地技能并存。</p><div class="resource-list">${list || '<p class="hint">还没有共享技能。添加内容或上传 Markdown 文件开始使用。</p>'}</div></section><section class="service-card"><h2>添加技能</h2>${skillForm(config)}</section>`;
}
function mcpForm(config, server) {
  return `<form class="fields" method="post" action="/admin/settings/mcp">${hidden(config, "upsert", server?.name)}<div class="form-grid">${nameField(server?.name)}
    <label class="field"><span class="field-label">传输类型</span><select name="type"><option value="http"${server?.type !== "sse" ? " selected" : ""}>Streamable HTTP</option><option value="sse"${server?.type === "sse" ? " selected" : ""}>SSE</option></select></label></div>
    <label class="field"><span class="field-label">服务地址</span><input type="url" name="url" value="${e(server?.url ?? "")}" maxlength="1024" placeholder="https://example.com/mcp" required></label>
    <label class="field"><span class="field-label">自定义请求头（JSON 对象，可选）</span><textarea name="headers" rows="4" spellcheck="false" placeholder='{"X-Tenant": "company"}'>${e(JSON.stringify(server?.headers ?? {}, null, 2))}</textarea><span class="hint">不允许 Authorization、Cookie 等凭据头及连接控制头。</span></label>
    <div class="form-actions"><button class="button" type="submit">${server ? "保存修改" : "添加服务器"}</button></div></form>`;
}
export function renderMcpManagement(data = {}) {
  const config = checkedConfig(data.shareConfig);
  const list = config.mcpServers
    .map(
      (server) =>
        `<article class="resource-row"><div class="resource-header"><div class="resource-label"><h3>${e(server.name)}</h3><p class="hint">${e(server.url)}</p></div><div class="actions"><span class="badge">${server.type === "sse" ? "SSE" : "HTTP"}</span>${deleteForm(config, "mcp", server.name)}</div></div><details><summary>编辑配置</summary>${mcpForm(config, server)}</details></article>`,
    )
    .join("");
  // 用条目构造映射，避免输入键参与普通对象的原型赋值。
  const raw = {
    mcpServers: Object.fromEntries(config.mcpServers.map(({ name, ...server }) => [name, server])),
  };
  return `<section class="service-card"><div class="resource-header"><h2>共享 MCP 服务器</h2><span class="badge">${config.mcpServers.length} / 32</span></div><p class="hint">与本地 MCP 配置并存。共享服务仅支持 HTTP / SSE；stdio 命令请在客户端本地配置，网关不会执行远程命令。</p><div class="resource-list">${list || '<p class="hint">还没有共享 MCP 服务器。</p>'}</div></section><section class="service-card"><h2>添加 MCP 服务器</h2>${mcpForm(config)}</section><section class="service-card"><details><summary>Raw JSON · 导入或直接编辑</summary><p class="hint">保存会替换整个 MCP 列表，但不会修改共享技能。支持 mcpServers 名称映射、mcpServers 数组或直接服务器数组。空列表可用于清空。</p><form class="fields" method="post" action="/admin/settings/mcp">${hidden(config, "import")}<label class="field"><span class="field-label">MCP JSON 配置</span><textarea name="payload" rows="16" required spellcheck="false">${e(JSON.stringify(raw, null, 2))}</textarea></label><div class="form-actions"><button class="button" type="submit">保存 MCP JSON</button></div></form></details></section>`;
}
