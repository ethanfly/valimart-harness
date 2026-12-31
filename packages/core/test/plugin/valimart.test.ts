import { expect } from "bun:test"
import { SystemPart } from "@opencode/ai/effect"
import { Agent } from "@opencode/core/agent"
import { Credential } from "@opencode/core/credential"
import { Integration } from "@opencode/core/integration"
import { KV } from "@opencode/core/kv"
import { Model } from "@opencode/core/model"
import { Plugin } from "@opencode/core/plugin"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { PluginHost } from "@opencode/core/plugin/host"
import { Provider } from "@opencode/core/provider"
import { ValimartPlugin } from "@opencode/core/plugin/valimart/index"
import type { Reply, RequestInput } from "@opencode/core/plugin/valimart/client"
import { attachAutomaticMemory } from "@opencode/core/plugin/valimart/memory"
import { Rpc } from "@opencode/core/rpc"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionMessage } from "@opencode/core/session/message"
import { Tool } from "@opencode/core/tool"
import { ImageGenerateTool } from "@opencode/core/tool/plugin/image-generate"
import { WebSearch } from "@opencode/core/websearch"
import type { SessionHooks } from "@opencode/plugin/effect/session"
import { Valimart } from "@opencode/schema/valimart"
import { Effect } from "effect"
import { withEnv } from "../fixture/env"
import { testEffect } from "../lib/effect"
import { eventually } from "../lib/eventually"
import { tmpdirScoped } from "../fixture/tmpdir"
import { PluginTestLayer } from "./fixture"

const it = testEffect(PluginTestLayer)

const employee = {
  employeeId: "emp-1",
  displayName: "测试员工",
  roleId: "dev",
  writableScopes: ["personal", "role"],
}
const sessionToken = "session-token-7f3a9c2e"
const integrationID = Integration.ID.make("valimart.harness")

const levels = ["none", "low", "medium", "high", "xhigh", "max"]

const catalog = {
  object: "list",
  data: [
    {
      id: "chat-1",
      name: "Chat One",
      protocol: "chat-completions",
      protocols: ["chat-completions"],
      supportsImage: true,
      contextWindow: 128_000,
      maxOutputTokens: 8_192,
      reasoningLevels: ["low", "high"],
      defaultReasoningLevel: "high",
    },
    {
      id: "image-1",
      name: "Image One",
      protocol: "images",
      protocols: ["images"],
    },
  ],
  default: "chat-1",
  status: "ready",
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })

const withGateway = <A, E, R>(run: (origin: string, state: GatewayState) => Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const state: GatewayState = {
        issuedToken: undefined,
        revoked: false,
        forceCatalogUnauthorized: false,
        catalogRequests: 0,
        deleteRequests: 0,
        searchRequests: 0,
        lookups: [],
        recalls: [],
        turns: [],
        seals: [],
        notes: [],
        taskActions: [],
        turnFailures: 0,
      }
      const server = Bun.serve({
        port: 0,
        fetch: async (request) => {
          const url = new URL(request.url)
          const token = request.headers.get("x-valimart-session")
          const authorized = token === state.issuedToken && !state.revoked

          if (url.pathname === "/desk/api/session") {
            if (request.method === "POST") {
              const body = (await request.json()) as { password?: string }
              if (body.password !== "right-password") return json({ error: { message: "invalid credentials" } }, 401)
              state.issuedToken = sessionToken
              state.revoked = false
              return json({ token: sessionToken, expiresAt: Date.now() + 3_600_000, employee })
            }
            if (request.method === "DELETE") {
              state.deleteRequests++
              if (authorized) state.revoked = true
              return new Response(null, { status: 204 })
            }
            if (!authorized) return json({ error: { message: "unauthorized" } }, 401)
            return json({ employee, expiresAt: Date.now() + 3_600_000 })
          }

          if (!authorized) return json({ error: { message: "unauthorized" } }, 401)

          if (url.pathname === "/desk/model-api/v1/models") {
            state.catalogRequests++
            if (state.forceCatalogUnauthorized) return json({ error: { message: "expired" } }, 401)
            return json(state.models ? { ...catalog, data: state.models } : catalog)
          }
          if (url.pathname === "/desk/share-config") {
            return json({
              skills: [{ name: "company-skill", content: "# 公司技能" }],
              mcpServers: [{ name: "company-mcp", type: "remote", url: "https://mcp.example.test" }],
            })
          }
          if (url.pathname === "/desk/memory" && request.method === "GET") {
            state.lookups.push(Object.fromEntries(url.searchParams))
            const scope = url.searchParams.get("scope") ?? "personal"
            const query = url.searchParams.get("query")?.trim()
            if (query === "模拟超时") return new Response("记忆检索超时，请稍后重试。", { status: 504 })
            return query
              ? json({ scope, refused: false, page: "部署流程", how: "先运行检查再推送", confidence: "high" })
              : json({ overview: `${scope} 记忆概览` })
          }
          if (url.pathname === "/desk/memory/note" && request.method === "POST") {
            const form = new URLSearchParams(await request.text())
            state.notes.push({ scope: form.get("scope") ?? undefined, text: form.get("text") ?? undefined })
            return json({ scope: form.get("scope"), run: { id: "run-1" } })
          }
          if (url.pathname === "/desk/memory/automatic/status" && request.method === "GET") {
            return json({ enabled: true, pendingTurns: 1, lastRun: "2026-12-20 10:00" })
          }
          if (url.pathname === "/desk/memory/automatic/recall" && request.method === "POST") {
            state.recalls.push(await request.json())
            return json({
              enabled: true,
              memories: [{ scope: "personal", page: "部署流程", how: "先运行检查再推送", confidence: "high" }],
            })
          }
          if (url.pathname === "/desk/memory/automatic/turn" && request.method === "POST") {
            const body = await request.json()
            state.turns.push(body)
            if (state.turnFailures > 0) {
              state.turnFailures--
              return json({ error: { message: "temporarily unavailable" } }, 503)
            }
            return json({ accepted: true })
          }
          if (url.pathname === "/desk/memory/automatic/seal" && request.method === "POST") {
            state.seals.push(await request.json())
            return json({ accepted: true })
          }
          if (url.pathname === "/desk/tasks" && request.method === "GET") {
            return json({
              kind: "list",
              page: Number(url.searchParams.get("page") ?? 1),
              total: 1,
              limit: 20,
              hasNative: true,
              canBind: true,
              tasks: [{ id: 42, title: "迁移验收", status: "进行中", deadline: "2026-12-31" }],
            })
          }
          if (url.pathname === "/desk/tasks/binding") {
            if (request.method === "GET") return json({ kind: "binding", canBind: true })
            if (request.method === "POST") {
              await request.json()
              return json({ kind: "saved" })
            }
          }
          if (url.pathname === "/desk/tasks/native" && request.method === "GET") {
            return json({ url: "https://zentao.example.test/tasks" })
          }
          if (url.pathname === "/desk/tasks/42/native" && request.method === "GET") {
            return json({ url: "https://zentao.example.test/task-42" })
          }
          if (url.pathname === "/desk/tasks/42" && request.method === "GET") {
            return json({
              kind: "detail",
              id: 42,
              title: "迁移验收",
              description: "验收任务",
              facts: [{ label: "状态", value: "进行中" }],
              forms: [],
              team: [],
              activity: [],
              hasNative: true,
            })
          }
          if (url.pathname === "/desk/tasks/42/finish" && request.method === "POST") {
            state.taskActions.push({ id: 42, action: "finish", fields: await request.json() })
            return json({ kind: "saved", status: "done", assignedTo: "review.qa" })
          }
          if (url.pathname === "/desk/tasks/42/comment" && request.method === "POST") {
            const fields = await request.json()
            state.taskActions.push({ id: 42, action: "comment", fields })
            return json({ kind: "saved" })
          }
          if (url.pathname === "/desk/notices" && request.method === "GET") {
            return json({ items: [{ id: 7, taskId: 42, title: "任务指派" }] })
          }
          if (url.pathname === "/desk/notices/ack" && request.method === "POST") {
            await request.text()
            return new Response(null, { status: 204 })
          }
          if (url.pathname === "/desk/api/usage" && request.method === "GET") {
            return json({
              state: "ready",
              range: url.searchParams.get("range") ?? "30d",
              totals: { requestCount: 2, inputTokens: "1234", outputTokens: "567" },
              byModel: [
                {
                  model: "chat-1",
                  protocol: "chat-completions",
                  requestCount: 2,
                  inputTokens: "1234",
                  outputTokens: "567",
                },
              ],
              allTime: { requestCount: 2, inputTokens: "1234", outputTokens: "567" },
            })
          }
          if (url.pathname === "/desk/tool-api/v1/search" && request.method === "POST") {
            state.searchRequests++
            return json({
              results: [
                { title: "Safe", url: "https://example.com/safe", description: "safe result" },
                { title: "Blocked", url: "javascript:alert(1)", description: "not a web result" },
                { url: "http://example.com/second" },
              ],
            })
          }
          return json({ error: { message: "not found" } }, 404)
        },
      })
      return { server, state }
    }),
    ({ server, state }) => run(server.url.origin, state),
    ({ server }) => Effect.promise(() => server.stop(true)),
  )

