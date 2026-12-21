// 公司共享配置仅允许 URL MCP；拒绝 stdio/本地命令和凭据头。
// streamableHttp 是输入别名，存储与 CLI 投影统一为 http。
const MCP_TYPES = new Set(["sse", "http", "streamableHttp"]);
const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const MAX_SERVERS = 32;
const MAX_SKILLS = 64;
const MAX_SKILL_CONTENT = 32 * 1024;

function validName(v) {
  return typeof v === "string" && NAME_RE.test(v);
}

function checkMcpServer(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !validName(raw.name)) return null;
  if (typeof raw.type !== "string" || !MCP_TYPES.has(raw.type)) return null;
  if (["command", "args", "env", "cwd", "oauth", "auth"].some((key) => raw[key] !== undefined))
    return null;
  if (typeof raw.url !== "string" || raw.url.length > 1024) return null;
  let url;
  try {
    url = new URL(raw.url);
  } catch {
    return null;
  }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.hash)
    return null;
  const out = { name: raw.name, type: raw.type === "sse" ? "sse" : "http", url: url.href };
  if (raw.headers !== undefined) {
    if (raw.headers === null || typeof raw.headers !== "object" || Array.isArray(raw.headers))
      return null;
    const entries = Object.entries(raw.headers);
    if (
      entries.length > 16 ||
      entries.some(
        ([key, value]) =>
          !/^[\w-]{1,64}$/.test(key) ||
          typeof value !== "string" ||
          value.length > 512 ||
          /[\r\n]/.test(value) ||
          /^(authorization|proxy-authorization|cookie|host|origin|connection|content-length|transfer-encoding)$/i.test(
            key,
          ),
      )
    )
      return null;
    out.headers = Object.fromEntries(entries);
  }
  return out;
}

function checkSkill(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !validName(raw.name)) return null;
  if (
    typeof raw.content !== "string" ||
    !raw.content.trim() ||
    raw.content.length > MAX_SKILL_CONTENT
  )
    return null;
  return { name: raw.name, content: raw.content };
}

/** 校验并规范化共享配置；非法返回 null（调用方据此报 400）。 */
export function normalizeShareConfig(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const mcpIn = Array.isArray(raw.mcpServers) ? raw.mcpServers : [];
  const skillIn = Array.isArray(raw.skills) ? raw.skills : [];
  if (mcpIn.length > MAX_SERVERS || skillIn.length > MAX_SKILLS) return null;
  const mcpServers = [];
  const seenMcp = new Set();
  for (const item of mcpIn) {
    const checked = checkMcpServer(item);
    if (!checked || seenMcp.has(checked.name)) return null;
    seenMcp.add(checked.name);
    mcpServers.push(checked);
  }
  const skills = [];
  const seenSkill = new Set();
  for (const item of skillIn) {
    const checked = checkSkill(item);
    if (!checked || seenSkill.has(checked.name)) return null;
    seenSkill.add(checked.name);
    skills.push(checked);
  }
  return { mcpServers, skills };
}
