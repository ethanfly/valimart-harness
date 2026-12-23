import { expect, test } from "bun:test"
import { InputRenderable, TextareaRenderable } from "@opentui/core"
import { directory, json } from "./fixture/tui-client"
import { tmpdir } from "./fixture/fixture"
import { createAppFixture } from "./fixture/app"
import { until } from "./fixture/turn"
import { terminalLanguage } from "@opencode/util/valimart-locale"

const chinese = terminalLanguage === "zh"

test("custom commands commit the captured agent, model and variant before execution", async () => {
  await using state = await tmpdir()
  const agent = Promise.withResolvers<Response>()
  const model = Promise.withResolvers<Response>()
  const mutations: { type: string; body: unknown }[] = []
  const location = { directory, project: { id: "project", directory, canonical: directory } }
  const session = {
    id: `ses_${crypto.randomUUID()}`,
    projectID: "project",
    title: "Command selection fixture",
    agent: "build",
    model: { providerID: "valimart", id: "first" },
    location: { directory },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 0, updated: 0 },
  }
  await using setup = await createAppFixture({
    state: state.path,
    config: {
      animations: false,
      keybinds: { "agent.cycle": "f6", "variant.cycle": "f7", "model.list": "f8" },
    },
    args: { sessionID: session.id },
    fetch: async (url, request) => {
      if (url.pathname === "/api/location") return json(location)
      if (url.pathname === "/api/agent")
        return json({
          location,
          data: ["build", "plan"].map((id) => ({ id, mode: "primary", hidden: false, permissions: [] })),
        })
      if (url.pathname === "/api/provider")
        return json({
          location,
          data: [
            { id: "valimart", name: "Demo" },
            { id: "external", name: "External" },
          ],
        })
      if (url.pathname === "/api/model")
        return json({
          location,
          data: ["first", "second", "filtered"].map((id) => ({
            id,
            providerID: id === "filtered" ? "external" : "valimart",
            name: `${id} model`,
            variants: [{ id: "low" }, { id: "high" }],
            cost: [],
            time: { released: 0 },
          })),
        })
      if (url.pathname === "/api/command")
        return json({ location, data: [{ name: "review", description: "Review the input" }] })
      if (url.pathname === `/api/session/${session.id}`) return json({ data: session })
      if (/^\/api\/session\/[^/]+\/(message|inbox|permission)$/.test(url.pathname))
        return json({ data: [], cursor: {} })
      const type = url.pathname.match(/^\/api\/session\/[^/]+\/(agent|model|command)$/)?.[1]
      if (!type) return
      mutations.push({ type, body: await request.json() })
      return type === "agent" ? agent.promise : type === "model" ? model.promise : new Response(null, { status: 204 })
    },
  })
  try {
    await setup.ready
    await setup.waitForFrame((frame) => frame.includes(chinese ? "构建 · first model" : "Build · first model"))
    setup.mockInput.pressKey("F6")
    await setup.waitForFrame((frame) => frame.includes(chinese ? "计划 ·" : "Plan ·"))
    setup.mockInput.pressKey("F8")
    // 上游测试里的非网关模型会被产品过滤。用真实提供商 ID 走选择流程，同时保留一个不应出现的干扰项。
    const models = await setup.waitForFrame(
      (frame) =>
        frame.includes(chinese ? "公司模型" : "Company models") &&
        frame.includes("second model") &&
        setup.renderer.currentFocusedRenderable instanceof InputRenderable,
    )
    expect(models).not.toContain("filtered model")
    await setup.mockInput.typeText("second")
    await setup.renderOnce()
    setup.mockInput.pressEnter()
    // DialogSelect focuses its filter on a timer; typing earlier is dropped and Enter picks "Default".
    await setup.waitForFrame(
      (frame) =>
        frame.includes(chinese ? "选择模型配置" : "Select variant") &&
        frame.includes(chinese ? "低" : "low") &&
        setup.renderer.currentFocusedRenderable instanceof InputRenderable,
    )
    await setup.mockInput.typeText("low")
    await setup.renderOnce()
    setup.mockInput.pressEnter()
    const selected = chinese ? "计划 · second model Demo · 低" : "Plan · second model Demo · low"
    await setup.waitForFrame(
      (frame) => frame.includes(selected) && setup.renderer.currentFocusedRenderable instanceof TextareaRenderable,
    )
    await setup.mockInput.typeText("/review selected input")
    setup.mockInput.pressEscape()
    setup.mockInput.pressEnter()
    await setup.waitFor(() => mutations.length > 0)
    expect(mutations).toEqual([{ type: "agent", body: { agent: "plan" } }])

    // A later local edit must not change the in-flight command's selection.
    await waitForFrame(setup, (frame) => frame.includes(selected))
    setup.mockInput.pressKey("F7")
    await waitForFrame(setup, (frame) => frame.includes(chinese ? "Demo · 高" : "Demo · high"))
    agent.resolve(new Response(null, { status: 204 }))
    await setup.waitFor(() => mutations.length === 2)
    expect(mutations[1]).toEqual({
      type: "model",
      body: { model: { providerID: "valimart", id: "second", variant: "low" } },
    })
    model.resolve(new Response(null, { status: 204 }))
    await setup.waitFor(() => mutations.length === 3)
    expect(mutations[2]).toEqual({
      type: "command",
      body: { name: "review", text: "selected input", files: [], agents: [], delivery: "steer" },
    })
  } finally {
    agent.resolve(new Response(null, { status: 204 }))
    model.resolve(new Response(null, { status: 204 }))
  }
})

async function waitForFrame(setup: Awaited<ReturnType<typeof createAppFixture>>, matches: (frame: string) => boolean) {
  await until(() => matches(setup.captureCharFrame()))
}