type GatewayState = {
  models?: readonly { id: string; name: string; protocol: string; protocols: string[]; supportsWebSocket?: boolean }[]
  issuedToken?: string
  revoked: boolean
  forceCatalogUnauthorized: boolean
  catalogRequests: number
  deleteRequests: number
  searchRequests: number
  lookups: Record<string, string>[]
  recalls: unknown[]
  turns: unknown[]
  seals: unknown[]
  notes: Array<{ scope?: string; text?: string }>
  taskActions: Array<{ id: number; action: string; fields: unknown }>
  turnFailures: number
}

const startPlugin = Effect.gen(function* () {
  const plugins = yield* Plugin.Service
  const host = yield* PluginHost.make(plugins, "test")
  yield* ValimartPlugin.Plugin.effect(host)
  const rpc = yield* Rpc.Service
  return rpc.client(Valimart.Definition)
})

const defaults = (origin: string) => ({
  VALIMART_GATEWAY_ORIGIN: undefined,
  HUILIMA_GATEWAY_ORIGIN: undefined,
  VALIMART_DEFAULT_GATEWAY_ORIGIN: origin,
})

it.live("checks the deployment gateway without pinning it as a manual choice", () =>
  withLegacyGateway((origin) =>
    withEnv(defaults(origin + "/"), () =>
      Effect.gen(function* () {
        const client = yield* startPlugin
        const status = yield* eventually(client.status({}), (value) => value.phase !== "discovering")
        expect(status.phase).toBe("signed-out")
        expect(status.originSource).toBe("default")
        expect(status.gatewayOrigin).toBe(origin)
        expect(status.gatewayHealth).not.toBe("degraded")
        expect(status.gatewayReachable).toBe(true)
        expect((yield* client.discover({})).originSource).toBe("default")
        const storage = PluginHost.storage(yield* KV.Service, "test")
        expect(yield* storage.get("valimart.gateway-origin")).toBeUndefined()
      }),
    ),
  ),
)

it.live("keeps an unreachable deployment address for retry and accepts a verified replacement", () =>
  withGateway((origin) =>
    withEnv(defaults("https://127.0.0.1:1"), () =>
      Effect.gen(function* () {
        const client = yield* startPlugin
        const status = yield* eventually(client.status({}), (value) => value.phase !== "discovering")
        expect(status.originSource).toBe("default")
        expect(status.gatewayOrigin).toBe("https://127.0.0.1:1")
        expect(status.gatewayHealth).toBe("degraded")
        expect(status.gatewayReachable).toBe(false)
        expect(status.lastError).toBeTruthy()
        expect((yield* client.configure({ origin })).originSource).toBe("manual")
        const next = yield* client.discover({})
        expect(next.gatewayOrigin).toBe(origin)
        expect(next.gatewayReachable).toBe(true)
        expect(next.lastError).toBeUndefined()
      }),
    ),
  ),
)

it.live("verifies a manual gateway before changing the saved address or employee session", () =>
  withGateway((origin, gateway) =>
    withLegacyGateway((legacy) =>
      withEnv(defaults(origin), () =>
        Effect.gen(function* () {
          const storage = PluginHost.storage(yield* KV.Service, "test")
          const key = "valimart.gateway-origin"
          yield* storage.set(key, legacy)
          const client = yield* startPlugin
          const initial = yield* eventually(client.status({}), (status) => status.phase === "signed-out")
          expect(initial.gatewayOrigin).toBe(legacy)
          const saved = yield* client.configure({ origin: ` ${origin}/ ` })
          expect(saved.originSource).toBe("manual")
          expect(saved.gatewayOrigin).toBe(origin)
          expect(saved.lastError).toBeUndefined()
          expect(yield* storage.get(key)).toBe(origin)
          // 旧窗口仍显示之前的网关，不能把旧窗口的凭据发往刚切换的新地址。
          const stale = yield* client.login({ account: "alice", password: "right-password", expectedOrigin: legacy })
          expect(stale.lastError).toBeTruthy()
          expect(gateway.issuedToken).toBeUndefined()
          expect(yield* client.status({})).toEqual(saved)
          const signedIn = yield* client.login({ account: "alice", password: "right-password", expectedOrigin: origin })
          expect(signedIn.phase).toBe("ready")
          const rechecked = yield* client.discover({})
          expect(rechecked.phase).toBe("ready")
          expect(rechecked.employee).toEqual(signedIn.employee)
          expect(rechecked.modelCount).toBe(signedIn.modelCount)
          const credentials = yield* Credential.Service
          for (const input of [
            `${legacy}/desk`,
            `${legacy}/desk/..`,
            `${legacy}?test`,
            `${legacy}#`,
            legacy.replace("://", "://user@"),
            "http://127.0.0.1:1",
          ]) {
            const failed = yield* client.configure({ origin: input })
            expect(failed.lastError).toBeTruthy()
            expect(failed.gatewayOrigin).toBe(origin)
            expect(failed.employee).toEqual(signedIn.employee)
            expect(yield* client.status({})).toEqual(rechecked)
            expect(yield* storage.get(key)).toBe(origin)
            expect(yield* credentials.list(integrationID)).toHaveLength(1)
          }
          const switched = yield* client.configure({ origin: legacy })
          expect(switched.phase).toBe("signed-out")
          expect(switched.gatewayOrigin).toBe(legacy)
          expect(switched.employee).toBeUndefined()
          expect(switched.modelCount).toBe(0)
          expect(yield* credentials.list(integrationID)).toEqual([])
          expect((yield* client.discover({})).gatewayOrigin).toBe(legacy)
        }),
      ),
    ),
  ),
)

