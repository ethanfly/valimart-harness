import { expect, test } from "bun:test"
import { TextareaRenderable } from "@opentui/core"
import type { Valimart } from "@opencode/schema/valimart"
import { createAppFixture } from "./fixture/app"
import { directory, json } from "./fixture/tui-client"

const location = { directory, project: { id: "proj_test", directory, canonical: directory } }

test("adds a personal endpoint from the signed-out workbench without echoing the key", async () => {
  const mutations: Valimart.EndpointRequest[] = []
  const secret = crypto.randomUUID()
  await using setup = await createAppFixture({
    width: 100,
    height: 32,
    fetch: async (url, request) => {
      if (url.pathname === "/api/agent")
        return json({ location, data: [{ id: "build", mode: "primary", hidden: false, permissions: [] }] })
      if (url.pathname === "/api/rpc/valimart.harness/status")
        return json({ output: { phase: "signed-out", gatewayHealth: "ready", modelCount: 0, noticeCount: 0 } })
      if (url.pathname !== "/api/rpc/valimart.harness/endpoints") return
      const { input } = (await request.json()) as { input: Valimart.EndpointRequest }
      if (input.action === "list") return json({ output: { ok: true, items: [] } })
      mutations.push(input)
      if (input.action === "delete") return json({ output: { ok: true, items: [] } })
      const { apiKey, ...fields } = input
      return json({
        output: {
          ok: true,
          items: [{ ...fields, id: "valimart-custom-0123456789ABCDEFGHIJKLMNOP", hasKey: !!apiKey }],
        },
      })
    },
  })
  await setup.ready
  await setup.waitFor(() => setup.renderer.currentFocusedEditor instanceof TextareaRenderable)
  await setup.mockInput.typeText("/valimart")
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes("公司工作台"))
  setup.mockInput.pressKey("9")
  await setup.waitForFrame((frame) => frame.includes("尚未添加个人端点"))
  setup.mockInput.pressKey("a")
  const fill = async (title: string, value: string) => {
    await setup.waitForFrame(
      (frame) => frame.includes(title) && setup.renderer.currentFocusedEditor instanceof TextareaRenderable,
    )
    await setup.mockInput.pasteBracketedText(value)
    setup.mockInput.pressEnter()
  }
  await fill("端点名称", "Personal service")
  await setup.waitForFrame((frame) => frame.includes("请求协议") && frame.includes("Chat Completions"))
  setup.mockInput.pressEnter()
  await fill("API 基础地址", "https://models.example.com/v1")
  await fill("模型 ID", "first,org/second")
  await fill("支持识图的模型 ID", "org/second")
  await setup.waitForFrame(
    (frame) => frame.includes("API 密钥") && setup.renderer.currentFocusedEditor instanceof TextareaRenderable,
  )
  await setup.mockInput.pasteBracketedText(secret)
  await setup.waitForFrame((frame) => frame.includes("•••"))
  expect(setup.captureCharFrame().includes(secret)).toBe(false)
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes("Personal service") && frame.includes("org/second"))
  expect(mutations).toHaveLength(1)
  expect(mutations[0]?.action === "save" && mutations[0].apiKey === secret).toBe(true)
  expect(mutations[0]?.action === "save" && mutations[0].models).toEqual(["first", "org/second"])
  expect(mutations[0]?.action === "save" && mutations[0].imageModels).toEqual(["org/second"])
  expect(setup.captureCharFrame().includes(secret)).toBe(false)
})
