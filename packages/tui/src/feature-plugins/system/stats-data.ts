import { tuiText } from "../../util/i18n"
import type { SessionStatsInfo } from "@opencode/client"
import { TokenUsage } from "@opencode/schema/token-usage"

export function statsMetrics(stats: SessionStatsInfo) {
  return [
    {
      label: tuiText("tokens"),
      value: TokenUsage.total(stats.tokens),
    },
    { label: tuiText("best streak"), value: stats.streak },
    { label: tuiText("active days"), value: stats.activeDays },
    { label: tuiText("sessions"), value: stats.sessions },
  ]
}

export function statsNumber(value: number) {
  return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(value)
}
