import { createPublicKey, randomBytes, verify } from "node:crypto"
import { readFile } from "node:fs/promises"
import dgram from "node:dgram"
import { Effect, Option, Schema } from "effect"
import { optional } from "@opencode/schema/schema"
import { gatewayTls } from "@opencode/util/valimart-gateway"

export const LOCAL_GATEWAY = "http://127.0.0.1:8790"
const DISCOVERY_GROUP = "239.255.77.34"
const DISCOVERY_PORT = 48790
const DISCOVERY_MAGIC = "huilima-gateway-v1"
const DISCOVERY_TIMEOUT_MS = 1_500
const REQUEST_TIMEOUT_MS = 15_000

export const GatewayEmployee = Schema.Struct({
  employeeId: Schema.String,
  displayName: Schema.String,
  roleId: Schema.String,
  writableScopes: Schema.Array(Schema.String),
})
export type GatewayEmployee = typeof GatewayEmployee.Type

export const SessionInfo = Schema.Struct({
  employee: GatewayEmployee,
  expiresAt: Schema.NullOr(Schema.Number),
})
export type SessionInfo = typeof SessionInfo.Type

const LoginResponse = Schema.Struct({
  token: Schema.String,
  expiresAt: Schema.NullOr(Schema.Number),
  employee: GatewayEmployee,
})

export const ModelEntry = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  protocol: Schema.String,
  protocols: Schema.Array(Schema.String),
  supportsImage: optional(Schema.Boolean),
  supportsWebSocket: optional(Schema.Boolean),
  contextWindow: optional(Schema.Number),
  maxOutputTokens: optional(Schema.Number),
  reasoningLevels: optional(Schema.Array(Schema.String)),
  defaultReasoningLevel: optional(Schema.NullOr(Schema.String)),
})
export type ModelEntry = typeof ModelEntry.Type

export const ModelCatalog = Schema.Struct({
  object: Schema.String,
  data: Schema.Array(ModelEntry),
  default: Schema.NullOr(Schema.String),
  status: Schema.Literals(["ready", "degraded"]),
})
export type ModelCatalog = typeof ModelCatalog.Type

export const ShareConfig = Schema.Struct({
  mcpServers: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      type: Schema.String,
      url: Schema.String,
      headers: optional(Schema.Record(Schema.String, Schema.String)),
    }),
  ),
  skills: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      content: Schema.String,
    }),
  ),
})
export type ShareConfig = typeof ShareConfig.Type

export const NoticeList = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      id: Schema.Number,
      taskId: optional(Schema.Number),
      title: optional(Schema.String),
    }),
  ),
})
export type NoticeList = typeof NoticeList.Type

export interface Reply {
  readonly status: number
  readonly ok: boolean
  readonly body?: unknown
  readonly text: string
  readonly error?: string
  // 4.0 网关表单登录用 303 + Set-Cookie 交付会话；只供服务端登录流程读取，不进入 RPC 输出。
  readonly setCookie?: readonly string[]
}

export interface RequestInput {
  readonly method?: "GET" | "POST" | "DELETE"
  readonly token?: string
  readonly cookie?: { readonly name: string; readonly value: string }
  readonly json?: unknown
  readonly form?: URLSearchParams
  readonly headers?: Record<string, string>
  readonly timeoutMs?: number
  readonly redirect?: "error" | "manual"
}

// 4.0 网关按协议区分员工会话 Cookie 名；5.0 网关保留同名 Cookie 兼容浏览器会话。
export const legacyCookieName = (origin: string) =>
  new URL(origin).protocol === "https:" ? "__Host-huilima" : "huilima_local"

export interface LegacySessionCookie {
  readonly name: string
  readonly value: string
  readonly expiresAt?: number
}

