import { terminalLanguage as current, type Language } from "@opencode/util/valimart-locale"
import { messages, settings } from "./messages.zh"

export { language } from "@opencode/util/valimart-locale"

type Message = keyof typeof messages

export function translate(locale: Language, english: Message, ...values: unknown[]) {
  const message = locale === "zh" ? messages[english] : english
  if (!values.length) return message
  return message.replace(/\{(\d+)\}/g, (_, index: string) => String(values[Number(index)]))
}

// 只处理调用点提供的固定界面文字。变量、文件路径和用户消息只插入一次，不再查词典。
export function tuiText(english: Message, ...values: unknown[]): string {
  return translate(current, english, ...values)
}

export function settingLabel(value: string) {
  if (current !== "zh" || !Object.hasOwn(settings, value)) return value
  return settings[value as keyof typeof settings]
}

const commands = new Map<string, Message>([
  ["init", "guided AGENTS.md setup"],
  ["review", "review changes [commit|branch|pr], defaults to uncommitted"],
  ["goal", "keep working until an objective is met [pause|resume|clear]"],
  ["automation", "create an automation, or list, update, pause, resume and delete this project's automations"],
])

export function commandDescription(name: string, description: string | undefined) {
  // 自定义命令和 MCP 可以与内置命令重名，不能只凭名称覆盖服务端描述。
  const expected = commands.get(name)
  return expected && expected === description ? tuiText(expected) : description
}

export function themeLabel(name: string) {
  // 主题 ID 同时用于读写配置和查找主题，只有面向用户的标题需要替换。
  if (name === "opencode") return tuiText("Valimart Default")
  if (name === "opencode-classic") return tuiText("Valimart Classic")
  if (name === "system") return settingLabel(name)
  return name
}

const efforts = new Map([
  ["default", "默认"],
  ["none", "关闭"],
  ["minimal", "极低"],
  ["low", "低"],
  ["medium", "中"],
  ["high", "高"],
  ["xhigh", "超高"],
  ["max", "最高"],
])

export function effortLabel(value: string) {
  return efforts.get(value) ?? value
}

export function variantLabel(value: string): string
export function variantLabel(value: string | undefined): string | undefined
export function variantLabel(value: string | undefined) {
  return current === "zh" && value ? effortLabel(value) : value
}

const agents = new Map([
  ["build", "构建"],
  ["plan", "计划"],
  ["general", "通用"],
  ["explore", "探索"],
])

export function agentLabel(value: string, fallback = value) {
  return current === "zh" ? (agents.get(value) ?? fallback) : fallback
}

export function pluralSuffix(count: number | undefined) {
  return current === "en" && count !== 1 ? "s" : ""
}

const finishes = new Map([
  ["stop", "完成"],
  ["tool-call", "工具调用"],
  ["length", "达到长度上限"],
  ["content-filter", "内容过滤"],
  ["error", "出错"],
  ["other", "其他"],
  ["unknown", "未知"],
])

export function finishLabel(reason: string) {
  return current === "zh" ? (finishes.get(reason) ?? reason) : reason
}

const activities = new Map([
  ["command", "命令"],
  ["code", "代码"],
  ["read", "读取"],
  ["write", "写入"],
  ["edit", "编辑"],
  ["patch", "修改"],
  ["thought", "思考"],
  ["tool", "工具调用"],
  ["instruction", "指令"],
  ["search", "搜索"],
  ["fetch", "网页读取"],
  ["list", "目录浏览"],
  ["glob", "文件匹配"],
  ["grep", "内容搜索"],
  ["webfetch", "网页读取"],
  ["websearch", "网络搜索"],
  ["subagent", "子智能体"],
  ["skill", "技能"],
  ["question", "提问"],
  ["todowrite", "待办事项更新"],
  ["generic", "工具调用"],
])

export function activityName(name: string) {
  return current === "zh" ? (activities.get(name) ?? " " + name) : name
}

export function activityCounts(counts: Record<string, number>) {
  return Object.entries(counts)
    .filter(([, count]) => count > 0)
    .map(([name, count]) => {
      if (current === "zh") {
        const unit = name === "instruction" ? "份" : name === "command" ? "条" : "次"
        return count + " " + unit + activityName(name)
      }
      const suffix = count === 1 ? "" : name === "search" || name === "fetch" ? "es" : "s"
      return count + " " + name + suffix
    })
    .join(current === "zh" ? "，" : ", ")
}
