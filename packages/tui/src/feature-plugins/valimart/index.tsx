import { Plugin } from "@opencode/plugin/tui"
import { Show } from "solid-js"
import { useTheme } from "../../context/theme"
import { ValimartPage } from "./page"
import { createValimartStore, type ValimartStore } from "./store"

const ROUTE_NAME = "valimart"

function ValimartStatus(props: { store: ValimartStore; onOpen: () => void }) {
  const theme = useTheme()
  const status = () => props.store.status()
  const tone = () => {
    const phase = status()?.phase
    if (phase === "ready") return theme.text.feedback.success.base
    if (phase === "degraded") return theme.text.feedback.warning.base
    if (phase === "discovering") return theme.text.feedback.info.base
    return theme.text.muted
  }
  return (
    <Show when={status() && status()!.phase !== "needs-origin"}>
      <box flexShrink={0} flexDirection="row" gap={1} onMouseUp={props.onOpen}>
        <text fg={tone()}>◆</text>
        <text fg={theme.text.muted} wrapMode="none">
          {status()!.employee?.displayName ?? "Valimart"}
        </text>
      </box>
    </Show>
  )
}

export default Plugin.define({
  id: "valimart.harness.workbench",
  setup(context) {
    const { store, dispose } = createValimartStore(context)
    let previous: ReturnType<Plugin.Context["ui"]["router"]["current"]> = { type: "home" }

    const open = () => {
      const current = context.ui.router.current()
      if (current.type === "plugin" && current.name === ROUTE_NAME) return
      previous = { ...current }
      context.ui.dialog.clear()
      context.ui.router.navigate({ type: "plugin", name: ROUTE_NAME })
    }

    const close = () => context.ui.router.navigate(previous)

    context.ui.router.register({
      name: ROUTE_NAME,
      render: () => <ValimartPage context={context} store={store} onClose={close} />,
    })

    context.ui.slot({
      append: "app",
      render() {
        context.keymap.layer(() => ({
          mode: "global",
          commands: [
            {
              id: "valimart.open",
              title: "Valimart 公司工作台",
              description: "员工登录、公司模型、个人端点、KRouter 记忆、禅道任务、共享配置与用量",
              group: "Valimart",
              slash: { name: "valimart" },
              palette: true,
              run: open,
            },
          ],
        }))
        return null
      },
    })

    context.ui.slot({
      append: "home.footer.status",
      render: () => <ValimartStatus store={store} onOpen={open} />,
    })

    context.ui.slot({
      append: "prompt.footer.status",
      render: () => <ValimartStatus store={store} onOpen={open} />,
    })

    return dispose
  },
})