// 只接受网关协议规定的 Cookie 名和 64 位十六进制会话值，忽略登录页可能附带的其它 Cookie。
export function parseLegacySessionCookie(
  origin: string,
  setCookie: readonly string[] | undefined,
  now = Date.now(),
): LegacySessionCookie | undefined {
  if (!setCookie?.length) return
  const expected = legacyCookieName(origin)
  for (const header of setCookie) {
    const [pair, ...attributes] = header.split(";")
    const separator = pair.indexOf("=")
    if (separator < 0) continue
    const name = pair.slice(0, separator).trim()
    const value = pair.slice(separator + 1).trim()
    if (name !== expected || !/^[a-f0-9]{64}$/i.test(value)) continue
    let expiresAt: number | undefined
    for (const attribute of attributes) {
      const [key, raw] = attribute.split("=")
      const label = key.trim().toLowerCase()
      if (label === "max-age") {
        const seconds = Number(raw?.trim())
        if (Number.isFinite(seconds) && seconds > 0) expiresAt = now + seconds * 1000
      } else if (label === "expires" && expiresAt === undefined) {
        const parsed = Date.parse(raw?.trim() ?? "")
        if (Number.isFinite(parsed)) expiresAt = parsed
      }
    }
    return { name, value: value.toLowerCase(), ...(expiresAt !== undefined ? { expiresAt } : {}) }
  }
}

