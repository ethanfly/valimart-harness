import { tuiText } from "../util/i18n"
import { Keymap } from "../context/keymap"
import { useTheme } from "../context/theme"
import { DialogHeader, DialogLayout, useDialog } from "./dialog"

export function DialogHelp() {
  const dialog = useDialog()
  const theme = useTheme().surface("dialog")
  const shortcuts = Keymap.useShortcuts()

  Keymap.createLayer(() => ({
    mode: "modal",
    commands: [
      { bind: "return", title: tuiText("Close help"), group: tuiText("Dialog"), run: () => dialog.clear() },
      { bind: "escape", title: tuiText("Close help"), group: tuiText("Dialog"), run: () => dialog.clear() },
    ],
  }))

  return (
    <DialogLayout
      header={<DialogHeader title={tuiText("Help")} closeLabel="esc/enter" />}
      footer={{ actions: { primary: [{ title: tuiText("ok"), key: "enter", onTrigger: () => dialog.clear() }] } }}
      legacyFooter={
        <box flexDirection="row" justifyContent="flex-end">
          <box
            paddingLeft={3}
            paddingRight={3}
            backgroundColor={theme.background.action.primary.focused}
            onMouseUp={() => dialog.clear()}
          >
            <text fg={theme.text.action.primary.focused}>{tuiText("ok")}</text>
          </box>
        </box>
      }
    >
      <text fg={theme.text.muted}>
        {tuiText("Press")} {shortcuts.get("command.palette.show")}{" "}
        {tuiText("to see all available actions and commands in any context.")}
      </text>
    </DialogLayout>
  )
}
