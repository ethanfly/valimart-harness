import { tuiText } from "../util/i18n"
import { TextareaRenderable } from "@opentui/core"
import { Keymap } from "../context/keymap"
import { useTheme } from "../context/theme"
import { DialogButtons, DialogFooter, DialogHeader, DialogLayout, useDialog, type DialogSize } from "./dialog"
import { Show, createEffect, createSignal, onMount, type JSX } from "solid-js"
import { Spinner } from "../component/spinner"
import { useCursorStyle, useNewDesigns } from "../config"
import { useRenderer } from "@opentui/solid"

export type DialogPromptAction = {
  title: string
  /** Keymap command id, bound while the prompt input is focused and shown in the footer. */
  command: string
  /** Keymap command title, e.g. for help listings. Defaults to `title`. */
  commandTitle?: string
  onTrigger: (prompt: { setValue: (value: string) => void }) => void
}

export type DialogPromptProps = {
  secure?: boolean
  title: string
  size?: DialogSize
  /** Muted line below the title, under the "new-designs" experiment. */
  subtitle?: string
  description?: () => JSX.Element
  placeholder?: string
  value?: string
  busy?: boolean
  busyText?: string
  actions?: DialogPromptAction[]
  onConfirm?: (value: string) => void
  onCancel?: () => void
}

export function DialogPrompt(props: DialogPromptProps) {
  const dialog = useDialog()
  const renderer = useRenderer()
  const theme = useTheme().surface("dialog")
  const cursorStyle = useCursorStyle()
  const newDesigns = useNewDesigns()
  const [textareaTarget, setTextareaTarget] = createSignal<TextareaRenderable>()
  const [mask, setMask] = createSignal("")
  let textarea: TextareaRenderable

  function confirm() {
    if (props.busy) return
    props.onConfirm?.(textarea.plainText)
  }

  const handle = {
    setValue(value: string) {
      textarea.setText(value)
      textarea.gotoLineEnd()
    },
  }

  const extraActions = () =>
    (props.actions ?? []).map((action) => ({
      title: action.title,
      command: action.command,
      disabled: props.busy,
      onTrigger: () => action.onTrigger(handle),
    }))

  Keymap.createLayer(() => ({
    mode: "modal",
    target: textareaTarget,
    enabled: textareaTarget() !== undefined && !props.busy,
    // Dialog form semantics must win over the global managed textarea input layer.
    priority: 1,
    commands: [
      {
        id: "dialog.prompt.submit",
        title: tuiText("Submit dialog prompt"),
        group: tuiText("Dialog"),
        run: confirm,
      },
      ...(props.actions ?? []).map((action) => ({
        id: action.command,
        title: action.commandTitle ?? action.title,
        group: tuiText("Dialog"),
        run: () => action.onTrigger(handle),
      })),
    ],
  }))

  Keymap.createLayer(() => ({
    mode: "modal",
    enabled: props.onCancel !== undefined,
    priority: 1,
    commands: [
      {
        bind: "escape",
        title: tuiText("Back"),
        group: tuiText("Dialog"),
        run: () => {
          if (renderer.getSelection()) {
            renderer.clearSelection()
            return
          }
          if (!props.busy) props.onCancel?.()
        },
      },
    ],
  }))

  onMount(() => {
    dialog.setSize(props.size ?? "medium")
    setTimeout(() => {
      if (!textarea || textarea.isDestroyed) return
      if (props.busy) return
      textarea.focus()
    }, 1)
    textarea.gotoLineEnd()
  })

  createEffect(() => {
    if (!textarea || textarea.isDestroyed) return
    const traits = props.busy
      ? {
          suspend: true,
          status: "BUSY",
        }
      : {}
    textarea.traits = traits
    if (props.busy) {
      textarea.blur()
      return
    }
    textarea.focus()
  })

  return (
    <DialogLayout
      header={
        <DialogHeader
          title={props.title}
          description={props.subtitle}
          onClose={() => {
            if (!props.busy) (props.onCancel ?? dialog.clear)()
          }}
        />
      }
      buttons={
        newDesigns() ? (
          <DialogButtons buttons={[{ label: tuiText("Submit"), run: confirm }]} active={0} hints={extraActions()} />
        ) : undefined
      }
      legacyFooter={
        <Show when={!props.busy} fallback={<text fg={theme.text.muted}>{tuiText("processing…")}</text>}>
          <DialogFooter
            actions={{
              secondary: [
                { title: tuiText("submit"), command: "dialog.prompt.submit", onTrigger: confirm },
                ...extraActions(),
              ],
            }}
          />
        </Show>
      }
    >
      <box gap={1}>
        {props.description?.()}
        <box height={1}>
          <Show when={props.secure}>
            <text wrapMode="none" fg={mask() ? theme.text.formfield.base : theme.text.muted}>
              {mask() || props.placeholder || tuiText("Enter text")}
            </text>
          </Show>
          <textarea
            height={1}
            wrapMode="none"
            ref={(val: TextareaRenderable) => {
              textarea = val
              setTextareaTarget(val)
            }}
            initialValue={props.secure ? "" : props.value}
            selectable={!props.secure}
            position={props.secure ? "absolute" : "relative"}
            width="100%"
            opacity={props.secure ? 0 : 1}
            onContentChange={
              props.secure ? () => setMask("•".repeat(Array.from(textarea.plainText).length)) : undefined
            }
            placeholder={props.placeholder ?? tuiText("Enter text")}
            placeholderColor={theme.text.muted}
            textColor={props.busy ? theme.text.formfield.disabled : theme.text.formfield.base}
            focusedTextColor={props.busy ? theme.text.formfield.disabled : theme.text.formfield.base}
            cursorColor={props.busy ? theme.background.formfield.disabled : theme.text.base}
            cursorStyle={cursorStyle()}
          />
        </box>
        <Show when={props.busy}>
          <Spinner color={theme.text.muted}>{props.busyText ?? tuiText("Working…")}</Spinner>
        </Show>
      </box>
    </DialogLayout>
  )
}
