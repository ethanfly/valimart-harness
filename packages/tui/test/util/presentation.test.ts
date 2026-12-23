import { expect, test } from "bun:test"
import { terminalLanguage } from "@opencode/util/valimart-locale"
import { epilogue } from "../../src/util/presentation"

const chinese = terminalLanguage === "zh"
const title = chinese ? "  会话      A session" : "  Session   A session"
const resume = chinese ? "  继续      valimart -s ses_123" : "  Continue  valimart -s ses_123"
const update = chinese ? "  运行 valimart 以使用 2.0.0" : "  Run valimart to use 2.0.0"

const rows = (text: string | undefined) =>
  Bun.stripANSI(text ?? "")
    .split("\n")
    .filter((line) => line.trim() && !/[▀▄█]/.test(line))

test("prints nothing without a session or update", () => {
  expect(epilogue({})).toBeUndefined()
})

test("formats session continuation summary", () => {
  expect(rows(epilogue({ session: { title: "A session", sessionID: "ses_123" } }))).toEqual([title, resume])
})

test("leaves out an unavailable session ID during startup", () => {
  expect(epilogue({ session: { title: "" } })).toBeUndefined()
  expect(rows(epilogue({ session: { title: "A session" } }))).toEqual([title])
  expect(rows(epilogue({ session: { title: "", sessionID: "ses_123" } }))).toEqual([resume])
  expect(rows(epilogue({ session: { title: "" }, updatedVersion: "2.0.0" }))).toEqual([update])
})

test("tells the user to start Valimart again after an update", () => {
  expect(rows(epilogue({ updatedVersion: "2.0.0" }))).toEqual([update])
})

test("keeps the session continuation after an update", () => {
  expect(rows(epilogue({ session: { title: "A session", sessionID: "ses_123" }, updatedVersion: "2.0.0" }))).toEqual([
    update,
    title,
    resume,
  ])
})
