import { tuiText } from "../util/i18n"
import { Locale } from "../util/locale"
import { createMemo, createSignal, For } from "solid-js"
import { Keymap } from "../context/keymap"
import { useTheme } from "../context/theme"
import { DialogHeader, DialogLayout, useDialog } from "../ui/dialog"
import { useRoute } from "../context/route"
import { useLocal } from "../context/local"
import { useClipboard } from "../context/clipboard"
import { useToast } from "../ui/toast"
import { describeOS, describeTerminal } from "../util/system"
import { useTuiApp } from "../context/runtime"
import { useNewDesigns } from "../config"

export function DialogDebug() {
  const theme = useTheme()
  const dialog = useDialog()
  const route = useRoute()
  const local = useLocal()
  const clipboard = useClipboard()
  const toast = useToast()
  const app = useTuiApp()
  const newDesigns = useNewDesigns()
  const [copied, setCopied] = createSignal(false)

  dialog.setSize("large")

  const entries = createMemo(() => {
    const model = local.model.current()
    return [
      { label: tuiText("Version"), value: `${app.version} (${app.channel})` },
      { label: tuiText("Date"), value: new Date().toISOString() },
      { label: tuiText("OS"), value: describeOS() },
      { label: tuiText("Terminal"), value: describeTerminal() },
      { label: tuiText("Session ID"), value: route.data.type === "session" ? route.data.sessionID : tuiText("n/a") },
      { label: tuiText("Model"), value: model ? `${model.providerID}/${model.modelID}` : tuiText("n/a") },
    ]
  })

  const copy = () => {
    const text = entries()
      .map((entry) => `${entry.label}: ${entry.value}`)
      .join("\n")
    void clipboard
      .write(text)
      .then(() => {
        setCopied(true)
        toast.show({ message: tuiText("Debug info copied to clipboard"), variant: "info" })
      })
      .catch(toast.error)
  }

  Keymap.createLayer(() => ({
    mode: "modal",
    commands: [
      { bind: newDesigns() ? "c" : "return", title: tuiText("Copy debug info"), group: tuiText("Dialog"), run: copy },
    ],
  }))

  const copyAction = () => ({
    title: copied() ? "✓ copied" : "copy",
    key: newDesigns() ? "c" : "enter",
    color: copied() ? theme.text.feedback.success.base : undefined,
    onTrigger: copy,
  })

  return (
    <DialogLayout
      header={<DialogHeader title={tuiText("Debug")} description={tuiText("Share this when reporting an issue")} />}
      footer={{
        actions: { primary: [copyAction()] },
        get children() {
          if (newDesigns()) return undefined
          return <text fg={theme.text.muted}>{tuiText("Share this when reporting an issue.")}</text>
        },
      }}
    >
      {/* No click-to-copy here: releasing a mouse selection must trigger the
          global copy-on-select so users can copy a single value, e.g. the session id. */}
      <For each={entries()}>
        {(entry) => (
          <box flexDirection="row" gap={1}>
            <text flexShrink={0} fg={theme.text.muted}>
              {Locale.padEnd(entry.label, 10)}
            </text>
            <text fg={theme.text.base} wrapMode="word">
              {entry.value}
            </text>
          </box>
        )}
      </For>
    </DialogLayout>
  )
}
