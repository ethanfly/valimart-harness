import type { RpcClient } from "@opencode/client"
import type { Plugin } from "@opencode/plugin/tui"
import { Valimart } from "@opencode/schema/valimart"
import { createSignal, type Accessor } from "solid-js"

export type ValimartRpc = RpcClient<typeof Valimart.Definition>
export type ToastVariant = "info" | "success" | "warning" | "error"

export interface ValimartStore {
  readonly rpc: ValimartRpc
  readonly status: Accessor<Valimart.Status | undefined>
  readonly notices: Accessor<readonly Valimart.Notice[]>
  readonly busy: Accessor<string | undefined>
  readonly error: Accessor<string | undefined>
  readonly refresh: () => Promise<void>
  readonly run: <T>(
    label: string,
    action: () => Promise<T>,
    options?: { readonly success?: string },
  ) => Promise<T | undefined>
  readonly toast: (message: string, variant?: ToastVariant, title?: string) => void
  readonly setStatus: (status: Valimart.Status) => void
}

export const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function createValimartStore(context: Plugin.Context) {
  const rpc = context.client.rpc(Valimart.Definition)
  const [status, setStatus] = createSignal<Valimart.Status>()
  const [notices, setNotices] = createSignal<readonly Valimart.Notice[]>([])
  const [busy, setBusy] = createSignal<string>()
  const [error, setError] = createSignal<string>()

  const toast = (message: string, variant: ToastVariant = "info", title?: string) =>
    context.ui.toast.show({ ...(title ? { title } : {}), message, variant, duration: 4500 })

  const run = async <T,>(
    label: string,
    action: () => Promise<T>,
    options?: { readonly success?: string },
  ): Promise<T | undefined> => {
    setBusy(label)
    setError(undefined)
    try {
      const result = await action()
      if (options?.success) toast(options.success, "success", label)
      return result
    } catch (cause) {
      const message = errorText(cause)
      setError(message)
      toast(message, "error", label)
      return undefined
    } finally {
      setBusy(undefined)
    }
  }

  let refreshing = false
  let requested = false
  const refresh = async () => {
    if (refreshing) {
      requested = true
      return
    }
    refreshing = true
    const previous = status()
    try {
      const next = await rpc.status({})
      if (status() === previous) {
        setStatus(next)
        setError(undefined)
      }
    } catch {
      if (status() === previous) setError("暂时无法连接工作台服务。请按 r 重试，或按 g 填写网关地址。")
    } finally {
      refreshing = false
      if (requested) {
        requested = false
        if (!status() || error()) void refresh()
      }
    }
  }

  const unsubscribers = [
    rpc.events.on("changed", (event) => {
      if (!status()) setError(undefined)
      setStatus(event.data)
    }),
    rpc.events.on("notices", (event) => {
      setNotices(event.data.items)
    }),
    context.data.on("server.connected", () => void refresh()),
    // 冷启动时状态请求可能早于 RPC 注册，插件加载完成后再读取一次。
    context.data.on("plugin.updated", () => {
      if (!status()) void refresh()
    }),
  ]

  void refresh()

  const store: ValimartStore = {
    rpc,
    status,
    notices,
    busy,
    error,
    refresh,
    run,
    toast,
    setStatus,
  }

  return {
    store,
    dispose: () => {
      requested = false
      for (const unsubscribe of unsubscribers) unsubscribe()
    },
  }
}
