import { expect } from "bun:test"
import path from "node:path"
import { Valimart } from "@opencode/schema/valimart"
import { Effect, Schema } from "effect"
import { eventually } from "../../core/test/lib/eventually"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { serveRoutes } from "./fixture/routes"

it.live(
  "updates personal models across projects without exporting endpoint secrets",
  () =>
    Effect.gen(function* () {
      const first = yield* tmpdirScoped()
      const second = yield* tmpdirScoped()
      const server = yield* serveRoutes({
        database: { path: ":memory:" },
        config: { directory: first.path, project: false },
        fs: { filewatcher: false },
        models: { fetch: false },
      })
      yield* server.pluginsLoaded(first.path)
      yield* server.pluginsLoaded(second.path)
      const key = crypto.randomUUID()
      const request = (directory: string, path: string, input?: Valimart.EndpointRequest) =>
        Effect.promise(async () => {
          const url = new URL(path, "http://localhost")
          url.searchParams.set("location[directory]", directory)
          const response = await server.fetch(
            url,
            input && {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ input }),
            },
          )
          expect(response.status).toBe(200)
          const text = await response.text()
          expect(text.includes(key)).toBe(false)
          return text
        })
      const endpoints = "/api/rpc/valimart.harness/endpoints"
      const created = yield* request(first.path, endpoints, {
        action: "save",
        name: "Test endpoint",
        baseURL: "http://localhost:11822/v1",
        protocol: "responses",
        apiKey: key,
        models: ["private-model"],
      })
      const saved = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ output: Valimart.EndpointResult })))(
        created,
      )
      const id = saved.output.items[0]!.id
      expect(yield* request(second.path, endpoints, { action: "list" })).toBe(created)
      for (const directory of [first.path, second.path]) {
        expect(yield* request(directory, "/api/provider")).toContain(id)
        expect(yield* request(directory, "/api/provider/" + id)).toContain(id)
        expect(yield* request(directory, "/api/model")).toContain("private-model")
        expect(yield* request(directory, "/api/model/default")).toContain("private-model")
      }
      expect(yield* request(first.path, "/api/credential")).not.toContain("valimart.endpoints")
      yield* request(second.path, endpoints, { action: "delete", id })
      expect(yield* request(first.path, "/api/model")).not.toContain("private-model")
    }),
  15_000,
)

