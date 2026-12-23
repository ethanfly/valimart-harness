import { tuiText } from "./i18n"
import { Locale } from "./locale"
import { logo } from "../logo"

const reset = "\x1b[0m"
const bold = "\x1b[1m"
const dim = "\x1b[90m"

function wordmark(pad = "") {
  const draw = (line: string, fg: string, shadow: string, bg: string) =>
    [...line]
      .map((char) => {
        if (char === "_") return `${bg} ${reset}`
        if (char === "^") return `${fg}${bg}▀${reset}`
        if (char === "~") return `${shadow}▀${reset}`
        if (char === " ") return " "
        return `${fg}${char}${reset}`
      })
      .join("")

  return logo.left.map((line, index) => {
    const left = draw(line, dim, "\x1b[38;5;235m", "\x1b[48;5;235m")
    const right = draw(logo.right[index] ?? "", reset, "\x1b[38;5;238m", "\x1b[48;5;238m")
    return `${pad}${left} ${right}`
  })
}

export type SessionEpilogue = { readonly title: string; readonly sessionID?: string }

// Printed after the TUI closes.
export function epilogue(input: { readonly session?: SessionEpilogue; readonly updatedVersion?: string }) {
  // 会话尚在加载时退出可能没有 ID。只为已取得的会话生成可运行的继续命令。
  const session = input.session
  if (!session?.title && !session?.sessionID && !input.updatedVersion) return
  const row = (label: string, value: string) => `  ${dim}${Locale.padEnd(label, 10)}${reset}${bold}${value}${reset}`
  const lines = [...wordmark("  "), ""]
  if (input.updatedVersion) {
    const run = reset + bold + "valimart" + reset + dim
    const version = reset + bold + input.updatedVersion + reset
    lines.push("  " + dim + tuiText("Run {0} to use {1}", run, version), "")
  }
  if (session?.title) lines.push(row(tuiText("Session"), session.title))
  if (session?.sessionID) lines.push(row(tuiText("Continue"), `valimart -s ${session.sessionID}`))
  if (session?.title || session?.sessionID) lines.push("")
  return lines.join("\n")
}
