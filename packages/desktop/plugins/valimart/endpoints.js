const machine = require("./machine")

module.exports = (ctx, env, { Server, Dialog, Layout, Toast }) => {
    const { I18n, changed, actions } = env
    const title = (key, args) => I18n.T("endpoint." + key, args || {})
    const id = "valimart-endpoints"
    let disposed = false
    let items = null
    let busy = false
    let error = ""
    let draft = null
    let editors = null

    const close = () => {
        draft = null
        if (editors) editors.key.SetText("")
        changed.Fire()
    }

    async function request(input, form) {
        if (disposed || busy) return
        busy = true
        error = ""
        if (form) form.error = ""
        changed.Fire()
        try {
            const response = await Server.RpcAsync("valimart.harness", "endpoints", input, { server: "local", timeout: 20 })
            if (disposed) return
            const result = machine.unwrapRpc(response, title("unavailable"))
            if (!Array.isArray(result?.items)) throw new Error(title("unavailable"))
            items = result.items
            if (!result.ok) {
                const message = result.message || title("unavailable")
                if (form && form === draft) form.error = message
                else error = message
                return
            }
            if (form && form === draft && Dialog.IsOpen("endpoint")) Dialog.Close()
            if (input.action !== "list") Toast.Success(title(input.action === "delete" ? "deleted" : "saved"))
        } catch {
            if (disposed) return
            if (form && form === draft) form.error = title("unavailable")
            else error = title("unavailable")
        } finally {
            busy = false
            if (!disposed) changed.Fire()
        }
    }

    function edit(item) {
        if (busy || disposed) return
        if (!editors) {
            editors = { name: ctx.CreateEditor(""), url: ctx.CreateEditor(""), models: ctx.CreateEditor(""), key: ctx.CreateEditor("") }
            for (const editor of Object.values(editors)) editor.Changed.Connect(() => changed.Fire())
        }
        editors.name.SetText(item?.name || "")
        editors.url.SetText(item?.baseURL || "")
        editors.models.SetText(item ? item.models.join(", ") : "")
        editors.key.SetText("")
        draft = { item, protocol: item?.protocol || "chat-completions", clearKey: false, error: "" }
        Dialog.Open("endpoint", {})
        editors.name.Focus()
        changed.Fire()
    }

    async function remove(item) {
        const confirmed = await Dialog.ConfirmAsync({
            title: title("confirm", { name: item.name }),
            body: title("confirmBody"),
            confirmLabel: title("remove"),
            cancelLabel: I18n.T("action.cancel"),
            destructive: true,
        })
        if (confirmed) await request({ action: "delete", id: item.id })
    }

    function save() {
        if (!draft || busy) return
        const apiKey = editors.key.Text().trim()
        void request({
            action: "save",
            ...(draft.item ? { id: draft.item.id } : {}),
            name: editors.name.Text().trim(),
            baseURL: editors.url.Text().trim(),
            protocol: draft.protocol,
            models: editors.models.Text().split(/[,，]/).map((value) => value.trim()),
            ...(draft.clearKey ? { clearKey: true } : apiKey ? { apiKey } : {}),
        }, draft)
    }

    const refresh = () => request({ action: "list" })
    const render = () => require("./endpoint-view")
    actions.addEndpoint = () => edit(null)
    ctx.AddSettingsPage({
        id,
        title: title("title"),
        description: title("subtitle"),
        icon: "server",
        entries: [{ id: "valimart-endpoint-add", title: title("add"), description: title("subtitle"), keywords: "API URL OpenAI Anthropic provider 模型 密钥" }],
        render: (view) => {
            if (!items && !busy && !error) task.delay(0, refresh)
            const narrow = Layout.Narrow()
            return view.Memo("endpoint-list", env.version() + "|" + narrow, () => render().page({
                title, I18n, items, error, busy, refresh, edit, remove, narrow,
            }))
        },
    })
    ctx.AddDialog({
        id: "endpoint",
        title: title("title"),
        size: "normal",
        radius: 16,
        onDismiss: close,
        render: (view) => {
            if (!draft || !editors) return null
            const narrow = Layout.Narrow()
            return view.Memo("endpoint-form", env.version(...Object.values(editors)) + "|" + narrow, () => render().form({
                title, I18n, editors, draft, busy, narrow, save,
                cancel: () => Dialog.Close(),
                change: (patch) => {
                    if (!draft || busy) return
                    Object.assign(draft, patch)
                    if (draft.clearKey) editors.key.SetText("")
                    changed.Fire()
                },
            }))
        },
    })
    Server.OnEvent("model.updated", { server: "local" }).Connect(() => {
        if (items && !busy) void refresh()
    })
    Server.Connected.Connect((connected) => {
        if (connected && (items || error) && !busy) void refresh()
    })
    Server.OnEvent("plugin.updated", { server: "local" }).Connect(() => {
        if (error && !items && !busy) void refresh()
    })
    ctx.Disposing.Connect(() => {
        disposed = true
        draft = null
        items = null
    })
}