it.live(
  "routes direct chat, responses and messages requests to the selected endpoint",
  () =>
    Effect.gen(function* () {
      const home = yield* tmpdirScoped()
      const server = yield* serveRoutes({
        database: { path: ":memory:" },
        config: { directory: home.path, project: false },
        fs: { filewatcher: false },
        models: { fetch: false },
      })
      yield* server.pluginsLoaded(home.path)
      const key = crypto.randomUUID()
      const companyToken = crypto.randomUUID()
      const marker = crypto.randomUUID()
      const memory = { queries: [] as string[], turns: [] as string[], seals: 0 }
      const gateway = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
          const route = new URL(request.url).pathname
          const employee = { employeeId: "test", displayName: "Test", roleId: "test", writableScopes: ["personal"] }
          if (route === "/desk/api/session" && request.method === "POST")
            return Response.json({ employee, token: companyToken, expiresAt: Date.now() + 60000 })
          if (request.headers.get("x-valimart-session") !== companyToken) return Response.json({}, { status: 401 })
          if (route === "/desk/api/session") return Response.json({ employee, expiresAt: Date.now() + 60000 })
          if (route === "/desk/notices") return Response.json({ notices: [], total: 0 })
          if (route === "/desk/share-config")
            return Response.json({
              skills: [],
              mcpServers: [{ name: "shared-without-headers", type: "http", url: new URL("/mcp", request.url).href }],
            })
          if (route === "/desk/model-api/v1/models")
            return Response.json({
              object: "list",
              status: "ready",
              default: "team",
              data: [{ id: "team", name: "Team", protocol: "chat-completions", protocols: ["chat-completions"] }],
            })
          if (route === "/desk/memory/automatic/recall") {
            memory.queries.push(await request.text())
            return Response.json({
              enabled: true,
              memories: [{ scope: "personal", page: "Test", how: marker, confidence: "high" }],
            })
          }
          if (route === "/desk/memory/automatic/turn") {
            memory.turns.push(await request.text())
            return Response.json({ accepted: true })
          }
          if (route === "/desk/memory/automatic/seal") {
            memory.seals++
            return Response.json({ accepted: true })
          }
          return Response.json({}, { status: 404 })
        },
      })
      yield* Effect.addFinalizer(() => Effect.promise(() => gateway.stop(true)))
      const calls: {
        route: string
        auth: boolean
        isolated: boolean
        model: string
        recalled: boolean
        effort: { chat?: string; responses?: string; thinking?: string; output?: string }
      }[] = []
      const endpoint = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
          const route = new URL(request.url).pathname
          const payload = await request.text()
          const body = JSON.parse(payload) as {
            model: string
            reasoning_effort?: string
            reasoning?: { effort?: string }
            thinking?: { type?: string }
            output_config?: { effort?: string }
          }
          const auth = request.headers.get("authorization")
          const anthropic = request.headers.get("x-api-key")
          calls.push({
            route,
            model: body.model,
            effort: {
              chat: body.reasoning_effort,
              responses: body.reasoning?.effort,
              thinking: body.thinking?.type,
              output: body.output_config?.effort,
            },
            auth:
              body.model === "anonymous"
                ? !auth && !anthropic
                : route.endsWith("/messages")
                  ? anthropic === key
                  : auth === "Bearer " + key,
            recalled: payload.includes(marker),
            isolated:
              !request.headers.has("x-valimart-session") &&
              !request.headers.has("cookie") &&
              !payload.includes(companyToken),
          })
          const stream = (events: { type: string; [name: string]: unknown }[]) =>
            new Response(
              events.map((event) => "event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n").join(""),
              {
                headers: { "content-type": "text/event-stream" },
              },
            )
          if (route.endsWith("/responses"))
            return stream([
              { type: "response.output_item.added", item: { type: "message", id: "msg_1" } },
              { type: "response.output_text.delta", item_id: "msg_1", delta: "endpoint-answer" },
              {
                type: "response.output_item.done",
                item: { type: "message", id: "msg_1", content: [{ type: "output_text", text: "endpoint-answer" }] },
              },
              { type: "response.completed", response: { id: "resp_1" } },
            ])
          if (route.endsWith("/messages"))
            return stream([
              { type: "message_start", message: { usage: { input_tokens: 1, output_tokens: 0 } } },
              { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
              { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "endpoint-answer" } },
              { type: "content_block_stop", index: 0 },
              { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
              { type: "message_stop" },
            ])
          const chunk = (delta: Record<string, string>, reason: string | null) =>
            "data: " +
            JSON.stringify({
              id: "chatcmpl_ep",
              model: body.model,
              object: "chat.completion.chunk",
              created: 1,
              choices: [{ index: 0, delta, finish_reason: reason }],
            }) +
            "\n\n"
          return new Response(
            chunk({ role: "assistant", content: "endpoint-answer" }, null) + chunk({}, "stop") + "data: [DONE]\n\n",
            {
              headers: { "content-type": "text/event-stream" },
            },
          )
        },
      })
      yield* Effect.addFinalizer(() => Effect.promise(() => endpoint.stop(true)))
      const call = (path: string, body?: unknown) =>
        Effect.promise(async () => {
          const url = new URL(path, "http://localhost")
          url.searchParams.set("location[directory]", home.path)
          const result = await server.fetch(
            url,
            body
              ? {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify(body),
                }
              : undefined,
          )
          expect(result.status).toBe(200)
          return result.text()
        })
      const rpc = "/api/rpc/valimart.harness/"
      const origin = gateway.url.origin
      const configured = yield* call(rpc + "configure", { input: { origin } })
      expect(configured).toContain(origin)
      const signedIn = yield* call(rpc + "login", {
        input: { account: "test", password: crypto.randomUUID(), expectedOrigin: origin },
      })
      expect(signedIn).toContain('"phase":"ready"')
      expect(yield* call("/api/mcp")).toContain("shared-without-headers")
      expect(yield* call(rpc + "status", { input: {} })).toContain('"phase":"ready"')
      for (const path of [
        "/api/provider",
        "/api/provider/valimart",
        "/api/model",
        "/api/model/default",
        "/api/credential",
      ]) {
        const catalog = yield* call(path)
        expect(catalog.includes(companyToken)).toBe(false)
      }
      for (const [model, protocol, route, variant, effort] of [
        ["direct", "chat-completions", "/v1/chat/completions", "low", { chat: "low" }],
        ["responses", "responses", "/v1/responses", "max", { responses: "max" }],
        ["messages", "messages", "/v1/messages", "xhigh", { thinking: "adaptive", output: "xhigh" }],
        ["anonymous", "chat-completions", "/v1/chat/completions", undefined, {}],
        ["bare", "chat-completions", "/chat/completions", "none", { chat: "none" }],
        ["responses-off", "responses", "/v1/responses", "none", { responses: "none" }],
        ["messages-off", "messages", "/v1/messages", "none", { thinking: "disabled" }],
      ] as const) {
        const saved = yield* call("/api/rpc/valimart.harness/endpoints", {
          input: {
            action: "save",
            name: model,
            models: [model],
            baseURL: endpoint.url.origin + (model === "bare" ? route : ""),
            protocol,
            apiKey: model === "anonymous" ? undefined : key,
          },
        })
        const result = Schema.decodeUnknownSync(
          Schema.fromJsonString(Schema.Struct({ output: Valimart.EndpointResult })),
        )(saved)
        const providerID = result.output.items.find((item) => item.name === model)!.id
        const created = yield* call("/api/session", {
          title: "Endpoint check",
          location: { directory: home.path },
          model: { providerID, id: model, variant },
        })
        const { data } = Schema.decodeUnknownSync(
          Schema.fromJsonString(Schema.Struct({ data: Schema.Struct({ id: Schema.String }) })),
        )(created)
        yield* call("/api/session/" + data.id + "/prompt", {
          text: model === "bare" ? "private-prompt #不记" : "memory check " + model,
        })
        const messages = yield* eventually(
          call("/api/session/" + data.id + "/message"),
          (value) => value.includes("endpoint-answer") || value.includes('"error":{'),
        )
        expect(calls.find((item) => item.model === model)).toEqual({
          route,
          model,
          effort,
          auth: true,
          isolated: true,
          recalled: model !== "bare",
        })
        expect(messages.includes("endpoint-answer")).toBe(true)
      }
      yield* eventually(
        Effect.sync(() => memory.seals),
        (count) => count >= 6,
      )
      expect(memory.queries).toHaveLength(6)
      expect(memory.turns.filter((turn) => turn.includes("endpoint-answer"))).toHaveLength(6)
      expect(memory.turns.filter((turn) => turn.includes("#不记"))).toHaveLength(1)
      expect(JSON.stringify(memory)).not.toContain("private-prompt")
      expect(JSON.stringify(memory).includes(key)).toBe(false)
    }),
  45_000,
)

