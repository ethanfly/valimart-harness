import { expect, test } from "bun:test"
import { errorDetails } from "../src/util/error-details"
import { Locale } from "../src/util/locale"
import { stringWidth } from "../src/util/string-width"
import { messages } from "../src/util/messages.zh"
import { language, translate } from "../src/util/i18n"

test("终端语言按标准环境变量优先级选择简体中文，其他语言使用原文", () => {
  for (const locale of ["zh", "zh-Hans", "zh_CN.UTF-8", "zh-SG", "zh-MY", "zh-Hans-CN"]) {
    expect(language({ LANG: locale }, "en")).toBe("zh")
  }
  for (const locale of ["en", "ja", "zh-Hant", "zh-TW", "zh-HK", "zh-MO", "C", "POSIX"]) {
    expect(language({ LC_ALL: locale, LC_MESSAGES: "zh", LANG: "zh" }, "zh")).toBe("en")
  }
  expect(language({ LC_ALL: "", LC_MESSAGES: "zh", LANG: "en" }, "en")).toBe("zh")
  expect(language({}, "zh-CN")).toBe("zh")
  expect(language({ LC_ALL: "C.UTF-8", LANG: "C.UTF-8" }, "zh-CN")).toBe("zh")
  expect(language({ LC_ALL: "C.utf8", LC_MESSAGES: "en" }, "zh-CN")).toBe("en")
})

test("终端内置文案按语言显示，用户内容不参与翻译或二次插值", () => {
  expect(translate("zh", "New session")).toBe("新建会话")
  expect(translate("en", "New session")).toBe("New session")
  const name = "New session {0} $&"
  expect(translate("zh", 'Session "{0}" was deleted', name)).toBe("会话“New session {0} $&”已删除")
  expect(translate("en", 'Session "{0}" was deleted', name)).toBe('Session "New session {0} $&" was deleted')
})

test("生成的诊断草稿保留原文、引用和隐私提醒", () => {
  const result = errorDetails({ title: "Test", error: "New session {0}", diagnosticRef: "ref_123" })
  expect(result.prompt).toContain("New session {0}")
  expect(result.prompt).toContain("ref_123")
  const chinese = language(process.env, Intl.DateTimeFormat().resolvedOptions().locale) === "zh"
  expect(result.prompt).toContain(chinese ? "不要泄露凭据" : "Do not expose credentials.")
})

test("终端中文词条保留每个插值位置", () => {
  const parts = (value: string) => value.match(/\{\d+\}/g)?.sort() ?? []
  for (const [key, value] of Object.entries(messages)) {
    expect(value.trim().length).toBeGreaterThan(0)
    expect(parts(value)).toEqual(parts(key))
  }
})

test("中文、表情和组合字符的表格按终端列对齐", () => {
  for (const label of ["缓存", "Step", "命令 📎", "e\u0301", "👩‍💻"]) {
    expect(stringWidth(Locale.padEnd(label, 12))).toBe(12)
    expect(stringWidth(Locale.padStart(label, 12))).toBe(12)
    expect(Locale.padEnd(label, 1)).toBe(label)
  }
  expect(Locale.truncateWidth("前置说明", 5)).toBe("前置…")
})