export function normalizeOrigin(input: string): string | undefined {
  const trimmed = input.trim()
  if (!trimmed) return
  const withProtocol = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  // URL 会折叠父路径并丢弃空查询串、片段等标记，先检查原始地址只包含源。
  if (!/^https?:\/\/[^\s\\/?#@]+\/?$/i.test(withProtocol)) return
  let url: URL
  try {
    url = new URL(withProtocol)
  } catch {
    return
  }
  if (!url.hostname || url.port === "0") return
  return url.origin
}

export function requestEffect(origin: string, path: string, input: RequestInput = {}) {
  return Effect.tryPromise({
    try: async (): Promise<Reply> => {
      const headers: Record<string, string> = {
        accept: "application/json",
        ...input.headers,
      }
      if (input.cookie) {
        // 4.0 网关只从 Cookie 读取员工会话；续期标记与浏览器会话保持一致。
        headers.cookie = `${input.cookie.name}=${input.cookie.value}`
        headers["x-huilima-session-renewal"] = "1"
      } else if (input.token) {
        headers["x-valimart-session"] = input.token
        headers["x-huilima-session-renewal"] = "1"
      }
      let body: string | URLSearchParams | undefined
      if (input.json !== undefined) {
        headers["content-type"] = "application/json"
        body = JSON.stringify(input.json)
      } else if (input.form) {
        headers["content-type"] = "application/x-www-form-urlencoded"
        body = input.form
      }
      const response = await fetch(`${origin}${path}`, {
        tls: gatewayTls(origin),
        method: input.method ?? "GET",
        headers,
        body,
        redirect: input.redirect ?? "error",
        signal: AbortSignal.timeout(input.timeoutMs ?? REQUEST_TIMEOUT_MS),
      })
      const text = response.status === 204 ? "" : await response.text()
      let parsed: unknown
      if (text && response.headers.get("content-type")?.toLowerCase().includes("json")) {
        try {
          parsed = JSON.parse(text)
        } catch {
          parsed = undefined
        }
      }
      const readSetCookie = (response.headers as { getSetCookie?: () => string[] }).getSetCookie
      const setCookie = typeof readSetCookie === "function" ? readSetCookie.call(response.headers) : []
      return {
        status: response.status,
        ok: response.ok,
        body: parsed,
        text,
        ...(setCookie.length ? { setCookie } : {}),
      }
    },
    catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
  })
}

export function replyResult(reply: Reply) {
  if (reply.status === 0) return { ok: false, status: 0, message: reply.error ?? "无法连接公司网关。" }
  const body = reply.body
  const fromBody =
    body && typeof body === "object" && "error" in body
      ? (() => {
          const error = (body as { error?: unknown }).error
          if (error && typeof error === "object" && "message" in error) {
            const message = (error as { message?: unknown }).message
            return typeof message === "string" ? message : undefined
          }
          return typeof error === "string" ? error : undefined
        })()
      : undefined
  const fromObject =
    body && typeof body === "object" && "message" in body
      ? typeof (body as { message?: unknown }).message === "string"
        ? (body as { message: string }).message
        : undefined
      : undefined
  const message = !reply.ok
    ? (fromBody ?? fromObject ?? (reply.text.trim().slice(0, 300) || `网关返回 ${reply.status}。`))
    : undefined
  return {
    ok: reply.ok,
    status: reply.status,
    ...(message ? { message } : {}),
    ...(body !== undefined ? { data: body } : {}),
  }
}

export function decodeSessionInfo(value: unknown) {
  return Option.getOrUndefined(Schema.decodeUnknownOption(SessionInfo)(value))
}

export function decodeLoginResponse(value: unknown) {
  return Option.getOrUndefined(Schema.decodeUnknownOption(LoginResponse)(value))
}

export function decodeModelCatalog(value: unknown) {
  return Option.getOrUndefined(Schema.decodeUnknownOption(ModelCatalog)(value))
}

export function decodeShareConfig(value: unknown) {
  return Option.getOrUndefined(Schema.decodeUnknownOption(ShareConfig)(value))
}

export function decodeNoticeList(value: unknown) {
  return Option.getOrUndefined(Schema.decodeUnknownOption(NoticeList)(value))
}

export function probeGateway(origin: string) {
  return Effect.gen(function* () {
    const current = yield* requestEffect(origin, "/desk/api/session", { timeoutMs: 3_000 })
    if (current.status === 200) return decodeSessionInfo(current.body) !== undefined
    if (current.status === 204 || current.status === 401) return true
    if (current.status !== 404 && current.status !== 405) return false
    // 4.0 网关没有 /desk/api/session；/desk/session 在两代网关都存在，仅用于确认网关可达。
    const legacy = yield* requestEffect(origin, "/desk/session", { timeoutMs: 3_000 })
    return legacy.status === 204 || legacy.status === 401
  }).pipe(Effect.catch(() => Effect.succeed(false)))
}

export async function discoverMulticast(publicKeyFile: string): Promise<string | undefined> {
  let publicKey: ReturnType<typeof createPublicKey>
  try {
    publicKey = createPublicKey(await readFile(publicKeyFile, "utf8"))
  } catch {
    return
  }
  return new Promise((resolve) => {
    const nonce = randomBytes(24).toString("base64url")
    const socket = dgram.createSocket({ type: "udp4", reuseAddr: true })
    let settled = false
    const finish = (origin?: string) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.close()
      resolve(origin)
    }
    const timer = setTimeout(() => finish(), DISCOVERY_TIMEOUT_MS)
    socket.on("error", () => finish())
    socket.on("message", (message) => {
      if (message.byteLength > 1024) return
      let value: unknown
      try {
        value = JSON.parse(message.toString("utf8"))
      } catch {
        return
      }
      if (!Array.isArray(value) || value.length !== 4) return
      if (value[0] !== DISCOVERY_MAGIC || value[1] !== nonce) return
      if (typeof value[2] !== "string" || typeof value[3] !== "string") return
      const origin = normalizeOrigin(value[2])
      if (!origin || !origin.startsWith("https://")) return
      let signature: Buffer
      try {
        signature = Buffer.from(value[3], "base64url")
      } catch {
        return
      }
      const signed = Buffer.from(JSON.stringify([DISCOVERY_MAGIC, nonce, value[2]]), "utf8")
      if (!verify(null, signed, publicKey, signature)) return
      // 签名已证明报文由持有网关私钥的一方发出；不再按来源 IP 与主机名比对，
      // 因为网关可能通过域名、反向代理或多网卡应答，按 IP 过滤会误丢弃合法网关。
      finish(origin)
    })
    socket.bind(0, () => {
      socket.setMulticastTTL(1)
      const payload = Buffer.from(JSON.stringify([DISCOVERY_MAGIC, nonce]), "utf8")
      socket.send(payload, DISCOVERY_PORT, DISCOVERY_GROUP, (error) => {
        if (error) finish()
      })
    })
  })
}
