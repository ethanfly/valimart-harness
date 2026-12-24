import { expect, test } from "bun:test"
import { TextareaRenderable } from "@opentui/core"
import { createAppFixture } from "./fixture/app"
import { tmpdir } from "./fixture/fixture"
import { directory, json } from "./fixture/tui-client"

const location = { directory, project: { id: "proj_test", directory, canonical: directory } }

const model = (id: string, name: string, input: number) => ({
  id,
  modelID: id,
  providerID: "opencode",
  name,
  status: "active",
  enabled: true,
  cost: [{ input, output: input * 5, cache: { read: 0, write: 0 } }],
  capabilities: { input: ["text"], output: ["text"], reasoning: false, toolCall: true, attachment: false },
  limit: { context: 1_000_000, output: 64_000 },
  variants: [],
  time: { released: 1 },
})

test("routes historical public budgets to the Valimart picker without showing subscription actions", async () => {
  await using state = await tmpdir()
  const session = {
    id: "ses_usage_limits",
    projectID: "proj_test",
    location: { directory },
    title: "Usage limits",
    agent: "build",
    model: { providerID: "opencode", id: "gpt-5.6-sol" },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 1, updated: 1 },
  }
  const resetsAt = "2026-11-01T00:00:00.000Z"
  // One request that fills Sol's context costs $4, so the $6 left won't cover three.
  const limits = {
    workspace: { id: "wrk_1", name: "Acme", usageURL: "https://opencode.ai/wrk_1/activity/overview" },
    budgets: [
      {
        id: "picked",
        limit: 50,
        spent: 44,
        scope: "each",
        per: "set",
        coverage: "models",
        models: [
          { providerID: "opencode", modelID: "gpt-5.6-sol", name: "GPT 5.6 Sol" },
          { providerID: "opencode", modelID: "claude-opus-5", name: "Claude Opus 5" },
        ],
        vendors: [],
        picked: true,
        shared: false,
        resetsAt: Date.parse(resetsAt),
      },
    ],
  }
  await using setup = await createAppFixture({
    width: 110,
    height: 36,
    state: state.path,
    args: { sessionID: session.id },
    config: { animations: false, tabs: { mode: "off" }, experimental: { "new-designs": true } },
    fetch: (url) => {
      if (url.pathname === "/api/session") return json({ data: [session], cursor: {} })
      if (url.pathname === `/api/session/${session.id}`) return json({ data: session })
      if (url.pathname === `/api/session/${session.id}/message`)
        return json({
          data: [
            {
              id: "msg_refused",
              type: "assistant",
              agent: "build",
              model: session.model,
              content: [],
              finish: "error",
              error: {
                type: "provider.model-budget-limit",
                message: "You've reached the spend limit for this model. Switch models to keep going.",
                status: 429,
                response: {
                  body: JSON.stringify({
                    type: "error",
                    error: { type: "BudgetLimitError", message: "A budget policy for this model has been reached." },
                    metadata: { coverage: "models", resetsAt },
                  }),
                },
              },
              time: { created: 2, completed: 3 },
            },
            { id: "msg_user", type: "user", text: "Refactor the parser", time: { created: 1 } },
          ],
          cursor: {},
        })
      if ([`/api/session/${session.id}/inbox`, `/api/session/${session.id}/permission`].includes(url.pathname))
        return json({ data: [] })
      if (url.pathname === "/api/agent")
        return json({ location, data: [{ id: "build", mode: "primary", hidden: false, permissions: [] }] })
      if (url.pathname === "/api/provider")
        return json({
          location,
          data: [
            { id: "valimart", name: "Company" },
            { id: "opencode", integrationID: "opencode", name: "OpenCode" },
          ],
        })
      if (url.pathname === "/api/model")
        return json({
          location,
          data: [
            { ...model("company", "Company model", 1), providerID: "valimart" },
            model("gpt-5.6-sol", "GPT 5.6 Sol", 4),
            model("claude-opus-5", "Claude Opus 5", 5),
          ],
        })
      if (url.pathname === "/api/integration")
        return json({
          location,
          data: [
            {
              id: "opencode",
              name: "OpenCode Console",
              methods: [],
              connections: [{ type: "credential", method: "oauth", id: "cred_console", label: "Acme" }],
            },
          ],
        })
      if (url.pathname === "/api/experimental/usage/limits") return json({ location, data: limits })
      return undefined
    },
  })

  await setup.ready
  await setup.waitForFrame((frame) => frame.includes("Refactor the parser"))
  await setup.waitForFrame((frame) => frame.includes("Request failed. Use /models to switch."))
  expect(setup.captureCharFrame()).not.toMatch(/OpenCode (Go|Console)|Running low|usage limit reached|\$6 left/i)
  await setup.mockInput.typeText("/models")
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes("Search models") && frame.includes("Company model"))
  expect(setup.captureCharFrame()).not.toMatch(/Claude Opus|GPT 5.6 Sol|usage ctrl|per 1M/)
})