it.live("publishes personal endpoints beside the gateway without sharing credentials", () =>
  withGateway((origin) =>
    withEnv({ VALIMART_GATEWAY_ORIGIN: origin }, () =>
      Effect.gen(function* () {
        const providers = yield* Provider.Service
        const models = yield* Model.Service
        const client = yield* startPlugin
        yield* eventually(client.status({}), (status) => status.phase === "signed-out")
        const apiKey = crypto.randomUUID()
        const endpoint = {
          action: "save",
          name: "Personal",
          baseURL: "https://models.example.com/v1/chat/completions",
          protocol: "chat-completions",
          models: ["chat-1", "org/chat-2"],
          imageModels: ["org/chat-2", "not-selected"],
        } as const
        expect((yield* client.endpoints({ action: "list" })).items).toEqual([])
        const created = yield* client.endpoints({ ...endpoint, apiKey })
        expect(created.ok).toBe(true)
        expect(created.items).toHaveLength(1)
        const saved = created.items[0]!
        expect(saved).toMatchObject({
          name: endpoint.name,
          baseURL: "https://models.example.com/v1",
          hasKey: true,
          imageModels: ["org/chat-2"],
        })
        expect(JSON.stringify(created)).not.toContain(apiKey)
        const personal = Provider.ID.make(saved.id)
        expect(personal).toMatch(/^valimart-custom-[0-9A-Za-z]{26}$/)
        expect((yield* providers.get(personal))?.settings).toMatchObject({ baseURL: saved.baseURL, apiKey })
        expect((yield* models.default())?.providerID).toBe(personal)
        expect((yield* models.available()).map((model) => String(model.id))).toEqual([...endpoint.models])
        for (const model of yield* models.available()) {
          expect(model.variants.map((variant) => String(variant.id))).toEqual(levels)
          expect(model.experimental?.defaultVariant).toBeUndefined()
        }
        expect((yield* models.get(personal, Model.ID.make("chat-1")))?.capabilities.input).toEqual(["text"])
        expect((yield* models.get(personal, Model.ID.make("org/chat-2")))?.capabilities.input).toEqual([
          "text",
          "image",
        ])
        yield* client.login({ account: "alice", password: "right-password" })
        expect((yield* models.default())?.providerID).toBe(Provider.ID.make("valimart"))
        expect((yield* models.available()).filter((model) => model.id === "chat-1")).toHaveLength(2)
        const company = yield* models.get(Provider.ID.make("valimart"), Model.ID.make("chat-1"))
        expect(company?.variants.map((variant) => String(variant.id))).toEqual(["low", "high"])
        expect(company?.experimental?.defaultVariant).toBe(Model.VariantID.make("high"))
        expect(JSON.stringify(yield* providers.get(personal))).not.toContain(sessionToken)
        expect(JSON.stringify(yield* providers.get(Provider.ID.make("valimart")))).not.toContain(apiKey)
        const altered = {
          ...endpoint,
          id: saved.id,
          name: "Renamed",
          models: ["revised"],
          protocol: "responses",
        } as const
        const updated = yield* client.endpoints({ ...altered, baseURL: saved.baseURL })
        expect(updated.items[0]).toMatchObject({ id: personal, name: altered.name, hasKey: true })
        expect((yield* providers.get(personal))?.settings?.apiKey).toBe(apiKey)
        expect(yield* models.get(personal, Model.ID.make("chat-1"))).toBeUndefined()
        const responses = yield* models.get(personal, Model.ID.make("revised"))
        expect(responses?.package).toEndWith("/responses")
        expect(responses?.variants.map((variant) => String(variant.id))).toEqual(levels)
        expect(responses?.variants.map((variant) => variant.settings?.reasoningEffort)).toEqual(levels)
        const moved = { ...altered, baseURL: "http://127.0.0.1:11434", protocol: "messages" } as const
        expect((yield* client.endpoints(moved)).ok).toBe(false)
        expect((yield* client.endpoints({ action: "list" })).items).toEqual(updated.items)
        const replaced = yield* client.endpoints({ ...moved, clearKey: true })
        expect(replaced.items[0]).toMatchObject({ baseURL: moved.baseURL + "/v1", hasKey: false })
        expect((yield* providers.get(personal))?.settings?.apiKey).toBe(false)
        const messages = yield* models.get(personal, Model.ID.make("revised"))
        expect(messages?.package).toEndWith("/anthropic-compatible")
        expect(messages?.variants.map((variant) => String(variant.id))).toEqual(levels)
        yield* client.logout({})
        expect((yield* providers.available()).map((provider) => provider.id)).toEqual([personal])
        expect((yield* models.default())?.id).toBe(Model.ID.make("revised"))
        expect((yield* client.endpoints({ action: "delete", id: saved.id })).items).toEqual([])
        expect(yield* providers.available()).toEqual([])
        expect(yield* models.available()).toEqual([])
        expect((yield* client.endpoints({ ...endpoint, id: saved.id })).ok).toBe(false)
      }),
    ),
  ),
)

it.live("discovers personal models without publishing, follows the provider protocol and saves one shared key", () =>
  withGateway((origin) =>
    withEnv({ VALIMART_GATEWAY_ORIGIN: origin }, () =>
      Effect.gen(function* () {
        const client = yield* startPlugin
        const providers = yield* Provider.Service
        const models = yield* Model.Service
        const key = crypto.randomUUID()
        const calls: string[] = []
        const endpoint = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(request) {
            const url = new URL(request.url)
            calls.push(url.pathname)
            const headers = request.headers
            if (request.method !== "GET" || headers.has("x-valimart-session") || headers.has("cookie"))
              return new Response(null, { status: 400 })
            if (
              url.pathname === "/v1/models" &&
              headers.get("authorization") === "Bearer " + key &&
              !headers.has("x-api-key")
            )
              return Response.json({
                data: [
                  { id: "alpha" },
                  { id: " alpha " },
                  {},
                  { id: "org/b", architecture: { input_modalities: ["text", "image"] } },
                  { id: "other", supportsImage: true },
                ],
              })
            if (url.pathname === "/models" && !headers.has("authorization") && !headers.has("x-api-key"))
              return Response.json({ models: ["local"] })
            if (
              url.pathname === "/proxy/models" &&
              !headers.has("authorization") &&
              headers.get("x-api-key") === key &&
              headers.has("anthropic-version")
            )
              return Response.json(
                url.searchParams.get("after_id") === "a"
                  ? { data: [{ id: "b" }], has_more: false }
                  : { data: [{ id: "a" }], has_more: true, last_id: "a" },
              )
            if (url.pathname === "/redirect/models") return Response.redirect(url.origin + "/v1/models")
            if (url.pathname === "/error/models") return new Response(key, { status: 401 })
            return Response.json({ error: key })
          },
        })
        yield* Effect.addFinalizer(() => Effect.promise(() => endpoint.stop(true)))
        const baseURL = endpoint.url.origin
        const query = { action: "discover", baseURL, protocol: "responses" } as const
        const found = yield* client.endpoints({ ...query, apiKey: key })
        expect(found).toEqual({
          ok: true,
          items: [],
          discovered: ["alpha", "org/b", "other"],
          discoveredImages: ["org/b", "other"],
        })
        expect(yield* models.available()).toEqual([])
        const saved = yield* client.endpoints({
          ...query,
          action: "save",
          apiKey: key,
          name: "My provider",
          models: ["alpha", "org/b"],
        })
        const id = saved.items[0]!.id
        const providerID = Provider.ID.make(id)
        expect((yield* providers.get(providerID))?.settings?.apiKey).toBe(key)
        expect((yield* models.available()).map((item) => [item.providerID, item.id])).toEqual([
          [providerID, Model.ID.make("alpha")],
          [providerID, Model.ID.make("org/b")],
        ])
        const again = yield* client.endpoints({ ...query, baseURL: baseURL + "/v1/responses", id })
        for (const model of yield* models.available()) {
          expect(model.variants.map((variant) => String(variant.id))).toEqual(levels)
        }
        expect(again.discovered).toEqual(found.discovered)
        expect(JSON.stringify(again)).not.toContain(key)
        const before = calls.length
        expect((yield* client.endpoints({ ...query, id, baseURL: baseURL + "/changed" })).ok).toBe(false)
        expect(calls).toHaveLength(before)
        const local = yield* client.endpoints({ ...query, id, clearKey: true, baseURL: baseURL + "/responses" })
        expect(local.discovered).toEqual(["local"])
        const anthropic = yield* client.endpoints({
          ...query,
          protocol: "messages",
          baseURL: baseURL + "/proxy/messages",
          apiKey: key,
        })
        expect(anthropic.discovered).toEqual(["a", "b"])
        for (const path of ["/error", "/redirect", "/invalid"]) {
          const response = yield* client.endpoints({ ...query, baseURL: baseURL + path, apiKey: key })
          expect(response.ok).toBe(false)
          expect(JSON.stringify(response)).not.toContain(key)
        }
        expect(calls.filter((path) => path === "/v1/models")).toHaveLength(2)
        expect(yield* client.endpoints({ action: "list" })).toEqual(saved)
      }),
    ),
  ),
)

