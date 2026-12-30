export * as ValimartPlugin from "./index.js"

import { ToolFailure } from "@opencode/ai/effect"
import { define, type Context } from "@opencode/plugin/effect/plugin"
import { AbsolutePath } from "@opencode/schema/schema"
import { Integration } from "@opencode/schema/integration"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { Skill } from "@opencode/schema/skill"
import { Valimart } from "@opencode/schema/valimart"
import { WebSearch } from "@opencode/schema/websearch"
import { Effect, Option, Schema } from "effect"
import { Credential } from "../../credential.js"
import { LegacyImport } from "../../database/legacy-import.js"
import { Variant } from "../../variant.js"
import {
  LOCAL_GATEWAY,
  decodeLoginResponse,
  decodeModelCatalog,
  decodeNoticeList,
  decodeSessionInfo,
  decodeShareConfig,
  discoverMulticast,
  legacyCookieName,
  normalizeOrigin,
  parseLegacySessionCookie,
  probeGateway,
  requestEffect,
  replyResult,
  type GatewayEmployee,
  type ModelEntry,
  type Reply,
  type RequestInput,
} from "./client.js"
import { Gateway, type SessionMode } from "./gateway.js"
import { embeddedOrigin } from "@opencode/util/valimart-gateway"
import { attachAutomaticMemory } from "./memory.js"

const PROVIDER_ID = "valimart"
const INTEGRATION_ID = Integration.ID.make("valimart.harness")
const ORIGIN_KEY = "valimart.gateway-origin"
const CHAT_PROTOCOLS = new Set(["chat-completions", "responses", "messages"])
// 个人端点未单独配置思考档位，注册时统一补齐默认档位，让模型可以直接切换思考强度。
const PERSONAL_REASONING_LEVELS = ["none", "low", "medium", "high", "xhigh", "max"] as const
const PROVIDER_PACKAGE = "@opencode/ai/providers/openai-compatible"
const RESPONSES_PACKAGE = "@opencode/ai/providers/openai-compatible/responses"
const SOCKET_PACKAGE = "@opencode/ai/providers/openai/responses"
const MESSAGES_PACKAGE = "@opencode/ai/providers/anthropic-compatible"
const IMAGES_PACKAGE = "@opencode/ai/providers/openai-compatible/images"
const VALIMART_SEARCH_ID = WebSearch.ID.make("valimart")
const adminOrigin = () =>
  normalizeOrigin(process.env.VALIMART_GATEWAY_ORIGIN ?? process.env.HUILIMA_GATEWAY_ORIGIN ?? "")

const Employee = Schema.Struct({
  employeeId: Schema.String,
  displayName: Schema.String,
  roleId: Schema.String,
  writableScopes: Schema.Array(Schema.String),
})

const decodeEmployee = (value: unknown) => Option.getOrUndefined(Schema.decodeUnknownOption(Employee)(value))

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))

// 4.0 网关的绑定入口只返回 HTML 页面（列表、详情、操作已是 JSON）；按已知页面标记映射为 5.0 的 JSON 结果。
function legacyTaskBinding(html: string) {
  if (html.includes('action="/desk/tasks/binding"')) return { kind: "binding", canBind: true }
  if (html.includes("禅道账号映射")) {
    return { kind: "binding", canBind: false, message: "请联系管理员配置禅道账号映射。" }
  }
  if (html.includes("未启用")) return { kind: "disabled", connected: true }
  return { kind: "disabled", connected: false }
}

function modelInfo(providerID: Provider.ID, entry: ModelEntry): Model.Info {
  const image = entry.protocol === "images"
  const packageName = image
    ? IMAGES_PACKAGE
    : entry.protocol === "responses"
      ? entry.supportsWebSocket ? SOCKET_PACKAGE : RESPONSES_PACKAGE
      : entry.protocol === "messages"
        ? MESSAGES_PACKAGE
        : PROVIDER_PACKAGE
  const base: Model.Info = {
    id: Model.ID.make(entry.id),
    modelID: Model.ID.make(entry.id),
    providerID,
    // OpenCode 只有显式声明 type=image 才会把模型排除出会话聊天列表并供生图工具检索。
    ...(image ? { type: "image" as const } : {}),
    name: entry.name || entry.id,
    package: packageName,
    ...(packageName === SOCKET_PACKAGE && { headers: { "x-valimart-model": encodeURIComponent(entry.id) } }),
    capabilities: image
      ? { tools: false, input: ["text"], output: ["image"] }
      : {
          tools: true,
          input: ["text", ...(entry.supportsImage ? ["image"] : [])],
          output: ["text"],
        },
    variants: [],
    time: { released: 0 },
    cost: [],
    status: "active",
    enabled: true,
    limit: image
      ? { context: entry.contextWindow ?? 0, output: entry.maxOutputTokens ?? 0 }
      : {
          context: entry.contextWindow ?? 200_000,
          output: entry.maxOutputTokens ?? 32_000,
        },
  }
  const levels = (entry.reasoningLevels ?? []).filter((level) => level && level !== "default")
  const variants = levels.length ? Variant.resolve(base, [{ type: "effort", values: levels }]) : []
  const defaultVariant =
    entry.defaultReasoningLevel && variants.some((variant) => variant.id === entry.defaultReasoningLevel)
      ? Model.VariantID.make(entry.defaultReasoningLevel)
      : undefined
  return {
    ...base,
    variants,
    ...(defaultVariant ? { experimental: { defaultVariant } } : {}),
  }
}

