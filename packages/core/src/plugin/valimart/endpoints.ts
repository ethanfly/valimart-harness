import { Integration } from "@opencode/schema/integration"
import { Valimart } from "@opencode/schema/valimart"
import { PERSONAL_PROVIDER_PREFIX } from "@opencode/util/product"
import { Effect, Option, Schema, Semaphore } from "effect"
import { Credential } from "../../credential.js"

const integrationID = Integration.ID.make("valimart.endpoints")
const decode = Schema.decodeUnknownOption(Valimart.EndpointConfig)
const routes = { "chat-completions": "/chat/completions", responses: "/responses", messages: "/messages" }
const printable = (value: string) => !/\p{Cc}/u.test(value)
const validModel = (id: string) => id.length > 0 && id.length <= 256 && printable(id)

type Connection = Pick<Valimart.EndpointConfig, "baseURL" | "protocol">
type Lookup = Extract<Valimart.EndpointRequest, { action: "discover" }>

function address(input: Connection) {
  const raw = input.baseURL.trim()
  if (!/^https?:\/\//i.test(raw) || raw.length > 2048 || /[?#\s\\]/u.test(raw) || !URL.canParse(raw))
    return "请填写有效的 HTTP 或 HTTPS 基础地址，不能包含查询参数或片段。"
  const url = new URL(raw)
  if (url.username || url.password || !url.hostname) return "地址不能包含账号或密码。"
  const path = url.pathname.replace(/\/+$/, "")
  const route = Object.values(routes).find((suffix) => path.endsWith(suffix))
  if (route && route !== routes[input.protocol]) return "地址与所选协议不匹配，请检查请求路径。"
  const root = route ? path.slice(0, -route.length) : path || "/v1"
  return { baseURL: url.origin + (root || path), transport: url.origin + root }
}

function normalize(
  input: Valimart.EndpointConfig,
  baseURL: string,
  fallbackImages: readonly string[] = [],
): Valimart.EndpointConfig | string {
  const name = input.name.trim()
  const models = input.models.map((id) => id.trim())
  if (!name || name.length > 80 || !printable(name)) return "请填写 1 至 80 个字符的供应商名称。"
  if (!models.length || models.length > 128 || !models.every(validModel))
    return "请填写 1 至 128 个有效的模型 ID，每个不超过 256 个字符。"
  if (new Set(models).size !== models.length) return "模型 ID 重复，请检查模型列表。"
  const imageModels = Array.from(
    new Set((input.imageModels ?? fallbackImages).map((id) => id.trim()).filter((id) => models.includes(id))),
  )
  return { name, baseURL, protocol: input.protocol, models, ...(imageModels.length ? { imageModels } : {}) }
}

function read(entry: Credential.Info) {
  if (entry.value.type !== "key" || !/^cred_[0-9A-Za-z]{26}$/.test(entry.id)) return []
  const metadata = Option.getOrUndefined(decode(entry.value.metadata))
  if (!metadata) return []
  const url = address(metadata)
  if (typeof url === "string") return []
  const endpoint = normalize(metadata, url.baseURL)
  if (typeof endpoint === "string") return []
  const id = PERSONAL_PROVIDER_PREFIX + entry.id.slice(5)
  return [
    {
      endpoint: { ...endpoint, id, hasKey: Boolean(entry.value.key) },
      baseURL: url.transport,
      credentialID: entry.id,
      key: entry.value.key,
    },
  ]
}

function connection(input: Omit<Lookup, "action">, current: ReturnType<typeof read>[number] | undefined) {
  const url = address(input)
  if (typeof url === "string") return url
  const apiKey = input.apiKey?.trim()
  if (apiKey && (apiKey.length > 8192 || !/^[\x21-\x7e]+$/.test(apiKey) || input.clearKey))
    return "请检查 API 密钥，不能包含空白字符或同时选择清除。"
  if (current?.key && current.endpoint.baseURL !== url.baseURL && !apiKey && !input.clearKey)
    return "更换地址时请重新输入密钥，或明确选择清除密钥。"
  return { ...url, key: input.clearKey ? "" : apiKey || current?.key || "" }
}

const invalidList = "供应商返回的不是有效模型列表，请检查地址或手动添加模型 ID。"
const largeList = "模型列表过大，请手动添加需要的模型 ID。"

function rowSupportsImage(row: unknown) {
  if (!row || typeof row !== "object") return false
  if ("supportsImage" in row && row.supportsImage === true) return true
  const modalities =
    "architecture" in row &&
    row.architecture &&
    typeof row.architecture === "object" &&
    "input_modalities" in row.architecture
      ? row.architecture.input_modalities
      : "modalities" in row
        ? row.modalities
        : undefined
  return Array.isArray(modalities) && modalities.includes("image")
}

async function discover(url: string, protocol: Connection["protocol"], key: string, signal: AbortSignal) {
  const headers = new Headers({ accept: "application/json" })
  if (protocol === "messages") {
    headers.set("anthropic-version", "2023-06-01")
    if (key) headers.set("x-api-key", key)
  } else if (key) headers.set("authorization", "Bearer " + key)
  const target = new URL(url + "/models")
  const ids = new Set<string>()
  const images = new Set<string>()
  const cursors = new Set<string>()
  let remaining = 4 * 1024 * 1024
  while (cursors.size < 12) {
    const response = await fetch(target, { headers, signal, redirect: "manual", credentials: "omit" })
    if (!response.ok) {
      await response.body?.cancel()
      if (response.status === 401 || response.status === 403) return "供应商拒绝访问，请检查 API 密钥和模型列表权限。"
      if (response.status >= 300 && response.status < 400) return "供应商要求跳转，请直接填写最终 API 基础地址。"
      if (response.status === 404 || response.status === 405)
        return "未找到模型列表接口，请检查基础地址或手动添加模型 ID。"
      return "拉取模型列表失败（HTTP " + response.status + "），请稍后重试或手动添加。"
    }
    if (!response.body) return invalidList
    const decoder = new TextDecoder()
    let text = ""
    for await (const chunk of response.body) {
      remaining -= chunk.length
      if (remaining < 0) return largeList
      text += decoder.decode(chunk, { stream: true })
    }
    const body: unknown = JSON.parse(text + decoder.decode())
    if (!body || typeof body !== "object") return invalidList
    const rows: unknown = Array.isArray(body)
      ? body
      : "data" in body
        ? body.data
        : "models" in body
          ? body.models
          : null
    if (!Array.isArray(rows)) return invalidList
    for (const row of rows as unknown[]) {
      const value = row && typeof row === "object" && "id" in row ? row.id : row
      if (typeof value !== "string") continue
      const id = value.trim()
      if (!validModel(id) || id === key || (key.length >= 8 && id.includes(key))) continue
      ids.add(id)
      if (rowSupportsImage(row)) images.add(id)
      if (ids.size > 4096) return largeList
    }
    if (rows.length && !ids.size) return invalidList
    if (!("has_more" in body) || body.has_more !== true) return { ids: Array.from(ids), images: Array.from(images) }
    const cursor = "last_id" in body ? body.last_id : undefined
    if (typeof cursor !== "string" || !validModel(cursor) || cursors.has(cursor)) return invalidList
    cursors.add(cursor)
    target.searchParams.set("after_id", cursor)
  }
  return largeList
}

export const makeEndpoints = Effect.fn("Valimart.endpoints")(function* (publish: () => Effect.Effect<void>) {
  const credentials = yield* Credential.Service
  const lock = yield* Semaphore.make(1)
  const load = () => credentials.list(integrationID).pipe(Effect.map((entries) => entries.flatMap(read)))
  let entries = yield* load()
  const result = (message?: string): Valimart.EndpointResult => ({
    ok: !message,
    ...(message ? { message } : {}),
    items: entries.map((record) => record.endpoint),
  })
  const handle = Effect.fn("Valimart.endpointRequest")(function* (input: Valimart.EndpointRequest) {
    if (input.action === "list") return result()
    const current = entries.find((record) => record.endpoint.id === input.id)
    if (input.id !== undefined && !current) return result("此供应商已删除，请重新打开模型设置。")
    if (input.action === "delete") {
      if (!current) return result("此供应商已删除，请重新打开模型设置。")
      yield* credentials.remove(current.credentialID)
    } else {
      const access = connection(input, current)
      if (typeof access === "string") return result(access)
      if (input.action === "discover") {
        const timeout = AbortSignal.timeout(12_000)
        const found = yield* Effect.tryPromise({
          try: (signal) => discover(access.transport, input.protocol, access.key, AbortSignal.any([signal, timeout])),
          catch: (cause) =>
            timeout.aborted
              ? "拉取模型列表超时，请重试或手动添加。"
              : cause instanceof SyntaxError
                ? invalidList
                : "无法连接供应商，请检查地址和网络或手动添加。",
        }).pipe(Effect.catch((message) => Effect.succeed(message)))
        if (typeof found === "string") return result(found)
        return {
          ...result(),
          discovered: found.ids,
          ...(found.images.length ? { discoveredImages: found.images } : {}),
        }
      }
      const metadata = normalize(input, access.baseURL, current?.endpoint.imageModels ?? [])
      if (typeof metadata === "string") return result(metadata)
      if (entries.some((record) => record !== current && record.endpoint.name === metadata.name))
        return result("供应商名称已存在，请换一个名称。")
      const value = Credential.Key.make({ type: "key", key: access.key, metadata: { ...metadata } })
      if (current) yield* credentials.update(current.credentialID, { label: metadata.name, value })
      else yield* credentials.create({ integrationID, label: metadata.name, value, activate: false })
    }
    entries = yield* load()
    yield* publish()
    return result()
  })
  return {
    records: () => entries,
    request: (input: Valimart.EndpointRequest) =>
      input.action === "discover" ? handle(input) : lock.withPermit(handle(input)),
  }
})
