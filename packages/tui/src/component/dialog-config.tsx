import { settingLabel, themeLabel, tuiText } from "../util/i18n"
import { createMemo, createSignal } from "solid-js"
import { copyMode, useConfig, useNewDesigns } from "../config"
import { useRichMedia } from "../config/flag"
import { useThemes } from "../context/theme"
import { useDialog, type DialogContext } from "../ui/dialog"
import { DialogSelect, DialogSelectChoice } from "../ui/dialog-select"
import { useToast } from "../ui/toast"
import { DialogThemeList } from "./dialog-theme-list"

type Setting = {
  title: string
  category: string
  path: string[]
  /** Shown below the list while the setting is selected, under the "new-designs" experiment. */
  description: string
  default: unknown
  /** The default under the `rich_media` flag, when it differs. */
  richMediaDefault?: unknown
  values?: readonly unknown[]
  labels?: readonly string[]
  step?: number
  min?: number
  max?: number
  format?: (value: unknown) => string
  keywords?: readonly string[]
  /** Under the "new-designs" experiment, enter opens this picker instead of cycling. ←/→ still cycle. */
  open?: (dialog: DialogContext) => void
}

export const settings: Setting[] = [
  {
    title: tuiText("Theme"),
    category: tuiText("Appearance"),
    path: ["theme", "name"],
    description: tuiText("Color theme used across the interface"),
    default: "opencode",
    format: (value) => themeLabel(String(value)),
    keywords: ["color scheme", "colors"],
    open: (dialog) =>
      dialog.replace(() => (
        <DialogThemeList onClose={() => dialog.replace(() => <DialogConfig current="theme.name" />)} />
      )),
  },
  {
    title: tuiText("Color mode"),
    category: tuiText("Appearance"),
    path: ["theme", "mode"],
    description: tuiText("Dark or light variant, or follow the system"),
    default: "system",
    values: ["system", "dark", "light"],
    keywords: ["dark mode", "light mode", "system theme"],
  },
  {
    title: tuiText("Animations"),
    category: tuiText("Appearance"),
    path: ["animations"],
    description: tuiText("Whether spinners and transitions animate"),
    default: false,
    values: [false, true],
    labels: ["off", "on"],
    keywords: ["motion", "effects"],
  },
  {
    title: tuiText("Sidebar"),
    category: tuiText("Session"),
    path: ["session", "sidebar"],
    description: tuiText("Whether the sidebar shows when there is room"),
    default: "auto",
    values: ["hide", "auto"],
    keywords: ["side panel"],
  },
  {
    title: tuiText("Scrollbar"),
    category: tuiText("Session"),
    path: ["session", "scrollbar"],
    description: tuiText("Whether a scrollbar is shown next to the chat"),
    default: false,
    values: [false, true],
    labels: ["off", "on"],
    keywords: ["scroll bar"],
  },
  {
    title: tuiText("Scroll on send"),
    category: tuiText("Session"),
    path: ["session", "submit_scroll"],
    description: tuiText("Whether sending a prompt jumps to the latest message"),
    default: "bottom",
    values: ["bottom", "keep"],
    labels: ["jump to latest", "keep position"],
    keywords: ["submit", "scroll position", "jump to latest", "follow"],
  },
  {
    title: tuiText("Thinking"),
    category: tuiText("Session"),
    path: ["session", "thinking"],
    description: tuiText("Whether model thinking is shown in the chat"),
    default: "hide",
    values: ["hide", "show"],
    keywords: ["reasoning", "chain of thought"],
  },
  {
    title: "Markdown",
    category: tuiText("Session"),
    path: ["session", "markdown"],
    description: tuiText("Whether chat markdown is rendered or shown as source"),
    default: "rendered",
    values: ["source", "rendered"],
    keywords: ["syntax", "concealment", "rendering"],
  },
  {
    title: tuiText("Tool grouping"),
    category: tuiText("Session"),
    path: ["session", "grouping"],
    description: tuiText("Whether consecutive reads and searches are grouped"),
    default: "auto",
    values: ["none", "auto"],
    keywords: ["transcript", "messages", "reads", "searches"],
  },
  {
    title: tuiText("Verbosity"),
    category: tuiText("Session"),
    path: ["session", "verbosity"],
    description: tuiText("How much tool activity is shown in the chat"),
    default: "low",
    values: ["low", "medium", "high"],
    keywords: ["detail", "activity", "summary", "transcript"],
  },
  {
    title: tuiText("Transcript images"),
    category: tuiText("Session"),
    path: ["session", "image_preview"],
    description: tuiText("Whether images are shown in the chat"),
    default: false,
    richMediaDefault: true,
    values: [false, true],
    labels: ["off", "on"],
    keywords: ["attachments", "images", "tool output"],
  },
  {
    title: tuiText("TPS"),
    category: tuiText("Session"),
    path: ["session", "tps"],
    description: tuiText("Whether tokens per second are shown for responses"),
    default: true,
    values: [false, true],
    labels: ["off", "on"],
    keywords: ["tokens per second", "throughput"],
  },
  {
    title: tuiText("New session location"),
    category: tuiText("Session"),
    path: ["session", "new_location"],
    description: tuiText("Directory new sessions start in"),
    default: "launch",
    values: ["launch", "inherit"],
    labels: ["launch directory", "active session"],
    keywords: ["directory", "cwd", "inherit"],
  },
  {
    title: tuiText("Permissions"),
    category: tuiText("Session"),
    path: ["session", "permissions"],
    description: tuiText("Whether permission requests ask you or auto accept"),
    default: "prompt",
    values: ["prompt", "autoaccept"],
    labels: ["prompt", "auto accept"],
    keywords: ["approve", "accept", "permission requests"],
  },
  {
    title: tuiText("Mode"),
    category: tuiText("Tabs"),
    path: ["tabs", "mode"],
    description: tuiText("Whether sessions open in tabs"),
    default: "auto",
    values: ["off", "on", "auto"],
  },
  {
    title: tuiText("Scope"),
    category: tuiText("Tabs"),
    path: ["tabs", "scope"],
    description: tuiText("Whether tabs are per directory or shared everywhere"),
    default: "cwd",
    values: ["cwd", "global"],
    labels: ["current directory", "global"],
  },
  {
    title: tuiText("Layout"),
    category: tuiText("Tabs"),
    path: ["tabs", "layout"],
    description: tuiText("Whether tabs run along the top or down the side"),
    default: "horizontal",
    values: ["horizontal", "vertical"],
    keywords: ["sidebar", "orientation", "left"],
  },
  {
    title: tuiText("Indicators"),
    category: tuiText("Tabs"),
    path: ["tabs", "indicators"],
    description: tuiText("Whether tabs show status icons or always numbers"),
    default: "status",
    values: ["status", "numbers"],
    labels: ["status icons", "always show numbers"],
    keywords: ["tab numbers", "number mode", "status icons"],
  },
  {
    title: tuiText("Layout"),
    category: tuiText("Diffs"),
    path: ["diffs", "view"],
    description: tuiText("Whether diffs are side by side or in one column"),
    default: "auto",
    values: ["auto", "split", "unified"],
    keywords: ["diff layout", "split diff", "unified diff"],
  },
  {
    title: tuiText("Wrapping"),
    category: tuiText("Diffs"),
    path: ["diffs", "wrap"],
    description: tuiText("Whether long lines in diffs wrap"),
    default: "word",
    values: ["none", "word"],
    keywords: ["diff wrap", "word wrap", "line wrap"],
  },
  {
    title: tuiText("File tree"),
    category: tuiText("Diffs"),
    path: ["diffs", "tree"],
    description: tuiText("Whether a file tree is shown next to diffs"),
    default: true,
    values: [false, true],
    labels: ["off", "on"],
    keywords: ["diff files"],
  },
  {
    title: tuiText("Single patch"),
    category: tuiText("Diffs"),
    path: ["diffs", "single"],
    description: tuiText("Whether diffs show one file at a time"),
    default: false,
    values: [false, true],
    labels: ["off", "on"],
    keywords: ["one file", "selected file"],
  },
  {
    title: tuiText("Scroll speed"),
    category: tuiText("Input"),
    path: ["scroll", "speed"],
    description: tuiText("How far each scroll step moves"),
    default: 3,
    step: 0.25,
    min: 0.25,
    max: 10,
    format: (value) => Number(value).toFixed(2),
    keywords: ["scrolling"],
  },
  {
    title: tuiText("Acceleration"),
    category: tuiText("Input"),
    path: ["scroll", "acceleration"],
    description: tuiText("Whether scrolling speeds up the faster you scroll"),
    default: false,
    values: [false, true],
    labels: ["off", "on"],
    keywords: ["scroll acceleration"],
  },
  {
    title: tuiText("Mouse"),
    category: tuiText("Input"),
    path: ["mouse"],
    description: tuiText("Whether the interface responds to the mouse"),
    default: true,
    values: [false, true],
    labels: ["off", "on"],
    keywords: ["mouse capture"],
  },
  {
    title: tuiText("Editor context"),
    category: tuiText("Input"),
    path: ["prompt", "editor"],
    description: tuiText("Whether your editor's selection is added to prompts"),
    default: true,
    values: [false, true],
    labels: ["off", "on"],
    keywords: ["file context", "prompt context", "editor selection"],
  },
  {
    title: tuiText("Large pastes"),
    category: tuiText("Input"),
    path: ["prompt", "paste"],
    description: tuiText("Whether large pastes are summarized or shown in full"),
    default: "compact",
    values: ["compact", "full"],
    keywords: ["paste summary", "clipboard", "pasted content"],
  },
  {
    title: tuiText("Image previews"),
    category: tuiText("Input"),
    path: ["prompt", "image_preview"],
    description: tuiText("Whether attached images are previewed in the prompt"),
    default: false,
    richMediaDefault: true,
    values: [false, true],
    labels: ["off", "on"],
    keywords: ["attachments", "clipboard", "images", "prompt"],
  },
  {
    title: tuiText("Shortcut hints"),
    category: tuiText("Input"),
    path: ["prompt", "hints"],
    description: tuiText("Whether agent and command shortcuts are shown under the prompt"),
    default: true,
    values: [false, true],
    labels: ["off", "on"],
    keywords: ["footer hints", "keybind hints", "tab agents", "ctrl+p commands", "prompt"],
  },
  {
    title: tuiText("Leader timeout"),
    category: tuiText("Input"),
    path: ["leader", "timeout"],
    description: tuiText("How long the leader key waits for the next key"),
    default: 2000,
    step: 250,
    min: 250,
    max: 10000,
    format: (value) => tuiText("{0} ms", value),
    keywords: ["leader key", "shortcut timeout"],
  },
  {
    title: tuiText("Notifications"),
    category: tuiText("Alerts"),
    path: ["attention", "notifications"],
    description: tuiText("Whether to notify when a session needs attention"),
    default: false,
    values: [false, true],
    labels: ["off", "on"],
    keywords: ["system notifications", "desktop notifications", "alerts"],
  },
  {
    title: tuiText("Sounds"),
    category: tuiText("Alerts"),
    path: ["attention", "sound"],
    description: tuiText("Whether a sound plays when a session needs attention"),
    default: false,
    values: [false, true],
    labels: ["off", "on"],
    keywords: ["audio", "sound effects", "alerts"],
  },
  {
    title: tuiText("Volume"),
    category: tuiText("Alerts"),
    path: ["attention", "volume"],
    description: tuiText("Volume of alert sounds"),
    default: 0.4,
    step: 0.1,
    min: 0,
    max: 1,
    format: (value) => `${Math.round(Number(value) * 100)}%`,
    keywords: ["sound volume", "audio volume"],
  },
  {
    title: tuiText("Release highlights"),
    category: tuiText("Alerts"),
    path: ["highlights"],
    description: tuiText("Whether release highlights are shown after an update"),
    default: true,
    values: [false, true],
    labels: ["off", "on"],
    keywords: ["what's new", "changelog", "release notes"],
  },
  {
    title: tuiText("Window title"),
    category: tuiText("Terminal"),
    path: ["terminal", "title"],
    description: tuiText("Whether the window title shows the current session"),
    default: true,
    values: [false, true],
    labels: ["off", "on"],
    keywords: ["terminal title", "tab title"],
  },
  {
    title: tuiText("Copy behavior"),
    category: tuiText("Terminal"),
    path: ["terminal", "copy"],
    description: tuiText("Whether selecting text copies it"),
    default: copyMode({}),
    values: ["manual", "select", "primary", "both"],
    keywords: ["selection", "clipboard", tuiText("primary selection"), tuiText("middle click")],
  },
  {
    title: tuiText("Developer tools"),
    category: tuiText("Debug"),
    path: ["debug", "devtools"],
    description: tuiText("Whether the developer tools bar is shown"),
    default: false,
    values: [false, true],
    labels: ["off", "on"],
    keywords: ["debug bar", "developer tools"],
  },
]

