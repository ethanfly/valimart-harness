import { effortLabel } from "../../util/i18n"

export { effortLabel }

export type MemoryScope = "personal" | "role" | "company"
export const MEMORY_SCOPES: ReadonlyArray<{ value: MemoryScope; label: string; description: string }> = [
  { value: "personal", label: "个人记忆", description: "仅当前员工可见的个人工作记忆" },
  { value: "role", label: "岗位记忆", description: "当前岗位共享的只读工作记忆" },
  { value: "company", label: "公司记忆", description: "全公司共享的只读工作记忆" },
]

export function scopeLabel(value: string) {
  return MEMORY_SCOPES.find((item) => item.value === value)?.label ?? value
}

export function confidenceLabel(value: string) {
  return value === "high" || value === "medium" || value === "low" ? effortLabel(value) : value
}

const protocols = new Map([
  ["chat-completions", "对话补全"],
  ["messages", "消息"],
  ["responses", "响应"],
  ["images", "图片生成"],
])

export function protocolLabel(value: string) {
  return protocols.get(value) ?? value
}

const statuses = new Map([
  ["wait", "未开始"],
  ["doing", "进行中"],
  ["pause", "已暂停"],
  ["done", "已完成"],
  ["cancel", "已取消"],
  ["closed", "已关闭"],
])

export function taskStatus(value: string) {
  return statuses.get(value) ?? value
}

export function memoryFailure(message: string) {
  const timedOut =
    /(?:^|: )(?:timeout|timed out(?: after \d+ms)?|the operation (?:timed out|was aborted due to timeout))\.?$/i.test(
      message,
    )
  return timedOut ? "读取记忆超时，请稍后重试。" : message
}

const labels = new Map([
  ["enabled", "自动召回"],
  ["pendingRecord", "待记录"],
  ["pendingDistill", "待提炼"],
  ["skipped", "已跳过"],
  ["turns", "对话轮次"],
  ["lastRecord", "上次记录"],
  ["lastDistill", "上次提炼"],
  ["lastMaintenance", "上次整理"],
  ["running", "当前操作"],
  ["error", "最近错误"],
  ["settings", "功能设置"],
  ["capabilities", "可用能力"],
  ["intervalHours", "整理间隔"],
  ["recall", "召回"],
  ["record", "记录"],
  ["distill", "提炼"],
  ["maintain", "整理"],
])

const operations = new Map([
  ["record", "记录中"],
  ["distill", "提炼中"],
  ["maintain", "整理中"],
])

const errors = new Map([
  ["record-failed", "记录失败"],
  ["distill-failed", "提炼失败"],
  ["distill-skipped", "已跳过提炼"],
  ["model-unavailable", "模型暂不可用"],
  ["maintenance-pending", "等待整理"],
  ["maintenance-model-required", "整理需要配置模型"],
  ["maintenance-not-configured", "尚未配置整理功能"],
  ["maintenance-failed", "整理失败"],
  ["maintenance-retryable", "整理失败，可重试"],
])

export const formatTime = (value: number | undefined) => {
  if (!value) return "—"
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return "—"
  return date.toLocaleString("zh-CN", { hour12: false })
}

function detail(key: string, value: unknown): string {
  if (value === undefined || value === null) return ""
  if (typeof value === "boolean") return value ? "开启" : "关闭"
  if (typeof value === "number") {
    if (key === "lastRecord" || key === "lastDistill" || key === "lastMaintenance") return formatTime(value)
    if (key === "intervalHours") return `${value} 小时`
    return value.toLocaleString("zh-CN")
  }
  if (typeof value === "string") {
    if (key === "running") return operations.get(value) ?? value
    if (key === "error") return errors.get(value) ?? value
    return value
  }
  if (Array.isArray(value)) return `${value.length} 项`
  if (typeof value !== "object") return ""
  return Object.entries(value)
    .flatMap(([name, item]) => {
      const label = labels.get(name) ?? name
      if (typeof item === "boolean") {
        if (key === "capabilities") return [label + (item ? "可用" : "不可用")]
        return [label + (item ? "开" : "关")]
      }
      if (typeof item !== "number" && typeof item !== "string") return []
      return [label + " " + detail(name, item)]
    })
    .join(" · ")
}

// 自动记忆接口会返回原始字段、错误码和时间戳。只转换已知状态，零计数不能作为停用依据。
export function memoryRows(data: unknown) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return []
  return Object.entries(data).flatMap(([key, item]) => {
    const value = detail(key, item)
    return value ? [{ label: labels.get(key) ?? key, value }] : []
  })
}