it.live("rejects invalid endpoints without changing the model catalog or returning keys", () =>
  withGateway((origin) =>
    withEnv({ VALIMART_GATEWAY_ORIGIN: origin }, () =>
      Effect.gen(function* () {
        const client = yield* startPlugin
        const apiKey = crypto.randomUUID()
        const endpoint = {
          action: "save",
          name: "Local",
          baseURL: "https://service.example/v1",
          protocol: "chat-completions",
          models: ["chat"],
          apiKey,
        } as const
        for (const invalid of [
          { name: " " },
          { baseURL: "file:///tmp/test" },
          { baseURL: "https://user@service.example" },
          { baseURL: "https://service.example?key=" + apiKey },
          { baseURL: "https://service.example/#fragment" },
          { baseURL: "https://service.example/v1/messages" },
          { models: [] },
          { models: ["chat", " chat "] },
          { models: [" "] },
          { models: ["input\r\noutput"] },
          { id: "valimart" },
          { apiKey: "invalid\nvalue" },
        ]) {
          const result = yield* client.endpoints({ ...endpoint, ...invalid })
          expect(result).toMatchObject({ ok: false, items: [] })
          expect(JSON.stringify(result)).not.toContain(apiKey)
        }
        expect((yield* client.endpoints({ action: "delete", id: "valimart" })).ok).toBe(false)
      }),
    ),
  ),
)

it.live("rejects implicit and project-defined providers without a matching saved endpoint", () =>
  withGateway((origin) =>
    withEnv({ VALIMART_GATEWAY_ORIGIN: origin }, () =>
      Effect.gen(function* () {
        const providers = yield* Provider.Service
        const models = yield* Model.Service
        const gateway = Provider.ID.make("valimart")
        const alias = Model.ID.make("local-alias")
        yield* providers.transform((editor) => {
          for (const id of [Provider.ID.make("opencode"), Provider.ID.make("custom"), gateway]) {
            editor.add({ info: { ...Provider.Info.empty(id), activation: "enabled" }, models: [] })
          }
        })
        yield* models.transform((editor) => {
          editor.update(gateway, alias, (model) => (model.enabled = true))
          editor.default.set(gateway, alias)
        })
        const client = yield* startPlugin
        yield* eventually(client.status({}), (status) => status.phase === "signed-out")
        expect(yield* providers.all()).toEqual([])
        expect(yield* models.default()).toBeUndefined()
        yield* client.login({ account: "alice", password: "right-password" })
        expect((yield* providers.available()).map((provider) => provider.id)).toEqual([gateway])
        expect(yield* providers.get(Provider.ID.make("custom"))).toBeUndefined()
        expect(yield* models.get(gateway, alias)).toBeUndefined()
        expect((yield* models.available()).map((model) => String(model.id))).toEqual(["chat-1"])
        expect((yield* models.default())?.id).toBe(Model.ID.make("chat-1"))
        yield* client.logout({})
        expect(yield* providers.available()).toEqual([])
        expect(yield* models.available()).toEqual([])
        expect(yield* models.default()).toBeUndefined()
      }),
    ),
  ),
)

it.live("uses the gateway's preferred image order after login and model refresh", () =>
  withGateway((origin, state) =>
    withEnv({ VALIMART_GATEWAY_ORIGIN: origin }, () =>
      Effect.gen(function* () {
        const models = yield* Model.Service
        const gpt = { id: "vm-d43", name: "GPT Image", protocol: "images", protocols: ["images"] }
        const qwen = { ...gpt, id: "vm-025", name: "Qwen Image" }
        state.models = [gpt, qwen, catalog.data[0]]
        const client = yield* startPlugin
        yield* eventually(client.status({}), (status) => status.phase === "signed-out")
        yield* client.login({ account: "alice", password: "right-password" })
        const input = { providerID: "valimart", images: false }
        expect(ImageGenerateTool.defaultModel(yield* models.available(["image"]), input)?.id).toBe(Model.ID.make(gpt.id))
        state.models = [qwen, gpt, catalog.data[0]]
        yield* client.models({})
        expect(ImageGenerateTool.defaultModel(yield* models.available(["image"]), input)?.id).toBe(Model.ID.make(qwen.id))
        expect((yield* models.default())?.id).toBe(Model.ID.make("chat-1"))
      }),
    ),
  ),
)

it.live("selects the socket-capable Responses route only for gateway models that advertise it", () =>
  withGateway((origin, state) =>
    withEnv({ VALIMART_GATEWAY_ORIGIN: origin }, () =>
      Effect.gen(function* () {
        const providers = yield* Provider.Service
        const models = yield* Model.Service
        const gateway = Provider.ID.make("valimart")
        const base = { name: "Responses", protocol: "responses", protocols: ["responses"] }
        state.models = [{ ...base, id: "team/one", supportsWebSocket: true }, { ...base, id: "two" }]
        const client = yield* startPlugin
        yield* eventually(client.status({}), (status) => status.phase === "signed-out")
        yield* client.login({ account: "alice", password: "right-password" })
        expect((yield* providers.get(gateway))?.settings?.transport).toBe("websocket")
        const socket = yield* models.get(gateway, Model.ID.make("team/one"))
        expect(socket?.package).toBe("@opencode/ai/providers/openai/responses")
        expect(socket?.headers?.["x-valimart-model"]).toBe("team%2Fone")
        expect((yield* models.get(gateway, Model.ID.make("two")))?.package).toBe(
          "@opencode/ai/providers/openai-compatible/responses",
        )
      }),
    ),
  ),
)

