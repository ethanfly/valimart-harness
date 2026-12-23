import { tuiText } from "./i18n"
export function errorDetails(input: { title: string; error: string; context?: string; diagnosticRef?: string }) {
  const text = [
    input.title,
    ...(input.context ? [input.context] : []),
    tuiText("Error: {0}", input.error),
    ...(input.diagnosticRef ? [tuiText("Reference: {0}", input.diagnosticRef)] : []),
  ].join("\n")
  return {
    text,
    prompt: [
      tuiText("Investigate why this Valimart component failed in the current project."),
      text,
      ...(input.diagnosticRef
        ? [
            tuiText(
              "Find the server log entry matching reference {0} and inspect its original cause. If the server logs are not accessible from this session, say so and ask for the matching log entry; do not infer the cause from the reference alone.",
              input.diagnosticRef,
            ),
          ]
        : []),
      tuiText(
        "Inspect the relevant project and global Valimart configuration, startup or loading behavior, required environment variables or credentials, dependencies, and logs. Identify the root cause and recommend a fix. Do not expose credentials.",
      ),
    ].join("\n\n"),
  }
}
