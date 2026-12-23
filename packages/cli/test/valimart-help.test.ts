import { expect, test } from "bun:test"
import { language } from "@opencode/util/valimart-locale"
import { remoteWarning } from "../src/commands/handlers/pair"
import { renderHelp } from "./fixture/help"

const chinese = language(process.env, Intl.DateTimeFormat().resolvedOptions().locale) === "zh"

test("中文帮助保留命令、别名、可选参数以及允许的枚举值", async () => {
  const { stdout } = await renderHelp(["--help"])
  for (const text of ["valimart", "--continue, -c", "upgrade, update", "--auto", "--print-logs", "powershell"]) {
    expect(stdout).toContain(text)
  }
  if (chinese) {
    for (const title of ["说明", "用法", "参数", "全局选项", "子命令", "继续上次会话", "（可选）"])
      expect(stdout).toContain(title)
    expect(stdout).not.toContain("Show help information")
    expect(stdout).not.toContain("GLOBAL FLAGS")
  } else {
    expect(stdout).toContain("GLOBAL FLAGS")
    expect(stdout).toContain("Continue the last session")
  }
})

test("嵌套帮助使用相同语言并准确说明联网选项", async () => {
  const sessions = await renderHelp(["session", "list", "--help"])
  expect(sessions.stdout).toContain("valimart session list")
  expect(sessions.stdout).toContain(chinese ? "最近的" : "most recent")
  const pairing = await renderHelp(["pair", "--help"])
  expect(pairing.stdout).toContain("--remote")
  expect(pairing.stdout).toContain(chinese ? "公开到互联网" : "exposes the server to the internet")
})

test("配对警告包含互联网暴露、身份验证和本机配对提醒", () => {
  expect(remoteWarning).toContain(chinese ? "公开到互联网" : "internet")
  expect(remoteWarning).toContain(chinese ? "端到端加密" : "end-to-end")
  expect(remoteWarning).toContain(chinese ? "密码" : "password")
  expect(remoteWarning).toContain("--remote")
})