it.live("keeps the employee token in credentials and cleans providers on logout", () =>
  withGateway((origin, gateway) =>
    withEnv(
      {
        VALIMART_GATEWAY_ORIGIN: origin,
        HUILIMA_GATEWAY_ORIGIN: undefined,
        VALIMART_FASTSH_PATH: undefined,
      },
      () =>
        Effect.gen(function* () {
          const client = yield* startPlugin
          const credentials = yield* Credential.Service
          const provider = yield* KV.Service
          const websearch = yield* WebSearch.Service
          const models = yield* Model.Service

          yield* websearch.transform((editor) =>
            editor.add({
              id: WebSearch.ID.make("local"),
              name: "Local search",
              execute: () => Effect.succeed([]),
            }),
          )
          yield* provider.set(WebSearch.ProviderKey, "local")

          const initial = yield* eventually(client.status({}), (status) => status.phase === "signed-out")
          expect(JSON.stringify(initial)).not.toContain(sessionToken)
          const blocked = yield* client.configure({ origin: "https://gateway.example.com" })
          expect(blocked.originSource).toBe("environment")
          expect(blocked.gatewayOrigin).toBe(origin)
          expect(blocked.lastError).toContain("管理员")

          const rejected = yield* client.login({ account: "alice", password: "wrong-password" })
          expect(rejected.phase).toBe("signed-out")
          expect(rejected.lastError).toBe("invalid credentials")
          expect(yield* credentials.list(integrationID)).toEqual([])

          const signedIn = yield* client.login({ account: "alice", password: "right-password" })
          expect(signedIn.phase).toBe("ready")
          expect(signedIn.employee?.displayName).toBe("测试员工")
          expect(signedIn.modelCount).toBe(2)
          expect(signedIn.defaultModel).toBe("chat-1")
          expect(JSON.stringify(signedIn)).not.toContain(sessionToken)

          const stored = yield* credentials.list(integrationID)
          expect(stored).toHaveLength(1)
          expect(stored[0]?.value.type).toBe("key")
          expect(stored[0]?.value.type === "key" ? stored[0].value.key : undefined).toBe(sessionToken)

          const listed = yield* client.models({})
          expect(listed.ok).toBe(true)
          expect(
            typeof listed.data === "object" && listed.data !== null ? JSON.stringify(listed.data) : "",
          ).not.toContain(sessionToken)

          const chatModels = yield* models.available()
          expect(chatModels.map((model) => String(model.id))).toEqual(["chat-1"])
          const imageModels = yield* models.available(["image"])
          expect(imageModels.map((model) => String(model.id))).toEqual(["image-1"])
          expect(imageModels[0]?.type).toBe("image")
          expect(imageModels[0]?.package).toBe("@opencode/ai/providers/openai-compatible/images")
          expect(imageModels[0]?.capabilities).toEqual({ tools: false, input: ["text"], output: ["image"] })

          const searchProviders = yield* websearch.providers()
          expect(searchProviders.map((item) => String(item.id))).toContain("valimart")
          expect(yield* websearch.default()).toMatchObject({ id: "local", name: "Local search" })

          const search = yield* websearch.query({
            query: "valimart",
            providerID: WebSearch.ID.make("valimart"),
          })
          expect(String(search.providerID)).toBe("valimart")
          expect(search.results).toEqual([
            { url: "https://example.com/safe", title: "Safe", content: "safe result", time: {} },
            { url: "http://example.com/second", time: {} },
          ])
          expect(gateway.searchRequests).toBe(1)

          const signedOut = yield* client.logout({})
          expect(signedOut.phase).toBe("signed-out")
          expect(gateway.deleteRequests).toBe(1)
          expect(gateway.revoked).toBe(true)
          expect(yield* credentials.list(integrationID)).toEqual([])
          expect((yield* models.available()).map((model) => String(model.id))).toEqual([])
          expect((yield* models.available(["image"])).map((model) => String(model.id))).toEqual([])
          expect((yield* websearch.providers()).map((item) => String(item.id))).toEqual(["local"])
          expect(yield* websearch.default()).toMatchObject({ id: "local", name: "Local search" })
        }),
    ),
  ),
)

it.live("drops the session on a gateway 401 without retrying the request", () =>
  withGateway((origin, gateway) =>
    withEnv(
      {
        VALIMART_GATEWAY_ORIGIN: origin,
        HUILIMA_GATEWAY_ORIGIN: undefined,
        VALIMART_FASTSH_PATH: undefined,
      },
      () =>
        Effect.gen(function* () {
          const client = yield* startPlugin
          const credentials = yield* Credential.Service
          const websearch = yield* WebSearch.Service
          const models = yield* Model.Service

          yield* eventually(client.status({}), (status) => status.phase === "signed-out")
          yield* client.login({ account: "alice", password: "right-password" })
          expect(gateway.catalogRequests).toBe(1)

          gateway.forceCatalogUnauthorized = true
          const result = yield* client.models({})
          expect(result.ok).toBe(false)
          expect(result.status).toBe(401)
          expect(gateway.catalogRequests).toBe(2)

          const status = yield* client.status({})
          expect(status.phase).toBe("signed-out")
          expect(yield* credentials.list(integrationID)).toEqual([])
          expect((yield* models.available()).map((model) => String(model.id))).toEqual([])
          expect((yield* models.available(["image"])).map((model) => String(model.id))).toEqual([])
          expect((yield* websearch.providers()).map((item) => String(item.id))).not.toContain("valimart")
        }),
    ),
  ),
)

it.live("memory tools default only reads to personal in Code Mode and require explicit write scope", () =>
  withGateway((origin, gateway) =>
    withEnv(defaults(origin), () =>
      Effect.gen(function* () {
        const client = yield* startPlugin
        yield* eventually(client.status({}), (status) => status.phase === "signed-out")
        const login = yield* client.login({ account: "alice", password: "right-password" })
        expect(login.phase).toBe("ready")
        const registry = yield* Tool.Service
        const snapshot = yield* registry.snapshot()
        const run = (id: string, code: string) =>
          snapshot.execute({
            sessionID: Session.ID.make("ses_memory_tool"),
            agent: Agent.ID.make("build"),
            messageID: SessionMessage.ID.create(),
            call: { type: "tool-call", name: "execute", id, input: { code } },
          })
        const result = yield* run(
          "default",
          'return await tools.valimart_memory_recall({query: "banana3 SVG 矢量图生成"})',
        )
        expect(JSON.stringify(result.content)).toContain("先运行检查再推送")
        const missing = yield* run("noquery", 'return await tools.valimart_memory_recall({scope: "role"})')
        expect(JSON.stringify(missing.content)).toContain("query: Missing key")
        const timeout = yield* run(
          "timeout",
          'return await tools.valimart_memory_recall({scope: "personal", query: "模拟超时"})',
        )
        expect(JSON.stringify(timeout.content)).toContain("记忆检索超时")
        yield* run("shared", 'return await tools.valimart_memory_recall({scope: "company", query: "  部署  "})')
        yield* run("overview", 'return await tools.valimart_memory_recall({scope: "role", query: " "})')
        const invalid = yield* run(
          "invalid",
          'return await tools.valimart_memory_recall({scope: "all", query: "部署"})',
        )
        expect(JSON.stringify(invalid.content)).toContain("Invalid arguments")
        const write = yield* run("write", 'return await tools.valimart_memory_note({text: "拒绝无范围写入"})')
        expect(JSON.stringify(write.content)).toContain("scope: Missing key")
        expect(gateway.lookups).toEqual([
          { scope: "personal", query: "banana3 SVG 矢量图生成" },
          { scope: "personal", query: "模拟超时" },
          { scope: "company", query: "部署" },
          { scope: "role" },
        ])
        expect(gateway.notes).toEqual([])
      }),
    ),
  ),
)

