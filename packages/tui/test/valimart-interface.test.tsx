import { expect, test } from "bun:test"
import { InputRenderable, TextareaRenderable } from "@opentui/core"
import { createAppFixture } from "./fixture/app"
import { directory, json, worktree } from "./fixture/tui-client"
import { settings, settingID } from "../src/component/dialog-config"
import { permissionOptionLabel } from "../src/util/permission"
import {
  agentLabel,
  commandDescription,
  language,
  pluralSuffix,
  settingLabel,
  themeLabel,
  tuiText,
  variantLabel,
} from "../src/util/i18n"
import { activitySummary, busyLabel } from "../src/routes/session/activity-summary"
import { entryBody } from "../src/mini/entry.body"
import { formDisplayValue, formRows, formValidateValue } from "../src/util/form"
import { formatRef } from "../src/util/model"

const chinese = language(process.env, Intl.DateTimeFormat().resolvedOptions().locale) === "zh"

test("仅翻译服务端默认命令说明，保留命令名、自定义说明和 MCP 名称", () => {
  const text = "guided AGENTS.md setup"
  expect(commandDescription("init", text)).toBe(chinese ? "引导配置 AGENTS.md" : text)
  expect(commandDescription("init", "New session")).toBe("New session")
  expect(commandDescription("my_mcp_init", text)).toBe(text)
  expect(commandDescription("review", undefined)).toBeUndefined()
})

test("内置角色和推理档位只翻译显示名称", () => {
  expect(agentLabel("build")).toBe(chinese ? "构建" : "build")
  expect(agentLabel("custom-agent")).toBe("custom-agent")
  expect(variantLabel("xhigh")).toBe(chinese ? "超高" : "xhigh")
  expect(variantLabel("custom")).toBe("custom")
  expect(formatRef({ providerID: "gateway", id: "demo", variant: "xhigh" })).toBe("gateway/demo/xhigh")
  expect(pluralSuffix(1)).toBe("")
  expect(pluralSuffix(2)).toBe(chinese ? "" : "s")
})

test("精简模式的思考前缀保持 Markdown 格式并保留原始内容", () => {
  const text = tuiText("Thinking: {0}", "New session {0}")
  const commit = { kind: "reasoning", phase: "progress", source: "reasoning", text } as const
  expect(entryBody(commit)).toEqual({
    type: "markdown",
    content: chinese ? "_思考中：_ New session {0}" : "_Thinking:_ New session {0}",
  })
  expect(entryBody(commit, { mono: true })).toEqual({ type: "text", content: text })
})

test("翻译设置和权限选项时保留配置路径和操作标识", () => {
  expect(settings[0]!.title).toBe(chinese ? "主题" : "Theme")
  expect(settingID(settings[0]!)).toBe("theme.name")
  expect(settings.find((setting) => settingID(setting) === "theme.mode")?.values).toEqual(["system", "dark", "light"])
  expect(settingLabel("auto")).toBe(chinese ? "自动" : "auto")
  expect(settings[0]!.default).toBe("opencode")
  expect(themeLabel("opencode")).toBe(chinese ? "Valimart 默认" : "Valimart Default")
  expect(themeLabel("custom-theme")).toBe("custom-theme")
  expect(permissionOptionLabel("once")).toBe(chinese ? "仅允许一次" : "Allow once")
  expect(permissionOptionLabel("reject")).toBe(chinese ? "拒绝" : "Reject")
})

test("表单翻译布尔显示和校验提示，提交值与自定义选项保持原样", () => {
  const toggle = { key: "enabled", type: "boolean" } as const
  expect(formRows(toggle)).toEqual([
    { value: true, label: chinese ? "是" : "Yes" },
    { value: false, label: chinese ? "否" : "No" },
  ])
  expect(formDisplayValue(toggle, false, "")).toBe(chinese ? "否" : "No")
  expect(formValidateValue(toggle, false)).toBeUndefined()
  expect(formValidateValue({ key: "email", type: "string", format: "email" }, "bad")).toBe(
    chinese ? "请输入电子邮箱地址" : "Expected an email address",
  )
  const options = [{ value: "CustomID", label: "New session", description: "Yes" }]
  expect(formRows({ key: "choice", type: "string", options })).toEqual(options)
})

test("活动摘要显示本地化数量，第三方工具名原样保留", () => {
  expect(activitySummary([], 2)).toEqual({ label: chinese ? "2 份指令" : "2 instructions", active: false })
  const tool = { type: "tool", id: "demo", time: { created: 1 }, state: { status: "streaming", input: "" } } as const
  expect(busyLabel({ ...tool, name: "bash" })).toBe(chinese ? "正在准备命令…" : "Preparing command…")
  expect(busyLabel({ ...tool, name: "my_tool" })).toBe(chinese ? "正在准备 my_tool…" : "Preparing my_tool…")
})

for (const width of [64, 130]) {
  test("终端命令面板和设置使用当前语言，宽度 " + width, async () => {
    await using setup = await createAppFixture({
      width,
      height: 30,
      fetch(url) {
        if (url.pathname !== "/api/agent") return
        return json({
          location: { directory, project: { id: "proj_test", directory: worktree, canonical: worktree } },
          data: [{ id: "build", mode: "primary", hidden: false, permissions: [] }],
        })
      },
    })
    await setup.ready
    await setup.waitFor(() => setup.renderer.currentFocusedEditor instanceof TextareaRenderable)
    await setup.waitForFrame((frame) => frame.includes(chinese ? "选择公司模型" : "Select a company model"))
    setup.mockInput.pressKey("p", { ctrl: true })
    await setup.waitFor(() => setup.renderer.currentFocusedEditor instanceof InputRenderable)
    const palette = await setup.waitForFrame((frame) => frame.includes(chinese ? "命令" : "Commands"))
    expect(palette).toContain(chinese ? "切换模型" : "Switch model")
    await setup.mockInput.typeText("session.new")
    await setup.waitForFrame((frame) => frame.includes(chinese ? "新建会话" : "New session"))
    setup.mockInput.pressEscape()
    await setup.waitFor(() => setup.renderer.currentFocusedEditor instanceof TextareaRenderable)
    await setup.mockInput.typeText("/settings")
    await setup.waitForFrame((frame) => frame.includes("/settings"))
    setup.mockInput.pressEnter()
    const frame = await setup.waitForFrame((frame) => frame.includes(chinese ? "颜色模式" : "Color mode"))
    expect(frame).toContain(chinese ? "主题" : "Theme")
    expect(frame).toContain(chinese ? "动画" : "Animations")
    expect(frame).toContain(chinese ? "Valimart 经典" : "Valimart Classic")
  })
}
