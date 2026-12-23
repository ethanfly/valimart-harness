import { createHash } from "node:crypto";
import { redactMemory } from "./automatic-store.mjs";

const fields = new Map([
  ["company", null],
  ["role", "roleId"],
  ["personal", "employeeId"],
]);
const validId = (value) =>
  typeof value === "string" && value.length > 0 && value.length <= 160 && value === value.trim();

// All identifiers originate in the gateway session/directory, never in the request payload.
export function bankFor(principal, scope) {
  if (!fields.has(scope) || !validId(principal?.tenantId) || !validId(principal.employeeId)) {
    throw new Error("Invalid memory scope or principal");
  }
  const field = fields.get(scope);
  if (field && !validId(principal[field])) throw new Error("Missing membership");
  const key = JSON.stringify([principal.tenantId, scope, field ? principal[field] : null]);
  return `${scope}-${createHash("sha256").update(key).digest("hex")}`;
}

const MAX_REPLY = 1024 * 1024;
async function readReply(response) {
  if (!response.body) throw new Error("Empty KRouter response");
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_REPLY) {
        await reader.cancel();
        throw new Error("Oversize KRouter response");
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks, length).toString("utf8"));
  } finally {
    reader.releaseLock();
  }
}

function validateBase(base) {
  const local = ["127.0.0.1", "[::1]"].includes(base.hostname);
  if (
    !(base.protocol === "https:" || (local && base.protocol === "http:")) ||
    base.pathname !== "/" ||
    base.search ||
    base.hash ||
    base.username ||
    base.password
  ) {
    throw new Error("Invalid KRouter service configuration");
  }
  return base;
}