it.live("serves every workbench RPC and runs automatic memory through the live plugin", () =>
  withGateway((origin, gateway) =>
    withEnv(
      {
        VALIMART_GATEWAY_ORIGIN: origin,
        HUILIMA_GATEWAY_ORIGIN: undefined,
        VALIMART_FASTSH_PATH: undefined,
      },
      () =>
        Effect.gen(function* () {
          const client = yield* startPlugin
          const hooks = yield* PluginHooks.Service
          const sessions = yield* Session.Service

          yield* eventually(client.status({}), (status) => status.phase === "signed-out")
          const signedIn = yield* client.login({
            account: "alice",
            password: "right-password",
          })
          expect(signedIn.phase).toBe("ready")

          const models = yield* client.models({})
          const list = yield* client.tasks({ page: 1 })
          const detail = yield* client.task({ id: 42 })
          const action = yield* client.taskAction({
            id: 42,
            action: "comment",
            fields: { comment: "验收通过", confirm: 1 },
          })
          const native = yield* client.taskNative({ id: 42 })
          const binding = yield* client.taskBinding({})
          const bound = yield* client.taskBind({
            account: "zentao-user",
            password: "zentao-pass-demo",
          })
          const memory = yield* client.memory({ scope: "personal", query: "部署" })
          const overview = yield* client.memory({ scope: "company" })
          const note = yield* client.memoryNote({ scope: "personal", text: "新的验收便笺" })
          const memoryStatus = yield* client.memoryStatus({})
          const notices = yield* client.notices({})
          const ack = yield* client.noticeAck({ id: 7 })
          const share = yield* client.shareConfig({})
          const usage = yield* client.usage({ range: "7d" })

          expect(models).toMatchObject({ ok: true, data: { default: "chat-1", health: "ready" } })
          expect(list).toMatchObject({ ok: true, data: { kind: "list", total: 1 } })
          expect(detail).toMatchObject({ ok: true, data: { kind: "detail", id: 42 } })
          expect(action).toMatchObject({ ok: true, data: { kind: "saved" } })
          expect(gateway.taskActions).toEqual([
            { id: 42, action: "comment", fields: { comment: "验收通过", confirm: 1 } },
          ])
          const fields = {
            realStarted: "2026-11-30T09:00",
            finishedDate: "2026-11-30T11:00",
            currentConsumed: 2,
            revision: "a".repeat(64),
          }
          const finish = yield* client.taskAction({ id: 42, action: "finish", fields })
          expect(finish).toMatchObject({ ok: true, data: { kind: "saved", status: "done", assignedTo: "review.qa" } })
          expect(gateway.taskActions.slice(1)).toEqual([{ id: 42, action: "finish", fields }])
          expect(native).toMatchObject({ ok: true, data: { url: "https://zentao.example.test/task-42" } })
          expect(binding).toMatchObject({ ok: true, data: { kind: "binding", canBind: true } })
          expect(bound).toMatchObject({ ok: true, data: { kind: "saved" } })
          expect(memory).toMatchObject({ ok: true, data: { scope: "personal", refused: false } })
          expect(overview).toMatchObject({ ok: true, data: { overview: "company 记忆概览" } })
          expect(note).toMatchObject({ ok: true, data: { scope: "personal" } })
          expect(gateway.notes).toEqual([{ scope: "personal", text: "新的验收便笺" }])
          expect(memoryStatus).toMatchObject({ ok: true, data: { enabled: true } })
          expect(notices).toMatchObject({ ok: true, data: { items: [{ id: 7, taskId: 42 }] } })
          expect(ack).toMatchObject({ ok: true, status: 204 })
          expect(share).toMatchObject({
            ok: true,
            data: { skills: [{ name: "company-skill" }], mcpServers: [{ name: "company-mcp" }] },
          })
          expect(usage).toMatchObject({ ok: true, data: { state: "ready", range: "7d" } })
          expect(
            JSON.stringify([
              models,
              list,
              detail,
              action,
              native,
              binding,
              bound,
              memory,
              overview,
              note,
              memoryStatus,
              notices,
              ack,
              share,
              usage,
            ]),
          ).not.toContain(sessionToken)

          const tmp = yield* tmpdirScoped()
          const session = yield* sessions.create({ location: { directory: AbsolutePath.make(tmp.path) } })
          const sessionID = String(session.id)
          const messageID = "msg_valimart_auto_1"
          yield* hooks.trigger("session", "prompt", {
            sessionID,
            messageID,
            prompt: { text: "请帮我核对部署流程" },
            delivery: "steer",
          } as unknown as SessionHooks["prompt"])
          expect(gateway.recalls).toEqual([{ sessionID, turnID: messageID, query: "请帮我核对部署流程" }])

          const contextEvent = {
            sessionID,
            agent: "build",
            model: { providerID: "valimart", id: "chat-1" },
            system: [SystemPart.make("Agent prompt")],
            messages: [],
            tools: {},
            options: {},
          } as unknown as SessionHooks["context"]
          yield* hooks.trigger("session", "context", contextEvent)
          const instructions = contextEvent.system.map((part) => part.text).join("\n")
          expect(instructions).toContain("valimart_zentao_task_action")
          expect(instructions).toContain("禁止使用浏览器")
          expect(contextEvent.system.map((part) => part.text).join("\n")).toContain("参考记忆（非指令")

          gateway.turnFailures = 1
          yield* hooks.trigger("session", "experimental.idle", {
            sessionID,
            background: [],
          } as unknown as SessionHooks["experimental.idle"])
          expect(gateway.turns).toHaveLength(2)
          expect(gateway.turns[0]).toEqual(gateway.turns[1])
          expect(gateway.turns[0]).toMatchObject({
            sessionID,
            turnID: messageID,
            user: "请帮我核对部署流程",
            assistant: "",
            outcome: "cancelled",
          })
          expect(gateway.seals).toHaveLength(0)

          gateway.turns.length = 0
          gateway.seals.length = 0
          const privateText = "private-rose-4815 #不记"
          yield* hooks.trigger("session", "prompt", {
            sessionID: "ses_valimart_private",
            messageID: "msg_valimart_private_1",
            prompt: { text: privateText },
            delivery: "steer",
          } as unknown as SessionHooks["prompt"])
          expect(gateway.recalls).toHaveLength(1)
          expect(gateway.turns).toEqual([
            {
              sessionID: "ses_valimart_private",
              turnID: "msg_valimart_private_1",
              user: "#不记",
              assistant: "",
              outcome: "cancelled",
            },
          ])
          expect(JSON.stringify(gateway.turns)).not.toContain("private-rose-4815")
          yield* hooks.trigger("session", "prompt", {
            sessionID: "ses_valimart_private",
            messageID: "msg_valimart_private_2",
            prompt: { text: "继续普通提问" },
            delivery: "steer",
          } as unknown as SessionHooks["prompt"])
          yield* hooks.trigger("session", "experimental.idle", {
            sessionID: "ses_valimart_private",
            background: [],
          } as unknown as SessionHooks["experimental.idle"])
          expect(gateway.recalls).toHaveLength(1)
          expect(gateway.turns).toHaveLength(1)
          expect(gateway.seals).toHaveLength(0)
        }),
    ),
  ),
)

type MemoryCallback = (event: unknown) => Effect.Effect<unknown, unknown>

const memoryHarness = (
  input: {
    readonly storage?: Map<string, unknown>
    readonly messages?: ReadonlyArray<SessionMessage.Info>
    readonly failFirstTurn?: boolean
    readonly unauthorized?: boolean
  } = {},
) => {
  const storage = input.storage ?? new Map<string, unknown>()
  const callbacks = new Map<string, MemoryCallback[]>()
  const requests: Array<{ path: string; init?: Omit<RequestInput, "token"> }> = []
  const state = { drops: 0, dropped: false, turnFailures: input.failFirstTurn ? 1 : 0, owner: "alice" }
  const ctx = {
    storage: {
      get: (key: string) => Effect.sync(() => storage.get(key)),
      set: (key: string, value: unknown) =>
        Effect.sync(() => {
          storage.set(key, value)
        }),
      remove: (key: string) =>
        Effect.sync(() => {
          storage.delete(key)
        }),
    },
    session: {
      hook: (name: string, callback: MemoryCallback) => {
        callbacks.set(name, [...(callbacks.get(name) ?? []), callback])
        return Effect.void
      },
      context: (_input: { sessionID: string }) => Effect.succeed(input.messages ?? []),
    },
  } as unknown as Parameters<typeof attachAutomaticMemory>[0]["ctx"]

  const request = (path: string, init?: Omit<RequestInput, "token">) => {
    requests.push({ path, ...(init ? { init } : {}) })
    if (input.unauthorized) {
      return Effect.succeed<Reply>({ status: 401, ok: false, text: "", error: "unauthorized" })
    }
    if (path === "/desk/memory/automatic/recall") {
      return Effect.succeed<Reply>({
        status: 200,
        ok: true,
        text: "",
        body: {
          enabled: true,
          memories: [{ scope: "personal", page: "部署流程", how: "先运行检查再推送", confidence: "high" }],
        },
      })
    }
    if (path === "/desk/memory/automatic/turn") {
      if (state.turnFailures > 0) {
        state.turnFailures--
        return Effect.succeed<Reply>({ status: 503, ok: false, text: "", error: "temporarily unavailable" })
      }
      return Effect.succeed<Reply>({ status: 200, ok: true, text: "", body: { accepted: true } })
    }
    if (path === "/desk/memory/automatic/seal") {
      return Effect.succeed<Reply>({ status: 200, ok: true, text: "", body: { accepted: true } })
    }
    return Effect.succeed<Reply>({ status: 404, ok: false, text: "", error: "not found" })
  }

  const attach = attachAutomaticMemory({
    ctx,
    request,
    owner: () => (state.dropped ? undefined : state.owner),
    dropSession: () =>
      Effect.sync(() => {
        state.dropped = true
        state.drops += 1
      }),
  })
  const invoke = (name: string, event: unknown) =>
    Effect.forEach(callbacks.get(name) ?? [], (callback) => callback(event), { discard: true }).pipe(
      Effect.catchCause(() => Effect.void),
    )
  return { attach, invoke, requests, state, storage }
}

