export type Language = "zh" | "en"
type Environment = Record<string, string | undefined>

export function language(env: Environment, system: string): Language {
  // Windows 上工具链常设 C.UTF-8 作为编码，不能因此覆盖系统和用户选择的语言。
  const selected = [env.LC_ALL, env.LC_MESSAGES, env.LANG].find((value) => value && !/^C\.UTF-?8$/i.test(value))
  const locale = (selected || system).split(/[.@]/, 1)[0]!.replaceAll("_", "-")
  return /^zh(?:-Hans)?(?:-(?:CN|SG|MY))?$/i.test(locale) ? "zh" : "en"
}

export const terminalLanguage = language(process.env, Intl.DateTimeFormat().resolvedOptions().locale)