test("a Go-active refusal points at the model picker", async () => {
  await using state = await tmpdir()
  const session = {
    id: "ses_go_active",
    projectID: "proj_test",
    location: { directory },
    title: "Go active",
    agent: "build",
    model: { providerID: "opencode", id: "gpt-5.6-sol" },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 1, updated: 1 },
  }
  await using setup = await createAppFixture({
    width: 110,
    height: 30,
    state: state.path,
    args: { sessionID: session.id },
    config: { animations: false, tabs: { mode: "off" }, experimental: { "new-designs": true } },
    fetch: (url) => {
      if (url.pathname === "/api/session") return json({ data: [session], cursor: {} })
      if (url.pathname === `/api/session/${session.id}`) return json({ data: session })
      if (url.pathname === `/api/session/${session.id}/message`)
        return json({
          data: [
            {
              id: "msg_go_active",
              type: "assistant",
              agent: "build",
              model: session.model,
              content: [],
              finish: "error",
              error: {
                type: "provider.go-active",
                message: "OpenCode Go is active. Switch to an OpenCode Go model to keep going.",
                status: 429,
              },
              time: { created: 2, completed: 3 },
            },
            { id: "msg_user", type: "user", text: "Refactor the parser", time: { created: 1 } },
          ],
          cursor: {},
        })
      if ([`/api/session/${session.id}/inbox`, `/api/session/${session.id}/permission`].includes(url.pathname))
        return json({ data: [] })
      if (url.pathname === "/api/agent")
        return json({ location, data: [{ id: "build", mode: "primary", hidden: false, permissions: [] }] })
      if (url.pathname === "/api/provider")
        return json({
          location,
          data: [
            { id: "valimart", name: "Company" },
            { id: "opencode", integrationID: "opencode", name: "OpenCode" },
          ],
        })
      if (url.pathname === "/api/model")
        return json({
          location,
          data: [
            { ...model("company", "Company model", 1), providerID: "valimart" },
            model("gpt-5.6-sol", "GPT 5.6 Sol", 4),
          ],
        })
      if (url.pathname === "/api/experimental/usage/limits")
        return json({
          location,
          data: {
            workspace: { id: "wrk_1", name: "Acme", usageURL: "https://opencode.ai/wrk_1/activity/overview" },
            budgets: [],
          },
        })
      return undefined
    },
  })

  await setup.ready
  await setup.waitForFrame((frame) => frame.includes("Refactor the parser"))
  await setup.waitForFrame((frame) => frame.includes("Request failed. Use /models to switch."))
  expect(setup.captureCharFrame()).not.toMatch(/opencode (go|console)|subscribe/i)
})

test("workbench keeps only the latest employee usage range and supports retry", async () => {
  const slow = Promise.withResolvers<Response>()
  const ranges: string[] = []
  const usage = (range: string, requestCount: number) =>
    json({
      output: {
        ok: true,
        status: 200,
        data: {
          state: "ready",
          range,
          totals: { requestCount, inputTokens: 456, usageRequestCount: 2 },
          byModel: [{ model: "Company model", protocol: "responses", requestCount }],
        },
      },
    })
  await using setup = await createAppFixture({
    width: 112,
    height: 34,
    fetch: async (url, request) => {
      if (url.pathname === "/api/agent")
        return json({ location, data: [{ id: "build", mode: "primary", hidden: false, permissions: [] }] })
      if (url.pathname === "/api/rpc/valimart.harness/status")
        return json({ output: { phase: "ready", gatewayHealth: "ready", modelCount: 1, noticeCount: 0 } })
      if (url.pathname !== "/api/rpc/valimart.harness/usage") return
      const { input } = (await request.json()) as { input: { range: string } }
      ranges.push(input.range)
      if (ranges.length === 2) return slow.promise
      if (ranges.length === 4) return json({ output: { ok: false, status: 503, message: "账本读取失败" } })
      return usage(input.range, ranges.length === 1 ? 87 : ranges.length === 3 ? 42 : 99)
    },
  })
  await setup.ready
  await setup.waitFor(() => setup.renderer.currentFocusedEditor instanceof TextareaRenderable)
  await setup.mockInput.typeText("/valimart")
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes("公司工作台"))
  setup.mockInput.pressKey("7")
  await setup.waitForFrame(
    (frame) => frame.includes("近 30 天汇总") && frame.includes("请求次数") && frame.includes("87"),
  )
  setup.mockInput.pressKey("t")
  await setup.waitForFrame((frame) => frame.includes("全部历史") && frame.includes("正在读取模型用量"))
  expect(setup.captureCharFrame()).not.toContain("87")
  setup.mockInput.pressKey("t")
  await setup.waitForFrame((frame) => frame.includes("近 7 天汇总") && frame.includes("42"))
  slow.resolve(usage("all", 1638))
  await setup.mockInput.typeText("t")
  await setup.waitForFrame((frame) => frame.includes("账本读取失败"))
  expect(setup.captureCharFrame()).not.toMatch(/1638|请求次数|近 30 天汇总/)
  setup.mockInput.pressKey("r")
  await setup.waitForFrame((frame) => frame.includes("近 30 天汇总") && frame.includes("99"))
  expect(ranges).toEqual(["30d", "all", "7d", "30d", "30d"])
  expect(setup.captureCharFrame()).not.toMatch(/OpenCode|账本读取失败|1638/)
})