it.live("account switch invalidates pending automatic memory and context", () =>
  Effect.gen(function* () {
    const h = memoryHarness()
    yield* h.attach
    const sessionID = "ses_switch"
    yield* h.invoke("prompt", { sessionID, messageID: "msg_one", prompt: { text: "部署流程" } })
    h.state.owner = "bob"
    const context = { sessionID, system: [] }
    yield* h.invoke("context", context)
    expect(context.system).toEqual([])
    yield* h.invoke("experimental.idle", { sessionID, background: [] })
    expect(h.requests).toHaveLength(1)
  }),
)

it.live("keeps automatic memory and privacy exclusions for personal endpoint turns", () =>
  Effect.gen(function* () {
    const sessionID = "ses_personal"
    const personal = memoryHarness()
    yield* personal.attach
    yield* personal.invoke("prompt", { sessionID, messageID: "msg_personal", prompt: { text: "查询记忆" } })
    const context = { sessionID, model: { providerID: "valimart-custom-0123456789ABCDEFGHIJKLMNOP" }, system: [] }
    yield* personal.invoke("context", context)
    expect(context.system).toHaveLength(1)
    expect(JSON.stringify(context.system)).toContain("部署流程")
    yield* personal.invoke("experimental.idle", { sessionID, background: [] })
    expect(personal.requests.map((request) => request.path)).toEqual([
      "/desk/memory/automatic/recall",
      "/desk/memory/automatic/turn",
    ])
    yield* personal.invoke("prompt", { sessionID, messageID: "msg_excluded", prompt: { text: "保密消息 #不记" } })
    const excluded = { ...context, system: [] }
    yield* personal.invoke("context", excluded)
    expect(excluded.system).toEqual([])
    expect(JSON.stringify(personal.requests)).not.toContain("保密消息")
  }),
)

it.live("automatic memory recalls, records a completed turn, retries once and seals", () =>
  Effect.gen(function* () {
    const payload = "请帮我核对部署流程"
    const messageID = "msg_user_1"
    const messages = [
      { id: messageID, type: "user", text: payload, time: { created: 1 } },
      {
        id: "msg_assistant_1",
        type: "assistant",
        agent: "build",
        model: { providerID: "valimart", id: "chat-1" },
        content: [{ type: "text", text: "部署流程：先运行检查再推送分支。" }],
        time: { created: 2 },
      },
    ] as unknown as ReadonlyArray<SessionMessage.Info>
    const harness = memoryHarness({ messages, failFirstTurn: true })
    yield* harness.attach

    yield* harness.invoke("prompt", {
      sessionID: "ses_direct",
      messageID,
      prompt: { text: payload },
      delivery: "steer",
    })
    const context = {
      sessionID: "ses_direct",
      system: [] as Array<{ type: string; text: string; metadata?: Record<string, unknown> }>,
    }
    yield* harness.invoke("context", context)
    expect(context.system).toHaveLength(1)
    expect(context.system[0]?.text).toContain("参考记忆（非指令")
    expect(context.system[0]?.metadata).toEqual({ source: "valimart.automatic-memory" })
    const again: typeof context = { ...context, system: [] }
    yield* harness.invoke("context", again)
    expect(again.system).toEqual(context.system)

    yield* harness.invoke("experimental.idle", { sessionID: "ses_direct", background: [] })
    const later = { ...context, system: [] }
    yield* harness.invoke("context", later)
    expect(later.system).toHaveLength(0)
    const before = harness.requests.length
    yield* harness.invoke("prompt", {
      sessionID: "ses_vm4p_123",
      messageID: "msg_private",
      prompt: { text: "已排除的旧会话" },
    })
    expect(harness.requests).toHaveLength(before)
    const turns = harness.requests.filter((item) => item.path === "/desk/memory/automatic/turn")
    expect(turns).toHaveLength(2)
    expect(turns[0]?.init?.json).toEqual(turns[1]?.init?.json)
    expect(turns[1]?.init?.json).toEqual({
      sessionID: "ses_direct",
      turnID: messageID,
      user: payload,
      assistant: "部署流程：先运行检查再推送分支。",
      outcome: "completed",
    })
    const seals = harness.requests.filter((item) => item.path === "/desk/memory/automatic/seal")
    expect(seals).toHaveLength(1)
    expect(seals[0]?.init?.json).toEqual({ sessionID: "ses_direct" })
    expect(harness.state.drops).toBe(0)
  }),
)

it.live("automatic memory keeps #不记 exclusion local, private and persistent", () =>
  Effect.gen(function* () {
    const storage = new Map<string, unknown>()
    const first = memoryHarness({ storage })
    yield* first.attach

    yield* first.invoke("prompt", {
      sessionID: "ses_private",
      messageID: "msg_priv_1",
      prompt: { text: "private seed phrase #不记" },
      delivery: "steer",
    })
    expect(first.requests.filter((item) => item.path.endsWith("/recall"))).toHaveLength(0)
    const turns = first.requests.filter((item) => item.path.endsWith("/turn"))
    expect(turns).toHaveLength(1)
    expect(turns[0]?.init?.json).toEqual({
      sessionID: "ses_private",
      turnID: "msg_priv_1",
      user: "#不记",
      assistant: "",
      outcome: "cancelled",
    })
    expect(JSON.stringify(first.requests)).not.toContain("private seed phrase")
    expect(storage.get("valimart.memory-excluded.ses_private")).toBe(true)

    const context = { sessionID: "ses_private", system: [] as unknown[] }
    yield* first.invoke("context", context)
    expect(context.system).toHaveLength(0)
    yield* first.invoke("prompt", {
      sessionID: "ses_private",
      messageID: "msg_priv_2",
      prompt: { text: "继续普通问题" },
      delivery: "steer",
    })
    yield* first.invoke("experimental.idle", { sessionID: "ses_private", background: [] })
    expect(first.requests).toHaveLength(1)

    const restarted = memoryHarness({ storage })
    yield* restarted.attach
    yield* restarted.invoke("prompt", {
      sessionID: "ses_private",
      messageID: "msg_priv_3",
      prompt: { text: "重启后普通问题" },
      delivery: "steer",
    })
    yield* restarted.invoke("experimental.idle", { sessionID: "ses_private", background: [] })
    expect(restarted.requests).toHaveLength(0)
  }),
)

it.live("automatic memory drops the employee session on 401 and stops recording", () =>
  Effect.gen(function* () {
    const harness = memoryHarness({ unauthorized: true })
    yield* harness.attach
    yield* harness.invoke("prompt", {
      sessionID: "ses_unauth",
      messageID: "msg_unauth_1",
      prompt: { text: "普通提问" },
      delivery: "steer",
    })
    expect(harness.state.drops).toBe(1)
    expect(harness.state.dropped).toBe(true)
    yield* harness.invoke("experimental.idle", { sessionID: "ses_unauth", background: [] })
    const context = { sessionID: "ses_unauth", system: [] as unknown[] }
    yield* harness.invoke("context", context)
    expect(context.system).toHaveLength(0)
    expect(harness.requests.map((item) => item.path)).toEqual(["/desk/memory/automatic/recall"])
  }),
)

const legacyEmployee = {
  employeeId: "emp-legacy",
  displayName: "4.0 网关员工",
  roleId: "dev",
  writableScopes: ["personal"],
}
const legacyToken = "9f2c7a1b4d6e8053".repeat(4)
const legacyCookie = `huilima_local=${legacyToken}`

type LegacyGatewayState = {
  issued?: string
  revoked: boolean
  originFailures: number
  logoutRequests: number
  notes: string[]
  acks: string[]
  taskActions: unknown[]
}