it.live(
  "retains personal endpoints across service restarts until they are deleted",
  () =>
    Effect.gen(function* () {
      const project = yield* tmpdirScoped()
      const key = crypto.randomUUID()
      const run = (input: Valimart.EndpointRequest) =>
        Effect.scoped(
          Effect.gen(function* () {
            const server = yield* serveRoutes({
              database: { path: path.join(project.path, "client.db") },
              config: { directory: project.path, project: false },
              fs: { filewatcher: false },
              models: { fetch: false },
            })
            yield* server.pluginsLoaded(project.path)
            const url = new URL("http://localhost/api/rpc/valimart.harness/endpoints")
            url.searchParams.set("location[directory]", project.path)
            const response = yield* Effect.promise(() =>
              server.fetch(url, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ input }),
              }),
            )
            const body = yield* Effect.promise(() => response.text())
            expect(response.status).toBe(200)
            expect(body.includes(key)).toBe(false)
            return Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ output: Valimart.EndpointResult })))(
              body,
            ).output
          }),
        )
      const created = yield* run({
        action: "save",
        name: "Local",
        baseURL: "https://models.example.com/responses",
        protocol: "responses",
        apiKey: key,
        models: ["private-model"],
        imageModels: ["private-model"],
      })
      const item = created.items[0]!
      expect(item).toMatchObject({
        hasKey: true,
        baseURL: "https://models.example.com/responses",
        imageModels: ["private-model"],
      })
      expect(yield* run({ action: "list" })).toEqual(created)
      expect((yield* run({ action: "delete", id: item.id })).items).toEqual([])
      expect((yield* run({ action: "list" })).items).toEqual([])
    }),
  30000,
)
