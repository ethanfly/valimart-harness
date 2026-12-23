import { Option } from "effect"
import { CliError, CliOutput, type HelpDoc } from "effect/cli"
import { helpDescription } from "./messages.zh"

const headings = new Map([
  ["DESCRIPTION", "说明"],
  ["USAGE", "用法"],
  ["ARGUMENTS", "参数"],
  ["FLAGS", "选项"],
  ["INHERITED FLAGS", "继承选项"],
  ["GLOBAL FLAGS", "全局选项"],
  ["SUBCOMMANDS", "子命令"],
  ["EXAMPLES", "示例"],
])

function parameter<Value extends HelpDoc.ArgDoc | HelpDoc.FlagDoc>(entry: Value) {
  const type =
    entry.type === "string"
      ? "字符串"
      : entry.type === "integer"
        ? "整数"
        : entry.type === "choice"
          ? "选项"
          : entry.type
  return { ...entry, type, description: Option.map(entry.description, helpDescription) }
}

function invocation(error: CliError.CliError) {
  const issue = (message: string) => new CliError.ValidationError({ message })
  const suggest = (names: readonly string[]) => (names.length ? "，你是否想输入 " + names.join("、") + "？" : "")
  switch (error._tag) {
    case "UnrecognizedOption":
      return issue("无法识别选项 " + error.option + suggest(error.suggestions))
    case "DuplicateOption":
      return issue(
        "命令 " + error.parentCommand + " 与子命令 " + error.childCommand + " 定义了同名选项 " + error.option,
      )
    case "MissingOption":
      return issue("缺少必填选项 " + error.option)
    case "MissingArgument":
      return issue("缺少必填参数 " + error.argument)
    case "UnexpectedArgument":
      return issue("存在多余参数 " + error.arguments.join("、"))
    case "UnknownSubcommand":
      return issue("无法识别子命令 " + error.subcommand + suggest(error.suggestions))
    case "InvalidValue":
      return issue(
        (error.kind === "flag" ? "选项 " : "参数 ") +
          error.option +
          " 的值无效，请检查格式。" +
          helpDescription(error.expected),
      )
    default:
      return error
  }
}

export function chineseFormatter(base: CliOutput.Formatter): CliOutput.Formatter {
  return {
    ...base,
    formatHelpDoc: (doc) => {
      // 使用原格式器计算中文列宽、保留终端颜色。只处理帮助文档，不改命令定义和脚本输出。
      const page = base.formatHelpDoc({
        ...doc,
        description: helpDescription(doc.description),
        usage: doc.usage.replace("<subcommand>", "<子命令>").replace("[flags]", "[选项]"),
        args: doc.args?.map(parameter),
        flags: doc.flags.map(parameter),
        inheritedFlags: doc.inheritedFlags?.map(parameter),
        globalFlags: doc.globalFlags?.map(parameter),
        subcommands: doc.subcommands?.map((group) => ({
          ...group,
          commands: group.commands.map((command) => ({
            ...command,
            description: helpDescription(command.description),
            shortDescription: command.shortDescription && helpDescription(command.shortDescription),
          })) as [HelpDoc.SubcommandDoc, ...HelpDoc.SubcommandDoc[]],
        })),
      })
      return page
        .replace(/^(\x1b\[1m)?([A-Z ]+)(?=\x1b\[0m|$)/gm, (original, color, title) =>
          headings.has(title) ? (color ?? "") + headings.get(title) : original,
        )
        .replaceAll(" (optional)", "（可选）")
    },
    formatErrors: (errors) =>
      errors.map((error) => base.formatError(invocation(error)).replace("ERROR", "错误")).join("\n"),
  }
}