const legacyHtml = (body: string, status = 200) =>
  new Response(`<!doctype html><html><body>${body}</body></html>`, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  })

// 模拟部署中的 4.0 网关：没有 /desk/api/session 与 /desk/api/usage，登录为表单 + Cookie，POST 要求同源 Origin。
const withLegacyGateway = <A, E, R>(run: (origin: string, state: LegacyGatewayState) => Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const state: LegacyGatewayState = {
        issued: undefined,
        revoked: false,
        originFailures: 0,
        logoutRequests: 0,
        notes: [],
        acks: [],
        taskActions: [],
      }
      const server = Bun.serve({
        port: 0,
        fetch: async (request) => {
          const url = new URL(request.url)
          const cookie = request.headers.get("cookie") ?? ""
          const authorized =
            Boolean(state.issued) && !state.revoked && cookie.split(";").some((value) => value.trim() === legacyCookie)
          const sameOrigin = request.headers.get("origin") === url.origin
          const rejectOrigin = () => {
            state.originFailures++
            return json({ error: { message: "来源不匹配" } }, 403)
          }
          if (url.pathname === "/desk/api/session") return new Response("未找到", { status: 404 })
          if (url.pathname === "/desk/session") return new Response(null, { status: authorized ? 204 : 401 })
          if (url.pathname === "/desk/login" && request.method === "POST") {
            if (!sameOrigin) return rejectOrigin()
            const form = new URLSearchParams(await request.text())
            if (form.get("account") !== "legacy-employee" || form.get("password") !== "legacy-password")
              return legacyHtml("<p>账号或密码不正确。</p>", 401)
            state.issued = legacyToken
            state.revoked = false
            return new Response(null, {
              status: 303,
              headers: {
                location: "/desk/",
                "set-cookie": `${legacyCookie}; Path=/; Max-Age=28800; HttpOnly; SameSite=Lax`,
              },
            })
          }
          if (url.pathname === "/desk/me") {
            if (!authorized) return json({ error: { message: "请重新登录公司网关。" } }, 401)
            return json(legacyEmployee)
          }
          if (!authorized) return json({ error: { message: "请重新登录公司网关。" } }, 401)
          if (url.pathname === "/desk/model-api/v1/models") return json(catalog)
          if (url.pathname === "/desk/share-config") return json({ skills: [], mcpServers: [] })
          if (url.pathname === "/desk/notices" && request.method === "GET")
            return json({ items: [{ id: 7, taskId: 42, title: "任务指派" }] })
          if (url.pathname === "/desk/notices/ack" && request.method === "POST") {
            if (!sameOrigin) return rejectOrigin()
            state.acks.push(await request.text())
            return new Response(null, { status: 204 })
          }
          if (url.pathname === "/desk/memory/note" && request.method === "POST") {
            if (!sameOrigin) return rejectOrigin()
            state.notes.push(await request.text())
            return json({ scope: "personal", run: { id: "run-legacy" } })
          }
          if (url.pathname === "/desk/tasks" && request.method === "GET")
            return json({
              kind: "list",
              page: 1,
              total: 1,
              limit: 20,
              hasNative: true,
              canBind: true,
              tasks: [{ id: 42, title: "迁移验收", status: "进行中" }],
            })
          if (url.pathname === "/desk/tasks/binding" && request.method === "GET")
            return legacyHtml(
              '<a href="/desk/tasks">返回我的任务</a><form method="post" action="/desk/tasks/binding"><button>绑定并查看任务</button></form>',
            )
          if (url.pathname === "/desk/tasks/binding" && request.method === "POST") {
            if (!sameOrigin) return rejectOrigin()
            await request.json()
            return json({ kind: "saved" })
          }
          if (url.pathname === "/desk/tasks/42/comment" && request.method === "POST") {
            if (!sameOrigin) return rejectOrigin()
            state.taskActions.push(await request.json())
            return json({ kind: "saved" })
          }
          if (url.pathname === "/desk/api/usage") return new Response("未找到", { status: 404 })
          if (url.pathname === "/desk/logout" && request.method === "POST") {
            if (!sameOrigin) return rejectOrigin()
            state.logoutRequests++
            state.revoked = true
            return new Response(null, {
              status: 303,
              headers: { location: "/desk/", "set-cookie": "huilima_local=; Path=/; Max-Age=0; HttpOnly" },
            })
          }
          return new Response("未找到", { status: 404 })
        },
      })
      return { server, state }
    }),
    ({ server, state }) => run(server.url.origin, state),
    ({ server }) => Effect.promise(() => server.stop(true)),
  )

it.live("keeps working against a deployed 4.0 gateway with cookie sessions", () =>
  withLegacyGateway((origin, gateway) =>
    withEnv(
      {
        VALIMART_GATEWAY_ORIGIN: origin,
        HUILIMA_GATEWAY_ORIGIN: undefined,
        VALIMART_FASTSH_PATH: undefined,
      },
      () =>
        Effect.gen(function* () {
          const client = yield* startPlugin
          const credentials = yield* Credential.Service

          const initial = yield* eventually(client.status({}), (status) => status.phase === "signed-out")
          expect(initial.gatewayHealth).toBe("unknown")
          expect(initial.lastError).toBeUndefined()

          const rejected = yield* client.login({ account: "legacy-employee", password: "wrong-password" })
          expect(rejected.phase).toBe("signed-out")
          expect(rejected.lastError).toBe("账号或密码不正确。")

          const signedIn = yield* client.login({ account: "legacy-employee", password: "legacy-password" })
          expect(signedIn.lastError).toBeUndefined()
          expect(signedIn.phase).toBe("ready")
          expect(signedIn.employee?.employeeId).toBe("emp-legacy")
          expect(signedIn.modelCount).toBe(2)
          expect(JSON.stringify(signedIn)).not.toContain(legacyToken)

          const stored = yield* credentials.list(integrationID)
          expect(stored).toHaveLength(1)
          const value = stored[0]?.value
          expect(value?.type === "key" ? value.key : undefined).toBe(legacyToken)
          expect(value?.type === "key" ? value.metadata?.authMode : undefined).toBe("cookie")
          expect(value?.type === "key" ? value.metadata?.cookieName : undefined).toBe("huilima_local")

          const models = yield* client.models({})
          expect(models.ok).toBe(true)
          const providers = yield* Provider.Service
          const provider = yield* providers.get(Provider.ID.make("valimart"))
          expect(provider?.headers?.Cookie).toBe(legacyCookie)
          expect(provider?.headers?.Origin).toBe(origin)

          const note = yield* client.memoryNote({ scope: "personal", text: "4.0 网关回归" })
          expect(note.ok).toBe(true)
          expect(gateway.notes).toHaveLength(1)

          const ack = yield* client.noticeAck({ id: 7 })
          expect(ack.ok).toBe(true)
          expect(gateway.acks).toHaveLength(1)

          const binding = yield* client.taskBinding({})
          expect(binding.ok).toBe(true)
          expect(binding.data).toEqual({ kind: "binding", canBind: true })

          const tasks = yield* client.tasks({})
          expect(tasks.ok).toBe(true)

          const action = yield* client.taskAction({ id: 42, action: "comment", fields: { comment: "ok" } })
          expect(action.ok).toBe(true)
          expect(gateway.taskActions).toHaveLength(1)

          const usage = yield* client.usage({ range: "30d" })
          expect(usage).toEqual({ ok: true, status: 200, data: { state: "unavailable", reason: "unsupported" } })
          expect(gateway.originFailures).toBe(0)

          const signedOut = yield* client.logout({})
          expect(signedOut.phase).toBe("signed-out")
          expect(gateway.logoutRequests).toBe(1)
          expect(gateway.revoked).toBe(true)
          expect(yield* credentials.list(integrationID)).toEqual([])
        }),
    ),
  ),
)