export const Plugin = define({
  id: "valimart.harness",
  effect: Effect.fn("ValimartPlugin")(function* (ctx: Context) {
    const credentials = yield* Credential.Service
    const gateway = yield* Gateway.Service
    const legacy = yield* LegacyImport.Service
    const state = gateway.state
    const connection = gateway.connection
    const storage = ctx.storage
    const addedSkills = new Set<string>()
    const addedMcp = new Set<string>()

    const snapshot = (): Valimart.Status => ({
      phase: state.phase,
      ...(state.origin ? { gatewayOrigin: state.origin } : {}),
      ...(state.originSource ? { originSource: state.originSource } : {}),
      ...(state.employee ? { employee: state.employee } : {}),
      ...(state.expiresAt !== undefined ? { expiresAt: state.expiresAt } : {}),
      gatewayHealth: state.gatewayHealth,
      gatewayReachable: state.gatewayReachable,
      modelCount: state.models.length,
      ...(state.defaultModel ? { defaultModel: state.defaultModel } : {}),
      noticeCount: state.notices.length,
      ...(state.lastError ? { lastError: state.lastError } : {}),
    })

    const publish = () => gateway.publish("changed")
    const publishNotices = () => gateway.publish("notices")

    const storedCredentials = () => credentials.list(INTEGRATION_ID)

    const removeCredentials = Effect.fn("ValimartPlugin.removeCredentials")(function* () {
      const entries = yield* storedCredentials()
      for (const entry of entries) yield* credentials.remove(entry.id)
    })

    const sessionInput = (input: Omit<RequestInput, "token">): RequestInput => {
      if (!state.token) return input
      if (state.authMode === "cookie" && state.origin) {
        const method = input.method ?? "GET"
        return {
          ...input,
          // 4.0 网关的 Cookie 会话仍执行 Origin 校验，原生客户端需显式带上网关源。
          headers: {
            ...(method === "GET" ? {} : { origin: state.origin }),
            ...input.headers,
          },
          cookie: { name: state.cookieName ?? legacyCookieName(state.origin), value: state.token },
        }
      }
      return { ...input, token: state.token }
    }

    const request = (path: string, input: Omit<RequestInput, "token"> = {}) =>
      state.origin
        ? requestEffect(state.origin, path, sessionInput(input)).pipe(
            Effect.catch((error) =>
              Effect.succeed<Reply>({ status: 0, ok: false, text: "", error: errorMessage(error) }),
            ),
          )
        : Effect.succeed<Reply>({ status: 0, ok: false, text: "", error: "尚未连接公司网关。" })

    const endSession = (
      origin: string,
      token: string,
      mode: SessionMode | undefined,
      cookieName: string | undefined,
    ) =>
      mode === "cookie"
        ? requestEffect(origin, "/desk/logout", {
            method: "POST",
            cookie: { name: cookieName ?? legacyCookieName(origin), value: token },
            headers: { origin },
            redirect: "manual",
          }).pipe(Effect.catch(() => Effect.void))
        : requestEffect(origin, "/desk/api/session", { method: "DELETE", token }).pipe(Effect.catch(() => Effect.void))

    const reloadProjections = () => gateway.publish("session")
    let memoryGeneration = 0

    const dropSession = Effect.fn("ValimartPlugin.dropSession")(function* () {
      memoryGeneration++
      yield* removeCredentials()
      state.token = undefined
      state.authMode = undefined
      state.cookieName = undefined
      state.employee = undefined
      state.expiresAt = undefined
      state.models = []
      state.defaultModel = undefined
      state.notices = []
      state.shareConfig = undefined
      state.gatewayHealth = "unknown"
      state.phase = state.origin ? "signed-out" : "needs-origin"
      yield* reloadProjections()
      yield* publish()
    })

    const refreshCatalog = Effect.fn("ValimartPlugin.refreshCatalog")(function* () {
      if (!state.token || !state.origin) return
      // 目录必须包含 images 协议模型，否则宿主生图工具找不到公司生图模型；
      // 会话模型选择器和默认模型仍只允许聊天协议，避免生图模型污染聊天目录。
      const reply = yield* request("/desk/model-api/v1/models")
      state.gatewayReachable = reply.status !== 0
      if (reply.status === 401) {
        yield* dropSession()
        return
      }
      if (!reply.ok) {
        state.gatewayHealth = "degraded"
        state.lastError = replyResult(reply).message
        yield* publish()
        return
      }
      const catalog = decodeModelCatalog(reply.body)
      if (!catalog) {
        state.gatewayHealth = "degraded"
        state.lastError = "网关返回了无法识别的模型目录。"
        yield* publish()
        return
      }
      state.models = catalog.data.filter((model) => CHAT_PROTOCOLS.has(model.protocol) || model.protocol === "images")
      state.defaultModel =
        catalog.default &&
        state.models.some((model) => model.id === catalog.default && CHAT_PROTOCOLS.has(model.protocol))
          ? catalog.default
          : undefined
      // 桌面端没有历史选择时使用目录首项，保持其与服务端默认聊天模型一致。
      if (state.defaultModel && state.models[0]?.id !== state.defaultModel) {
        state.models = state.models.toSorted(
          (a, b) => Number(b.id === state.defaultModel) - Number(a.id === state.defaultModel),
        )
      }
      state.gatewayHealth = catalog.status
      state.lastError = undefined
      yield* gateway.publish("models")
      yield* publish()
    })

    const refreshShare = Effect.fn("ValimartPlugin.refreshShare")(function* () {
      if (!state.token || !state.origin) return
      const reply = yield* request("/desk/share-config")
      if (reply.status === 401) return yield* dropSession()
      if (!reply.ok) return
      const config = decodeShareConfig(reply.body)
      if (!config) return
      state.shareConfig = config
      yield* gateway.publish("share")
    })

    const refreshNotices = Effect.fn("ValimartPlugin.refreshNotices")(function* () {
      if (!state.token || !state.origin) return
      const reply = yield* request("/desk/notices")
      if (reply.status === 401) return yield* dropSession()
      if (!reply.ok) return
      const decoded = decodeNoticeList(reply.body)
      if (!decoded) return
      const previous = state.notices.map((item) => item.id).join(",")
      state.notices = decoded.items
      if (previous !== state.notices.map((item) => item.id).join(",")) {
        yield* publishNotices()
        yield* publish()
      }
    })

    const refreshSession = Effect.fn("ValimartPlugin.refreshSession")(function* () {
      if (!state.token || !state.origin) return
      if (state.authMode === "cookie") {
        // 4.0 网关没有 /desk/api/session，使用同源 Cookie 读取员工身份；过期时 401 走统一清理。
        const reply = yield* request("/desk/me")
        state.gatewayReachable = reply.status !== 0
        if (reply.status === 401) return yield* dropSession()
        if (!reply.ok) {
          state.gatewayHealth = "degraded"
          state.lastError = replyResult(reply).message
          yield* publish()
          return
        }
        const employee = decodeEmployee(reply.body)
        if (!employee) {
          state.gatewayHealth = "degraded"
          state.lastError = "网关返回了无法识别的员工信息。"
          yield* publish()
          return
        }
        state.employee = employee
        state.phase = "ready"
        state.lastError = undefined
        yield* publish()
        return
      }
      const reply = yield* request("/desk/api/session")
      state.gatewayReachable = reply.status !== 0
      if (reply.status === 401) return yield* dropSession()
      if (!reply.ok) {
        state.gatewayHealth = "degraded"
        state.lastError = replyResult(reply).message
        yield* publish()
        return
      }
      const session = decodeSessionInfo(reply.body)
      if (!session) return
      state.employee = session.employee
      state.expiresAt = session.expiresAt ?? undefined
      state.phase = "ready"
      state.lastError = undefined
      yield* publish()
    })

    const resolveOrigin = Effect.fn("ValimartPlugin.resolveOrigin")(function* () {
      const configured = adminOrigin()
      const stored = configured ? undefined : yield* storage.get(ORIGIN_KEY)
      const manual = typeof stored === "string" ? normalizeOrigin(stored) : undefined
      // 部署默认值只能补充空配置。连接失败后保留地址供重试，不悄悄切换到其他主机。
      const target =
        configured ?? manual ?? normalizeOrigin(process.env.VALIMART_DEFAULT_GATEWAY_ORIGIN || embeddedOrigin)
      if (target) {
        const reachable = yield* probeGateway(target)
        state.gatewayReachable = reachable
        state.origin = target
        state.originSource = configured ? "environment" : manual ? "manual" : "default"
        state.gatewayHealth = reachable ? "unknown" : "degraded"
        if (!reachable) {
          state.lastError = configured
            ? "管理员配置的公司网关当前无法连接。"
            : manual
              ? "已保存的公司网关当前无法连接。请检查网络后重试，或重新填写网关地址。"
              : "默认公司网关当前无法连接。请重试或填写其他网关地址。"
        }
        return
      }
      if (yield* probeGateway(LOCAL_GATEWAY)) {
        state.gatewayReachable = true
        state.origin = LOCAL_GATEWAY
        state.originSource = "local"
        state.gatewayHealth = "unknown"
        return
      }
      const publicKeyFile =
        process.env.VALIMART_GATEWAY_DISCOVERY_PUBLIC_KEY_FILE ?? process.env.HUILIMA_GATEWAY_DISCOVERY_PUBLIC_KEY_FILE
      if (publicKeyFile) {
        const discovered = yield* Effect.tryPromise({
          try: () => discoverMulticast(publicKeyFile),
          catch: (error) => (error instanceof Error ? error : new Error(String(error))),
        }).pipe(Effect.catch(() => Effect.succeed(undefined)))
        if (discovered) {
          state.gatewayReachable = true
          state.origin = discovered
          state.originSource = "discovery"
          state.gatewayHealth = "unknown"
          return
        }
      }
      state.origin = undefined
      state.gatewayReachable = false
      state.originSource = undefined
      state.phase = "needs-origin"
      state.lastError = "未找到公司网关。请填写网关地址，或确认本机网关已启动。"
    })

    const boot = Effect.fn("ValimartPlugin.boot")(function* () {
      state.phase = "discovering"
      yield* publish()
      yield* resolveOrigin()
      if (!state.origin) {
        yield* publish()
        return
      }
      const entries = yield* storedCredentials()
      const stored = entries.at(-1)
      if (stored?.value.type === "key") {
        const metadata = stored.value.metadata
        const origin = typeof metadata?.origin === "string" ? normalizeOrigin(metadata.origin) : undefined
        if (origin === state.origin) {
          state.token = stored.value.key
          state.authMode = metadata?.authMode === "cookie" ? "cookie" : "token"
          state.cookieName = typeof metadata?.cookieName === "string" ? metadata.cookieName : undefined
          state.expiresAt = typeof metadata?.expiresAt === "number" ? metadata.expiresAt : undefined
          const employee = decodeEmployee(metadata?.employee)
          if (employee) state.employee = employee
        }
      }
      if (!state.token) {
        state.phase = "signed-out"
        yield* publish()
        return
      }
      state.phase = "ready"
      yield* refreshSession()
      if (state.phase === "ready") {
        yield* refreshCatalog()
        yield* refreshShare()
        yield* refreshNotices()
      }
      yield* publish()
    })

    type LoginOutcome =
      | {
          readonly ok: true
          readonly token: string
          readonly expiresAt?: number
          readonly employee: GatewayEmployee
          readonly mode: SessionMode
          readonly cookieName?: string
        }
      | { readonly ok: false; readonly message: string; readonly unreachable?: boolean }

    const loginWithToken = (origin: string, account: string, password: string) =>
      requestEffect(origin, "/desk/api/session", {
        method: "POST",
        json: { account, password: password },
        // 4.0 网关在路由前统一校验 POST Origin；带同源头才能拿到 404 并回退到表单登录。
        headers: { origin },
      }).pipe(
        Effect.map((reply): LoginOutcome | "legacy" => {
          // 5.0 网关提供 JSON 会话 API；4.0 网关缺少该路由时回退到表单登录。
          if (reply.status === 404 || reply.status === 405) return "legacy"
          if (!reply.ok) return { ok: false, message: replyResult(reply).message ?? `网关返回 ${reply.status}。` }
          const session = decodeLoginResponse(reply.body)
          if (!session) return { ok: false, message: "网关返回了无法识别的登录结果。" }
          return {
            ok: true,
            token: session.token,
            ...(session.expiresAt !== null ? { expiresAt: session.expiresAt } : {}),
            employee: session.employee,
            mode: "token",
          }
        }),
        Effect.catch(() =>
          Effect.succeed<LoginOutcome>({ ok: false, unreachable: true, message: "无法连接公司网关。" }),
        ),
      )

    const loginWithCookie = (origin: string, account: string, password: string): Effect.Effect<LoginOutcome> =>
      Effect.gen(function* () {
        const reply = yield* requestEffect(origin, "/desk/login", {
          method: "POST",
          form: new URLSearchParams({ account, password }),
          headers: { origin, accept: "text/html" },
          redirect: "manual",
        }).pipe(
          Effect.catch((error) =>
            Effect.succeed<Reply>({ status: 0, ok: false, text: "", error: errorMessage(error) }),
          ),
        )
        if (reply.status === 401) return { ok: false as const, message: "账号或密码不正确。" }
        if (reply.status === 429) return { ok: false as const, message: "请稍后再试" }
        if (reply.status === 0) return { ok: false as const, unreachable: true, message: "无法连接公司网关。" }
        if (reply.status !== 303 && reply.status !== 302 && reply.status !== 301) {
          return { ok: false as const, message: replyResult(reply).message ?? `网关返回 ${reply.status}。` }
        }
        const cookie = parseLegacySessionCookie(origin, reply.setCookie)
        if (!cookie) return { ok: false as const, message: "网关未返回有效的员工会话。" }
        const me = yield* requestEffect(origin, "/desk/me", {
          cookie: { name: cookie.name, value: cookie.value },
        }).pipe(
          Effect.catch((error) =>
            Effect.succeed<Reply>({ status: 0, ok: false, text: "", error: errorMessage(error) }),
          ),
        )
        if (!me.ok) return { ok: false as const, message: replyResult(me).message ?? "无法读取员工身份。" }
        const employee = decodeEmployee(me.body)
        if (!employee) return { ok: false as const, message: "网关返回了无法识别的员工身份。" }
        return {
          ok: true as const,
          token: cookie.value,
          ...(cookie.expiresAt !== undefined ? { expiresAt: cookie.expiresAt } : {}),
          employee,
          mode: "cookie" as const,
          cookieName: cookie.name,
        }
      })

    const login = Effect.fn("ValimartPlugin.login")(function* (
      account: string,
      password: string,
      expectedOrigin?: string,
    ) {
      // 另一窗口可能已切换网关，必须在同一连接锁内核对表单确认的地址再发送凭据。
      if (expectedOrigin !== undefined && expectedOrigin !== state.origin) {
        return { ...snapshot(), lastError: "公司网关已变更，请确认地址后重新登录。" }
      }
      if (!state.origin) {
        state.lastError = "请先连接公司网关。"
        yield* publish()
        return snapshot()
      }
      const origin = state.origin
      const previous = state.token
        ? { token: state.token, mode: state.authMode, cookieName: state.cookieName }
        : undefined
      const attempt = yield* loginWithToken(origin, account, password)
      const outcome = attempt === "legacy" ? yield* loginWithCookie(origin, account, password) : attempt
      if (!outcome.ok) {
        state.phase = "signed-out"
        // 仅网络连接失败才允许登录页改址，密码错误仍留在当前网关。
        state.gatewayHealth = outcome.unreachable ? "degraded" : "unknown"
        state.gatewayReachable = !outcome.unreachable
        state.lastError = outcome.message
        yield* publish()
        return snapshot()
      }
      state.gatewayReachable = true
      if (previous) yield* endSession(origin, previous.token, previous.mode, previous.cookieName)
      yield* removeCredentials()
      yield* credentials.create({
        integrationID: INTEGRATION_ID,
        label: `${outcome.employee.displayName} · ${origin}`,
        value: Credential.Key.make({
          type: "key",
          key: outcome.token,
          metadata: {
            origin,
            expiresAt: outcome.expiresAt ?? null,
            employee: outcome.employee,
            ...(outcome.mode === "cookie" ? { authMode: "cookie", cookieName: outcome.cookieName } : {}),
          },
        }),
      })
      state.models = []
      state.defaultModel = undefined
      state.shareConfig = undefined
      state.notices = []
      memoryGeneration++
      state.token = outcome.token
      state.authMode = outcome.mode
      state.cookieName = outcome.cookieName
      state.employee = outcome.employee
      state.expiresAt = outcome.expiresAt
      state.phase = "ready"
      state.gatewayHealth = "unknown"
      state.lastError = undefined
      yield* reloadProjections()
      yield* publish()
      yield* refreshCatalog()
      yield* refreshShare()
      yield* refreshNotices()
      return snapshot()
    })

    const logout = Effect.fn("ValimartPlugin.logout")(function* () {
      if (state.origin && state.token) yield* endSession(state.origin, state.token, state.authMode, state.cookieName)
      yield* dropSession()
      return snapshot()
    })

    const configure = Effect.fn("ValimartPlugin.configure")(function* (input: string) {
      if (adminOrigin()) {
        return { ...snapshot(), lastError: "网关地址已由管理员固定，请联系管理员修改。" }
      }
      const origin = normalizeOrigin(input)
      if (!origin) {
        return { ...snapshot(), lastError: "请只填写 HTTP 或 HTTPS 地址和端口，去掉账号、路径、查询参数和片段。" }
      }
      if (!(yield* probeGateway(origin))) {
        return { ...snapshot(), lastError: "无法验证公司网关，地址未保存。请检查协议、主机、端口和网络连接。" }
      }
      yield* storage.set(ORIGIN_KEY, origin)
      if (state.origin !== origin) {
        if (state.token) yield* dropSession()
        state.phase = "signed-out"
      }
      state.origin = origin
      state.originSource = "manual"
      state.gatewayReachable = true
      if (!state.token) state.gatewayHealth = "unknown"
      state.lastError = undefined
      yield* publish()
      return snapshot()
    })

    const discover = Effect.fn("ValimartPlugin.discover")(function* () {
      // 已登录时重新检测同一网关不应触发客户端清空员工数据和未提交的输入。
      if (!state.token) state.phase = "discovering"
      state.lastError = undefined
      yield* publish()
      const previous = state.origin
      yield* resolveOrigin()
      if (previous !== state.origin && state.token) yield* dropSession()
      if (state.origin && !state.token) state.phase = "signed-out"
      if (state.origin && state.token) yield* refreshSession()
      yield* publish()
      return snapshot()
    })

    const withSession = (run: Effect.Effect<Valimart.GatewayResult, never>) =>
      state.token && state.origin
        ? run.pipe(Effect.catch((error) => Effect.succeed({ ok: false, status: 0, message: errorMessage(error) })))
        : Effect.succeed({ ok: false, status: 401, message: "请先登录公司网关。" })

    const callMemory = (scope: string, query: string) =>
      withSession(
        Effect.gen(function* () {
          const params = new URLSearchParams({ scope })
          if (query.trim()) params.set("query", query.trim())
          // 网关记忆检索允许冷启动和索引刷新，客户端预算略高于网关上限以接收明确结果。
          const reply = yield* request(`/desk/memory?${params}`, { timeoutMs: 48_000 })
          return replyResult(reply)
        }),
      )

    const remember = (scope: string, text: string) =>
      withSession(
        Effect.gen(function* () {
          const form = new URLSearchParams({ scope, text })
          const reply = yield* request("/desk/memory/note", { method: "POST", form })
          if (reply.status === 401) yield* dropSession()
          return replyResult(reply)
        }),
      )

    const automaticMemory = (operation: "status" | "recall" | "turn" | "seal", payload?: Record<string, unknown>) =>
      withSession(
        Effect.gen(function* () {
          const reply = yield* request(`/desk/memory/automatic/${operation}`, {
            method: operation === "status" ? "GET" : "POST",
            ...(payload ? { json: payload } : {}),
            headers: state.origin ? { origin: state.origin } : undefined,
          })
          if (reply.status === 401) yield* dropSession()
          return replyResult(reply)
        }),
      )

    const taskCall = (
      path: string,
      init?: { method?: "GET" | "POST"; json?: Record<string, string | number>; form?: URLSearchParams },
    ) =>
      withSession(
        Effect.gen(function* () {
          const reply = yield* request(path, {
            ...init,
            headers: { accept: "application/json" },
          })
          if (reply.status === 401) yield* dropSession()
          return replyResult(reply)
        }),
      )

    const share = () =>
      withSession(
        Effect.gen(function* () {
          yield* refreshShare()
          const reply = yield* request("/desk/share-config")
          return replyResult(reply)
        }),
      )

    const usage = (range: string) =>
      withSession(
        Effect.gen(function* () {
          const reply = yield* request(`/desk/api/usage?range=${encodeURIComponent(range)}`)
          if (reply.status === 401) yield* dropSession()
          // 旧版网关只提供管理员报表。缺少员工接口与账本读取失败的处理方式不同。
          if (reply.status === 404 || reply.status === 405)
            return { ok: true, status: 200, data: { state: "unavailable", reason: "unsupported" } }
          return replyResult(reply)
        }),
      )

    const noticeAck = (id: number) =>
      withSession(
        Effect.gen(function* () {
          const reply = yield* request("/desk/notices/ack", {
            method: "POST",
            form: new URLSearchParams({ id: String(id) }),
          })
          if (reply.status === 401) yield* dropSession()
          if (reply.ok) yield* refreshNotices()
          return replyResult(reply)
        }),
      )

    yield* attachAutomaticMemory({
      ctx,
      request,
      owner: () =>
        state.token && state.origin && state.employee
          ? JSON.stringify([memoryGeneration, state.origin, state.employee.employeeId])
          : undefined,
      dropSession,
    })

    const rpc = yield* ctx.rpc
      .register(Valimart.Definition, {
        endpoints: gateway.endpoints.request,
        legacySessions: (input) => legacy.request(input),
        status: () => Effect.sync(snapshot),
        configure: (input) => connection.withPermit(configure(input.origin)),
        discover: () => connection.withPermit(discover()),
        login: (input) => connection.withPermit(login(input.account, input.password, input.expectedOrigin)),
        logout: () => connection.withPermit(logout()),
        models: () =>
          Effect.gen(function* () {
            yield* connection.withPermit(refreshCatalog())
            return {
              ok: Boolean(state.token),
              status: state.token ? 200 : 401,
              ...(state.lastError ? { message: state.lastError } : {}),
              data: {
                models: state.models,
                default: state.defaultModel ?? null,
                health: state.gatewayHealth,
              },
            }
          }),
        memory: (input) => callMemory(input.scope, input.query ?? ""),
        memoryNote: (input) => remember(input.scope, input.text),
        memoryStatus: () => automaticMemory("status"),
        memoryRecall: (input) => automaticMemory("recall", input.payload),
        memoryTurn: (input) => automaticMemory("turn", input.payload),
        memorySeal: (input) => automaticMemory("seal", input.payload),
        tasks: (input) => taskCall(`/desk/tasks?page=${input.page ?? 1}`),
        task: (input) => taskCall(`/desk/tasks/${input.id}`),
        taskAction: (input) =>
          taskCall(`/desk/tasks/${input.id}/${input.action}`, { method: "POST", json: input.fields }),
        taskNative: (input) => taskCall(input.id ? `/desk/tasks/${input.id}/native` : "/desk/tasks/native"),
        taskBinding: () =>
          withSession(
            Effect.gen(function* () {
              const reply = yield* request("/desk/tasks/binding", { headers: { accept: "application/json" } })
              if (reply.status === 401) yield* dropSession()
              if (reply.ok && reply.body === undefined && reply.text.includes("<")) {
                return { ok: true, status: 200, data: legacyTaskBinding(reply.text) }
              }
              return replyResult(reply)
            }),
          ),
        taskBind: (input) =>
          taskCall("/desk/tasks/binding", {
            method: "POST",
            json: { account: input.account, password: input.password },
          }),
        notices: () =>
          Effect.gen(function* () {
            yield* refreshNotices()
            return {
              ok: Boolean(state.token),
              status: state.token ? 200 : 401,
              data: { items: state.notices },
            }
          }),
        noticeAck: (input) => noticeAck(input.id),
        shareConfig: () => share(),
        usage: (input) => usage(input.range ?? "30d"),
      })
      .pipe(Effect.orDie)

    yield* gateway.subscribe((event) => {
      if (event === "changed") return rpc.events.emit("changed", snapshot())
      if (event === "notices") return rpc.events.emit("notices", { items: state.notices })
      return Effect.gen(function* () {
        if (event !== "share") {
          yield* ctx.provider.reload()
          yield* ctx.model.reload()
        }
        if (event !== "models") {
          yield* ctx.skill.reload()
          yield* ctx.mcp.reload()
        }
        if (event === "session") {
          yield* ctx.websearch.reload()
          yield* ctx.tool.reload()
        }
      })
    })

    yield* ctx.provider.transform((providers) => {
      // 只从两类受管快照创建目录，项目别名和上游默认项不能覆盖已保存的地址或凭据。
      for (const record of providers.list()) providers.remove(record.provider.id)
      if (state.token && state.origin && state.models.length > 0) {
        const providerID = Provider.ID.make(PROVIDER_ID)
        const sessionHeaders: Record<string, string> =
          state.authMode === "cookie"
            ? {
                Cookie: `${state.cookieName ?? legacyCookieName(state.origin)}=${state.token}`,
                // 4.0 模型 API 对非目录请求同样校验 Origin，原生 Provider 必须显式携带网关源。
                Origin: state.origin,
              }
            : { "x-valimart-session": state.token }
        providers.add({
          info: {
            id: providerID,
            name: "Valimart Harness",
            activation: "enabled",
            package: PROVIDER_PACKAGE,
            headers: sessionHeaders,
            settings: {
              baseURL: `${state.origin}/desk/model-api/v1`,
              ...(state.models.some((entry) => entry.protocol === "responses" && entry.supportsWebSocket) && {
                transport: "websocket" as const,
              }),
              provider: PROVIDER_ID,
              apiKey: state.token,
              headers: sessionHeaders,
            },
          },
          models: state.models.map((entry) => modelInfo(providerID, entry)),
        })
      }
      for (const { endpoint, key, baseURL } of gateway.endpoints.records()) {
        const providerID = Provider.ID.make(endpoint.id)
        providers.add({
          info: {
            id: providerID,
            name: endpoint.name,
            activation: "enabled",
            package: PROVIDER_PACKAGE,
            settings: { baseURL, provider: providerID, apiKey: key || false },
          },
          models: endpoint.models.map((id) =>
            modelInfo(providerID, {
              id,
              name: id,
              protocol: endpoint.protocol,
              protocols: [endpoint.protocol],
              supportsImage: endpoint.imageModels?.includes(id) === true,
              reasoningLevels: PERSONAL_REASONING_LEVELS,
            }),
          ),
        })
      }
    })

    yield* ctx.model.transform((models) => {
      for (const model of models.list()) {
        const source = models.provider.get(model.providerID)?.models.get(model.id)
        models.remove(model.providerID, model.id)
        if (source) models.update(model.providerID, model.id, (draft) => Object.assign(draft, structuredClone(source)))
      }
      if (state.defaultModel && models.provider.get(PROVIDER_ID)?.models.has(state.defaultModel))
        models.default.set(PROVIDER_ID, state.defaultModel)
    })

    // 公司模式下网页搜索统一走网关 AnySearch；退出登录后移除该提供方，
    // 让宿主回到本地已配置的搜索提供方，而不是继续持有失效会话。
    yield* ctx.websearch.transform((editor) => {
      if (!state.token || !state.origin) return
      editor.add({
        id: VALIMART_SEARCH_ID,
        name: "Valimart AnySearch",
        execute: (input) =>
          Effect.gen(function* () {
            const reply = yield* request("/desk/tool-api/v1/search", {
              method: "POST",
              json: { query: input.query },
            })
            if (reply.status === 401) yield* dropSession()
            if (!reply.ok) {
              return yield* Effect.fail(new Error(replyResult(reply).message ?? "公司网页搜索暂不可用。"))
            }
            const body =
              reply.body && typeof reply.body === "object" ? (reply.body as { results?: unknown }) : undefined
            const rows = Array.isArray(body?.results) ? body.results : []
            const results: WebSearch.Result[] = []
            for (const row of rows) {
              if (!row || typeof row !== "object") continue
              const item = row as { url?: unknown; title?: unknown; description?: unknown }
              if (typeof item.url !== "string" || !/^https?:\/\//i.test(item.url)) continue
              results.push({
                url: item.url,
                ...(typeof item.title === "string" && item.title ? { title: item.title } : {}),
                ...(typeof item.description === "string" && item.description ? { content: item.description } : {}),
                time: {},
              })
            }
            return results
          }),
      })
    })

    yield* ctx.skill.transform((editor) => {
      const desired = state.shareConfig?.skills ?? []
      const desiredIDs = new Set(desired.map((item) => `valimart:${item.name}`))
      for (const id of [...addedSkills]) {
        if (desiredIDs.has(id)) continue
        editor.remove(id)
        addedSkills.delete(id)
      }
      for (const item of desired) {
        const id = `valimart:${item.name}`
        if (editor.get(id)) continue
        const localCollision = editor
          .list()
          .some((skill) => skill.id !== id && skill.name.toLowerCase() === item.name.toLowerCase())
        if (localCollision) continue
        editor.add(
          Skill.Info.make({
            id: Skill.ID.make(id),
            name: Skill.Name.make(item.name),
            description: "公司共享技能（由 Valimart Harness 网关下发）",
            path: AbsolutePath.make(`skill://valimart/${item.name}/SKILL.md`),
            content: item.content,
          }),
        )
        addedSkills.add(id)
      }
    })

    yield* ctx.mcp.transform((editor) => {
      const desired = state.shareConfig?.mcpServers ?? []
      const desiredNames = new Set(desired.map((item) => item.name))
      for (const name of [...addedMcp]) {
        if (desiredNames.has(name)) continue
        editor.remove(name)
        addedMcp.delete(name)
      }
      for (const item of desired) {
        const current = editor.get(item.name)
        if (current && !addedMcp.has(item.name)) continue
        editor.set(item.name, {
          type: "remote",
          url: item.url,
          // 旧网关可能省略请求头。显式传 undefined 会触发 MCP 校验失败并停用整个工作台插件。
          ...(item.headers === undefined ? {} : { headers: item.headers }),
          protocol: item.type === "sse" ? "legacy" : "auto",
        })
        addedMcp.add(item.name)
      }
    })

    // FastSH 是可选的本地 MCP 服务：只有显式配置可执行文件路径时才注册，
    // 避免在未安装 FastSH 的机器上产生无意义的 MCP 启动失败。
    const fastshPath = process.env.VALIMART_FASTSH_PATH?.trim()
    if (fastshPath) {
      yield* ctx.mcp.transform((editor) => {
        if (editor.get("fastsh")) return
        editor.set("fastsh", {
          type: "local",
          command: [fastshPath, "mcp"],
          codemode: false,
          timeout: { startup: 15000, catalog: 15000, execution: 600000 },
        })
      })
    }

    const toolResult = (result: Valimart.GatewayResult) =>
      result.ok
        ? Effect.succeed({
            content: JSON.stringify(result.data ?? result),
            metadata: { status: result.status },
          })
        : Effect.fail(new ToolFailure({ message: result.message ?? "公司网关请求失败。" }))

    yield* ctx.session.hook("context", (event) =>
      Effect.sync(() => {
        if (!state.token) return
        event.system.push({
          type: "text",
          text: "禅道任务只通过 Valimart 网关操作。完成已授权的任务并验证后，先用 valimart_zentao_task 读取最新表单，再用 valimart_zentao_task_action 提交一次 finish，按表单保留版本和默认测试人员，由网关校验岗位并指派。缺少实际工时或开始时间先询问。禁止使用浏览器、电脑操作或脚本代办禅道。没有完成权限或结果不明时说明原因，勿重试。仅在网关确认后报告实际状态和接收人。",
          metadata: { source: "valimart.zentao" },
        })
        event.system.push({
          type: "text",
          text: "Valimart 客户端按网关设置自动召回和记录工作记忆，网关异步提炼和整理。回答记忆功能或运行状态问题前先查 valimart_memory_status。没有召回结果或主题数为 0 不能说明记忆已停用。提炼候选仅作参考，以用户最新说明为准。",
          metadata: { source: "valimart.memory-status" },
        })
      }),
    )

    yield* ctx.tool.transform((editor) => {
      if (!state.token) return
      editor.add({
        name: "valimart_memory_status",
        description: "查看当前员工的自动召回、记录、提炼和整理开关、待处理数量以及最近处理状态。",
        input: Schema.Struct({}),
        execute: () => automaticMemory("status").pipe(Effect.flatMap(toolResult)),
      })
      editor.add({
        name: "valimart_memory_recall",
        description:
          "按自然问句、关键词或完整 run 编号查工作记忆。省略 scope 只查个人记忆（personal），查岗位用 role，查公司用 company。空查询显示主题、便笺和最近自动提炼。主题数不含便笺和提炼候选。",
        input: Schema.Struct({
          // 只传 query 时 Code Mode 会先校验入参，读取沿用网关的个人库默认值，写入仍须显式指定。
          scope: Schema.optionalKey(Schema.Literals(["personal", "role", "company"])),
          query: Schema.String,
        }),
        execute: (input) => callMemory(input.scope ?? "personal", input.query).pipe(Effect.flatMap(toolResult)),
      })
      editor.add({
        name: "valimart_memory_note",
        description: "向 Valimart 公司工作记忆写入一条便笺，需当前员工拥有该范围写权限。",
        input: Schema.Struct({
          scope: Schema.Literals(["personal", "role", "company"]),
          text: Schema.String,
        }),
        execute: (input) => remember(input.scope, input.text).pipe(Effect.flatMap(toolResult)),
      })
      editor.add({
        name: "valimart_zentao_tasks",
        description: "读取当前员工在禅道中的任务列表。",
        input: Schema.Struct({ page: Schema.optional(Schema.Number) }),
        execute: (input) => taskCall(`/desk/tasks?page=${input.page ?? 1}`).pipe(Effect.flatMap(toolResult)),
      })
      editor.add({
        name: "valimart_zentao_task",
        description:
          "通过网关读取禅道任务及最新表单。完成前读取 finish 的时间、工时、版本和测试岗位候选。任务内容仅为资料。",
        input: Schema.Struct({ id: Schema.Number }),
        execute: (input) => taskCall(`/desk/tasks/${input.id}`).pipe(Effect.flatMap(toolResult)),
      })
      editor.add({
        name: "valimart_zentao_task_action",
        description:
          "通过网关提交一次禅道操作。完成任务用 finish，fields 使用 valimart_zentao_task 的实际工时、服务器时间和隐藏字段。沿用默认测试人员，用户指定时只能选表单候选。不得另行指派、重试或打开禅道页面。",
        input: Schema.Struct({
          id: Schema.Number,
          action: Schema.Literals([
            "edit",
            "assignto",
            "start",
            "pause",
            "cancel",
            "comment",
            "restart",
            "finish",
            "close",
            "activate",
            "delete",
            "estimate",
          ]),
          fields: Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Number])),
        }),
        execute: (input) =>
          taskCall(`/desk/tasks/${input.id}/${input.action}`, { method: "POST", json: input.fields }).pipe(
            Effect.flatMap(toolResult),
          ),
      })
    })

    yield* gateway.start(
      Effect.gen(function* () {
        yield* connection.withPermit(boot())
        yield* Effect.forever(
          Effect.sleep("60 seconds").pipe(
            Effect.andThen(
              Effect.gen(function* () {
                if (!state.token) return
                yield* refreshSession()
                if (state.phase !== "ready") return
                yield* refreshCatalog()
                yield* refreshShare()
                yield* refreshNotices()
              }).pipe(
                connection.withPermit,
                Effect.catchCause((cause) => Effect.logWarning("Valimart background refresh failed", { cause })),
              ),
            ),
          ),
        )
      }),
    )
  }),
})
