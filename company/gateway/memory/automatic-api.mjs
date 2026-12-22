import { AutomaticMemoryFault } from "./automatic.mjs";
const PATH = /^\/desk\/memory\/automatic\/(recall|turn|seal|status)$/;
const MAX_BYTES = 128 * 1024;
async function jsonBody(req) {
  if (req.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json")
    throw new AutomaticMemoryFault(415, "请使用 JSON 请求。");
  if (Number(req.headers["content-length"]) > MAX_BYTES)
    throw new AutomaticMemoryFault(413, "记忆内容过长。");
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new AutomaticMemoryFault(413, "记忆内容过长。");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
  } catch {
    throw new AutomaticMemoryFault(400, "记忆 JSON 格式无效。");
  }
}
export async function serveAutomaticMemory({ req, res, url, origin, principal, automation, explicitSession, send }) {
  const operation = PATH.exec(url.pathname)?.[1];
  if (!operation) return false;
  const json = (status, value) =>
    send(status, JSON.stringify(value), "application/json; charset=utf-8");
  const fail = (status, message) => json(status, { error: { message } });
  try {
    if (!principal()) return fail(401, "请先登录员工账号。");
    if (url.search) return fail(400, "记忆接口不接受查询参数。");
    if (req.method !== (operation === "status" ? "GET" : "POST"))
      return fail(405, "不支持的记忆操作。");
    if (req.method === "POST" && !explicitSession && req.headers.origin !== origin)
      return fail(403, "请求来源与网关不一致。");
    if (!automation) return fail(503, "自动记忆暂不可用。");
    if (operation === "status") return json(200, automation.status(principal()));
    const data = await jsonBody(req);
    const staff = principal();
    if (!staff) return fail(401, "请重新登录员工账号。");
    const controller = new AbortController();
    const onClose = () => controller.abort();
    res.once("close", onClose);
    try {
      const result =
        operation === "recall"
          ? await automation.recall(
              staff,
              data,
              // 与自动召回内部预算一致，给冷启动和索引刷新留出时间，断开连接仍立即取消。
              AbortSignal.any([controller.signal, AbortSignal.timeout(45_000)]),
            )
          : operation === "turn"
            ? automation.record(staff, data)
            : automation.seal(staff, data);
      if (res.destroyed) return true;
      if (!principal()) return fail(401, "请重新登录员工账号。");
      return json(200, result);
    } finally {
      res.off("close", onClose);
    }
  } catch (error) {
    if (error instanceof AutomaticMemoryFault) return fail(error.status, error.message);
    return fail(503, "自动记忆服务暂不可用。");
  }
}
export const isAutomaticMemoryPath = (path) => PATH.test(path);
