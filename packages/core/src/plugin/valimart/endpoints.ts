import { Integration } from "@opencode/schema/integration"
import { Valimart } from "@opencode/schema/valimart"
import { PERSONAL_PROVIDER_PREFIX } from "@opencode/util/product"
import { Effect, Option, Schema, Semaphore } from "effect"
import { Credential } from "../../credential.js"

const integrationID = Integration.ID.make("valimart.endpoints")
const decode = Schema.decodeUnknownOption(Valimart.EndpointConfig)
const routes = { "chat-completions": "/chat/completions", responses: "/responses", messages: "/messages" }
const printable = (value: string) => !/\p{Cc}/u.test(value)

function normalize(input: Valimart.EndpointConfig): Valimart.EndpointConfig | string {
  const name = input.name.trim()
  const raw = input.baseURL.trim()
  const models = input.models.map((id) => id.trim())
  if (!name || name.length > 80 || !printable(name)) return "请填写 1 至 80 个字符的端点名称。"
  if (!/^https?:\/\//i.test(raw) || raw.length > 2048 || /[?#\s\\]/u.test(raw) || !URL.canParse(raw))
    return "请填写有效的 HTTP 或 HTTPS 基础地址，不能包含查询参数或片段。"
  const url = new URL(raw)
  if (url.username || url.password || !url.hostname) return "地址不能包含账号或密码。"
  const path = url.pathname.replace(/\/+$/, "")
  const route = Object.values(routes).find((suffix) => path.endsWith(suffix))
  if (route && route !== routes[input.protocol]) return "地址与所选协议不匹配，请检查请求路径。"
  const root = route ? path.slice(0, -route.length) || route : path || "/v1"
  if (!models.length || models.length > 128 || models.some((id) => !id || id.length > 256 || !printable(id)))
    return "请填写 1 至 128 个有效的模型 ID，每个不超过 256 个字符。"
  if (new Set(models).size !== models.length) return "模型 ID 重复，请检查模型列表。"
  return { name, baseURL: url.origin + root, protocol: input.protocol, models }
}

function read(entry: Credential.Info) {
  if (entry.value.type !== "key" || !/^cred_[0-9A-Za-z]{26}$/.test(entry.id)) return []
  const metadata = Option.getOrUndefined(decode(entry.value.metadata))
  if (!metadata) return []
  const endpoint = normalize(metadata)
  if (typeof endpoint === "string") return []
  const id = PERSONAL_PROVIDER_PREFIX + entry.id.slice(5)
  // 根路径的完整请求地址必须保留协议后缀用于回填。传输层自行追加该后缀，只传服务源。
  const url = new URL(endpoint.baseURL)
  const baseURL = url.pathname === routes[endpoint.protocol] ? url.origin : endpoint.baseURL
  return [
    {
      endpoint: { ...endpoint, id, hasKey: Boolean(entry.value.key) },
      baseURL,
      credentialID: entry.id,
      key: entry.value.key,
    },
  ]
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
    if (input.id !== undefined && !current) return result("此端点已删除，请刷新列表。")
    if (input.action === "delete") {
      if (!current) return result("此端点已删除，请刷新列表。")
      yield* credentials.remove(current.credentialID)
    } else {
      const metadata = normalize(input)
      if (typeof metadata === "string") return result(metadata)
      if (entries.some((record) => record !== current && record.endpoint.name === metadata.name))
        return result("端点名称已存在，请换一个名称。")
      const apiKey = input.apiKey?.trim()
      if (apiKey && (apiKey.length > 8192 || !/^[\x21-\x7e]+$/.test(apiKey) || input.clearKey))
        return result("请检查 API 密钥，不能包含空白字符或同时选择清除。")
      if (current?.key && current.endpoint.baseURL !== metadata.baseURL && !apiKey && !input.clearKey)
        return result("更换地址时请重新输入密钥，或明确选择清除密钥。")
      const key = input.clearKey ? "" : apiKey || current?.key || ""
      const value = Credential.Key.make({ type: "key", key, metadata: { ...metadata } })
      if (current) yield* credentials.update(current.credentialID, { label: metadata.name, value })
      else yield* credentials.create({ integrationID, label: metadata.name, value, activate: false })
    }
    entries = yield* load()
    yield* publish()
    return result()
  })
  return {
    records: () => entries,
    request: (input: Valimart.EndpointRequest) => lock.withPermit(handle(input)),
  }
})
