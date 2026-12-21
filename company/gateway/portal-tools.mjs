import { readFile } from "node:fs/promises";

const JSON_HEADERS = { accept: "application/json", "content-type": "application/json" };
const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");
export const toolFields = {
  image: { name: "prompt", max: 2000 },
  search: { name: "query", max: 300 },
};

export class PortalToolFault extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function boundedJson(response, limit) {
  if (
    !response.ok ||
    !response.body ||
    response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !==
      "application/json"
  ) {
    await response.body?.cancel();
    throw new Error("Unexpected tool response");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > limit) throw new Error("Tool response exceeds limit");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
}

async function generatePng(catalog, model, prompt, signal) {
  const response = await catalog.forwardImage(
    "/v1/images/generations",
    {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({
        model,
        prompt,
        n: 1,
        size: "1024x1024",
        response_format: "b64_json",
        output_format: "png",
      }),
      signal,
    },
    model,
  );
  const { data, output } = await boundedJson(response, 8 * 1024 * 1024);
  const native = output?.choices;
  const content = native?.[0]?.message?.content;
  const image = content?.[0]?.image;
  const prefix = "data:image/png;base64,";
  const encoded = Array.isArray(data) && data.length === 1 ? data[0]?.b64_json :
    Array.isArray(native) && native.length === 1 && native[0]?.finish_reason === "stop" &&
    Array.isArray(content) && content.length === 1 && typeof image === "string" && image.startsWith(prefix)
      ? image.slice(prefix.length) : undefined;
  if (typeof encoded !== "string")
    throw new Error("Missing PNG result");
  const png = Buffer.from(encoded, "base64");
  if (
    png.length < 33 ||
    !png.subarray(0, 8).equals(PNG_SIGNATURE) ||
    png.readUInt32BE(8) !== 13 ||
    png.toString("latin1", 12, 16) !== "IHDR" ||
    [png.readUInt32BE(16), png.readUInt32BE(20)].some(
      (dimension) => dimension < 1 || dimension > 2048,
    ) ||
    png.toString("base64") !== encoded
  )
    throw new Error("Invalid PNG result");
  return png;
}

function anySearchEndpoint(value) {
  const url = URL.parse(value);
  if (!url || url.username || url.password || url.pathname !== "/" || url.search || url.hash)
    return undefined;
  const loopback = url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.origin !== "https://api.anysearch.com" && !loopback) return undefined;
  return new URL("/v1/search", url);
}

async function anySearch(endpoint, config, query, signal) {
  const key = config.anySearchKey || (await readFile(config.anySearchKeyFile, { encoding: "utf8", signal })).trim();
  if (!key) throw new Error("Missing search key");
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { ...JSON_HEADERS, authorization: `Bearer ${key}` },
    body: JSON.stringify({ query, max_results: 5 }),
    redirect: "error",
    signal,
  });
  const result = await boundedJson(response, 256 * 1024);
  if (result?.code !== 0 || !Array.isArray(result.data?.results))
    throw new Error("Invalid AnySearch result");
  return searchLinks(result.data.results.map((item) => ({
    title: item?.title, url: item?.url, description: item?.content || item?.snippet,
  })));
}
function searchLinks(items) {
  const links = [];
  for (const item of items) {
    if (typeof item?.url !== "string" || item.url.length > 2048 || typeof item.title !== "string")
      continue;
    const url = URL.parse(item.url);
    if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password)
      continue;
    const title = item.title.trim().slice(0, 200);
    if (!title || links.some((entry) => entry.url === url.href)) continue;
    links.push({
      title,
      url: url.href,
      description: typeof item.description === "string" ? item.description.slice(0, 400) : "",
    });
    if (links.length === 5) break;
  }
  return links;
}

const defaultSearchOrigin = "https://api.anysearch.com";

export function createPortalTools(catalog, env = process.env, directory) {
  const defaults = {
    imageModel: env.HUILIMA_CPA_IMAGE_MODEL?.trim() ?? "",
    anySearchKeyFile: env.HUILIMA_ANYSEARCH_KEY_FILE?.trim() ?? "",
  };
  const endpoint = anySearchEndpoint(env.HUILIMA_ANYSEARCH_ORIGIN ?? defaultSearchOrigin);
  const configured = () => ({ ...defaults, ...directory?.portalToolsConfig() });
  function runner(id, config) {
    if (id === "image") {
      const model = config.imageModel;
      return typeof catalog?.forwardImage === "function" && model && model.length <= 512
        ? (input, signal) => generatePng(catalog, model, input, signal)
        : undefined;
    }
    if (endpoint && (config.anySearchKey || config.anySearchKeyFile))
      return (input, signal) => anySearch(endpoint, config, input, signal);
  }
  const tools = {
    image: {
      timeout: 120_000,
      capacity: 2,
      active: new Set(),
      unavailable: "管理员尚未配置图片生成。",
      failed: "图片生成暂不可用，请稍后再试。",
    },
    search: {
      timeout: 10_000,
      capacity: 4,
      active: new Set(),
      unavailable: "管理员尚未配置网页搜索。",
      failed: "网页搜索暂不可用，请稍后再试。",
    },
  };
  return {
    settings() {
      const { imageModel, anySearchKey, anySearchKeyFile } = configured();
      return { imageModel, hasAnySearchKey: Boolean(anySearchKey || anySearchKeyFile) };
    },
    save(data, models, admitted) {
      const imageModel = data.get("imageModel") ?? "";
      const key = (data.get("anySearchKey") ?? "").trim();
      const clear = data.get("clearAnySearchKey") === "on";
      if (key.length > 2048 || /[^\x21-\x7e]/.test(key) || (clear && key))
        throw new PortalToolFault(400, "请检查 AnySearch API Key。");
      return directory.writeTransaction(() => {
        if (!admitted()) throw new PortalToolFault(401, "请重新登录。");
        const current = configured();
        const listed = models.some((model) => model.id === imageModel && (model.protocol === "images" || model.protocols?.includes("images")));
        if (imageModel && imageModel !== current.imageModel && !listed)
          throw new PortalToolFault(400, "请选择已启用的图片生成模型。");
        const saved = directory.portalToolsConfig();
        directory.savePortalToolsConfig({
          ...saved, imageModel,
          anySearchKey: clear ? "" : key || current.anySearchKey || "",
          ...(clear ? { anySearchKeyFile: "" } : {}),
        });
      });
    },
    async run(id, employeeId, data, clientSignal) {
      const { active, capacity, timeout, unavailable, failed } = tools[id];
      const run = runner(id, configured());
      if (!run) throw new PortalToolFault(503, unavailable);
      const { name, max } = toolFields[id];
      const value = data.get(name);
      const input = value?.trim();
      if (
        data.size !== 1 ||
        !input ||
        value.length > max ||
        (id === "search" && input.split(/\s+/).length > 75)
      )
        throw new PortalToolFault(400, "请检查输入内容和长度。");
      if (active.has(employeeId) || active.size >= capacity)
        throw new PortalToolFault(429, "此工具正在处理请求，请稍后再试。");
      active.add(employeeId);
      const deadline = AbortSignal.timeout(timeout);
      try {
        return await run(input, AbortSignal.any([clientSignal, deadline]));
      } catch {
        if (deadline.aborted) throw new PortalToolFault(504, "请求超时，请稍后再试。");
        throw new PortalToolFault(502, failed);
      } finally {
        active.delete(employeeId);
      }
    },
  };
}