// origin 为固定服务地址；resolveOrigin 为内嵌模式下的动态解析器
// （首次访问才拉起引擎，重启后端口沿同一持久化地址）。二选一。
export function companyMemory({ origin, tokenFor, resolveOrigin, decisions }) {
  if (typeof tokenFor !== "function") throw new Error("Invalid KRouter service configuration");
  if (origin !== undefined && resolveOrigin)
    throw new Error("origin and resolveOrigin are exclusive");
  const fixedBase = origin !== undefined ? validateBase(new URL(origin)) : undefined;
  if (!fixedBase && typeof resolveOrigin !== "function")
    throw new Error("Invalid KRouter service configuration");
  async function currentBase() {
    if (fixedBase) return fixedBase;
    const resolved = await resolveOrigin();
    if (typeof resolved !== "string" || !resolved) throw new Error("KRouter service unavailable");
    return validateBase(new URL(resolved));
  }
  let healthResult = false;
  let healthExpires = -Infinity;
  let healthInFlight;
  async function probe() {
    try {
      const base = await currentBase();
      const response = await fetch(new URL("/healthz", base), {
        redirect: "error",
        signal: AbortSignal.timeout(1500),
      });
      await response.body?.cancel();
      return response.status === 200;
    } catch {
      return false;
    }
  }
  function ready() {
    if (performance.now() < healthExpires) return Promise.resolve(healthResult);
    healthInFlight ??= probe().then((result) => {
      healthResult = result;
      healthExpires = performance.now() + 2000;
      healthInFlight = undefined;
      return result;
    });
    return healthInFlight;
  }
  async function connect(principal, scope, signal, automatic = false) {
    const bank = bankFor(principal, scope);
    const decisionSignal =
      automatic && decisions ? AbortSignal.any([signal, AbortSignal.timeout(4600)]) : signal;
    // 先解析服务地址：内嵌模式下这一步才 provision 员工并生成其 token、拉起引擎。
    // 顺序不能反——token 文件由解析阶段的 provision 创建，先取 token 会读到不存在的文件。
    const base = await currentBase();
    signal.throwIfAborted();
    const token = await tokenFor(principal, signal);
    if (!token || typeof token !== "string") throw new Error("KRouter credential unavailable");
    const endpoint = new URL(`/mcp/${bank}`, base);
    // 独立网关先提供账号与登录，第一次读写记忆时再加载已配置的 KRouter SDK。
    const { KRouter } = await import("../../upstream/krouter/sdk/js/index.js");
    const transport = {
      async send(message) {
        const args =
          !fixedBase && message.params?.name === "krouter_ask" && message.params.arguments;
        const permit = args ? decisions?.permit(args.query, decisionSignal) : undefined;
        if (permit) args.valimartDecision = permit.token;
        const response = await fetch(endpoint, {
          method: "POST",
          redirect: "error",
          signal,
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2025-06-18",
          },
          body: JSON.stringify(message),
        }).finally(() => permit?.close());
        if (!response.ok) {
          await response.body?.cancel();
          throw new Error(`KRouter HTTP ${response.status}`);
        }
        if (!("id" in message)) {
          await response.body?.cancel();
          return null;
        }
        const reply = await readReply(response);
        if (
          !fixedBase &&
          reply?.id === message.id &&
          reply.result?.isError &&
          reply.result.content?.[0]?.text === "KRouter index refreshing."
        )
          throw Object.assign(new Error("Memory index refreshing"), {
            code: "MEMORY_INDEX_REFRESHING",
          });
        if (
          reply?.id === message.id &&
          reply.result?.isError &&
          Array.isArray(reply.result.content) &&
          reply.result.content.some((part) =>
            /^(?:vault_label: [^\n]+\n)?KRouter timed out after \d+ s\.$/.test(part?.text),
          )
        ) {
          throw new DOMException("KRouter lookup timed out", "TimeoutError");
        }
        if (
          reply?.jsonrpc !== "2.0" ||
          reply.id !== message.id ||
          reply.error ||
          !reply.result ||
          reply.result.isError
        )
          throw new Error("KRouter rejected operation");
        return reply;
      },
    };
    return { client: new KRouter(transport), transport, token };
  }
  function deadline(signal) {
    // KRouter 首次加载语义/重排索引可能超过 15 秒。保持有界等待，并让上游取消信号优先。
    const limit = AbortSignal.timeout(45_000);
    return signal ? AbortSignal.any([signal, limit]) : limit;
  }
  async function lookup(principal, scope, query, signal, context) {
    if (typeof query !== "string" || !query.trim() || query.length > 2048)
      throw new Error("Invalid memory query");
    const bank = bankFor(principal, scope);
    const { client, token } = await connect(principal, scope, deadline(signal), context);
    const result = await client.ask(query);
    if (result.fields.vault_label !== bank) throw new Error("KRouter bank mismatch");
    const clean = (text) =>
      redactMemory(text.replaceAll(token, "[已隐藏]")).replace(
        /(?:file:\/\/|[a-z]:[\\/]|\\\\)[^\r\n]*/gi,
        "[路径已隐藏]",
      );
    // 别名命中的 source 是网关绝对路径，普通命中则是库内相对路径。
    const page = clean(result.page.replaceAll("\\", "/").replace(/^(?:[a-z]:)?\/.*\//i, ""));
    const hit = {
      scope,
      refused: result.refused,
      page,
      how: clean(result.how),
      confidence: result.confidence,
    };
    if (!context) return hit;
    // 完整回执带有查询、宿主目录和其它候选，只把首个有效来源的命中行交给对话。
    if (hit.refused || !page) return { ...hit, excerpt: "" };
    const lines = result.text.split("\n");
    const start = lines.findIndex((line) => line.startsWith("- " + result.page + " tier="));
    const evidence = [page, hit.how];
    for (let index = start + 1; start >= 0 && lines[index]?.startsWith("  "); index++) {
      if (/^  L\d+(?: \(passage L\d+-L\d+\))?: /.test(lines[index]))
        evidence.push(clean(lines[index].trim()));
    }
    return { ...hit, excerpt: evidence.filter(Boolean).join("\n").slice(0, 6000) };
  }
  return {
    ready,
    async overview(principal, scope, signal) {
      const { client, transport, token } = await connect(principal, scope, deadline(signal));
      // topics 是 KRouter 的真实索引；外部服务未开启时不能用猜测查询代替。
      if (!(await client.tools()).includes("krouter_topics"))
        throw new Error("KRouter topics unavailable");
      const reply = await transport.send({
        jsonrpc: "2.0",
        id: "scope-overview",
        method: "tools/call",
        params: { name: "krouter_topics", arguments: {} },
      });
      const content = reply.result.content;
      if (
        !Array.isArray(content) ||
        !content.length ||
        content.some((item) => item?.type !== "text" || typeof item.text !== "string")
      )
        throw new Error("Invalid KRouter overview");
      const text = content.map((item) => item.text).join("\n");
      if (!/^topics: \d+ in \d+ groups(?:\r?\n|$)/.test(text))
        throw new Error("Invalid KRouter topic index");
      // 主题别名可能含宿主路径或凭据；只下发索引文本，不透传运行环境信息。
      const overview = redactMemory(text.replaceAll(token, "[已隐藏]"))
        .replace(/\bBearer\s+\S+/gi, "Bearer [已隐藏]")
        .replace(/(\bhttps?:\/\/)[^/\s@]+:[^/\s@]+@/gi, "$1[凭据已隐藏]@")
        .replace(
          /\b(?:authorization|api[-_ ]?key|access[-_ ]?token|token|password|secret)\s*[:=]\s*[^\r\n]*/gi,
          "[凭据已隐藏]",
        )
        .replace(
          /(?:file:\/\/|[a-z]:[\\/]|\\\\|(?<![\p{L}\p{N}_.~:/\\-])\/)[^\r\n]*/giu,
          "[路径已隐藏]",
        );
      return { scope, overview };
    },
    recall(principal, scope, query, signal) {
      return lookup(principal, scope, query, signal, false);
    },
    recallContext(principal, scope, query, signal) {
      return lookup(principal, scope, query, signal, true);
    },
    async remember(principal, scope, text, signal) {
      if (!principal?.writableScopes?.includes(scope)) throw new Error("Memory write forbidden");
      if (typeof text !== "string" || !text.trim() || [...text].length > 500)
        throw new Error("Invalid memory note");
      const { client } = await connect(principal, scope, deadline(signal));
      const receipt = await client.note(text);
      const run = /^run: (\S+)$/m.exec(receipt)?.[1];
      if (!run) throw new Error("Missing KRouter write receipt");
      return { scope, run }; // do not return upstream's local filesystem/undo commands
    },
  };
}