export function settingID(setting: Setting) {
  return setting.path.join(".")
}

export function DialogConfig(props: { current?: string }) {
  const config = useConfig()
  const newDesigns = useNewDesigns()
  const richMedia = useRichMedia()
  const dialog = useDialog()
  const toast = useToast()
  const themes = useThemes()
  const current = Math.max(
    0,
    settings.findIndex((setting) => settingID(setting) === props.current),
  )
  const [selected, setSelected] = createSignal(current)
  const [saving, setSaving] = createSignal(false)

  const value = (setting: Setting) => {
    const current = setting.path.reduce<unknown>((result, key) => {
      if (!result || typeof result !== "object") return undefined
      return (result as Record<string, unknown>)[key]
    }, config.data)
    // The theme context resolves aliases and missing themes, so it names what is actually shown.
    if (setting.path.join(".") === "theme.name") return themes.selected
    return current ?? (richMedia() && "richMediaDefault" in setting ? setting.richMediaDefault : setting.default)
  }
  const values = (setting: Setting) =>
    setting.path.join(".") === "theme.name"
      ? Object.keys(themes.all()).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))
      : setting.values
  const display = (setting: Setting) => {
    const current = value(setting)
    if (setting.format) return setting.format(current)
    const index = setting.values?.indexOf(current)
    return index === undefined || index < 0 ? String(current) : settingLabel(setting.labels?.[index] ?? String(current))
  }
  const options = createMemo(() =>
    settings.map((setting, index) => ({
      title: setting.title,
      category: setting.category,
      searchText: setting.keywords?.join(" "),
      footer: newDesigns() ? (
        <DialogSelectChoice value={display(setting)} active={selected() === index} open={setting.open !== undefined} />
      ) : (
        display(setting)
      ),
      footerOverhang: newDesigns() ? 2 : undefined,
      detail: newDesigns() ? setting.description : undefined,
      value: index,
    })),
  )

  async function change(direction: number, index = selected()) {
    if (saving()) return
    const setting = settings[index]
    const current = value(setting)
    const choices = values(setting)
    const next = choices
      ? choices[(choices.indexOf(current) + direction + choices.length) % choices.length]
      : Math.min(setting.max!, Math.max(setting.min!, Number(current) + direction * setting.step!))
    if (next === current) return
    setSaving(true)
    await config
      .update((draft) => {
        const parent = setting.path.slice(0, -1).reduce<Record<string, unknown>>((result, key) => {
          if (!result[key] || typeof result[key] !== "object") result[key] = {}
          return result[key] as Record<string, unknown>
        }, draft)
        parent[setting.path.at(-1)!] = next
      })
      .catch(toast.error)
      .finally(() => setSaving(false))
  }

  return (
    <DialogSelect
      title={tuiText("Settings")}
      searchInTitle
      titlePlaceholder={tuiText("Search settings")}
      options={options()}
      // Under new designs the opening setting is focused without the current-item marker; changing a value keeps the
      // selection where it is.
      current={newDesigns() ? undefined : current}
      focusTarget={newDesigns() ? current : undefined}
      preserveSelection={newDesigns()}
      filterThreshold={0.7}
      onMove={(option) => setSelected(option.value)}
      onSelect={(option) => {
        const open = settings[option.value].open
        if (newDesigns() && open) return open(dialog)
        void change(1, option.value)
      }}
      footerHints={newDesigns() ? [] : [{ title: tuiText("change"), label: "←/→" }]}
      bindings={[
        {
          bind: "left",
          title: tuiText("Previous value"),
          group: tuiText("Settings"),
          run: () => void change(-1),
        },
        {
          bind: "right",
          title: tuiText("Next value"),
          group: tuiText("Settings"),
          run: () => void change(1),
        },
      ]}
    />
  )
}
