const machine = require("./machine")

const limit = 128
const unique = (values) => Array.from(new Set(values))

function editing(item, compact) {
    const selected = item ? item.models.slice() : []
    return {
        phase: "editing",
        form: {
            item, compact, protocol: item?.protocol || "chat-completions", clearKey: false,
            selected, imageModels: item?.imageModels?.slice() || [], catalogImages: [], manual: selected, catalog: null, error: "",
        },
    }
}

function step(state, event) {
    if (state.phase === "disposed") return state
    if (event.type === "dispose") return { phase: "disposed" }
    if (event.type === "close") return { phase: "closed" }
    if (event.type === "open") return event.id ? { phase: "loading", id: event.id, action: event.action } : editing(null, false)
    if (state.phase === "loading") {
        if (event.type === "failed") return { ...state, phase: "failed", error: event.message }
        if (event.type === "loaded") return state.action === "delete" ? { phase: "confirm", item: event.item } : editing(event.item, state.action === "models")
    }
    if (state.phase === "failed" && event.type === "retry") return { phase: "loading", id: state.id, action: state.action }
    if (state.phase === "confirm" && event.type === "delete") return { phase: "deleting", item: state.item }
    const form = state.form
    if (!form) return state
    const update = (patch) => ({ phase: "editing", form: { ...form, error: "", ...patch } })
    if (event.type === "failed") return update({ error: event.message })
    if (event.type === "discovered" && state.phase === "discovering") {
        return update({
            compact: form.compact || event.compact,
            catalog: event.ids,
            catalogImages: event.images || [],
            manual: unique(form.manual.concat(form.selected)),
        })
    }
    if (state.phase !== "editing") return state
    switch (event.type) {
        case "discover": return { phase: "discovering", form: { ...form, error: "" } }
        case "save": return { phase: "saving", form: { ...form, error: "" } }
        case "details": return update({ compact: event.compact })
        case "connection": return update({ ...event.patch, catalog: null, catalogImages: [], manual: unique(form.manual.concat(form.selected)) })
        case "image": {
            const imageModels = event.checked ? unique(form.imageModels.concat(event.id)) : form.imageModels.filter((id) => id !== event.id)
            return update({ imageModels: imageModels.filter((id) => form.selected.includes(id)) })
        }
        case "select": {
            const ids = new Set(event.ids)
            const selected = event.checked ? unique(form.selected.concat(event.ids)) : form.selected.filter((id) => !ids.has(id))
            if (selected.length > limit) return update({ error: event.limitMessage })
            const imageModels = new Set(form.imageModels)
            for (const id of event.ids) {
                if (!event.checked) imageModels.delete(id)
                else if (form.catalogImages.includes(id)) imageModels.add(id)
            }
            return update({
                selected,
                imageModels: Array.from(imageModels).filter((id) => selected.includes(id)),
                manual: event.manual ? unique(form.manual.concat(event.ids)) : form.manual,
                compact: form.compact || event.compact,
            })
        }
        default: return state
    }
}

module.exports = (ctx, env, { Server, Dialog, Layout, Toast }) => {
    const { I18n, changed, actions } = env
    const title = (key, args) => I18n.T("endpoint." + key, args || {})
    let state = { phase: "closed" }
    let editors = null
    let notification = null

    function send(event) {
        const next = step(state, event)
        if (next === state) return
        state = next
        if (event.type !== "dispose") changed.Fire()
    }

    function close() {
        send({ type: "close" })
        if (editors) editors.key.SetText("")
    }

    function cancel() {
        if (Dialog.IsOpen("endpoint")) Dialog.Close()
        close()
    }

    function select(ids, checked, manual = false) {
        if (state.phase !== "editing") return
        const compact = manual && Boolean(editors.name.Text().trim() && editors.url.Text().trim())
        send({ type: "select", ids, checked, manual, compact, limitMessage: title("limit") })
        if (manual && !state.form.error) editors.query.SetText("")
    }

    function addManual() {
        if (state.phase !== "editing") return
        const ids = editors.query.Text().split(/[,，\r\n]/).map((id) => id.trim()).filter(Boolean)
        if (ids.length) select(ids, true, true)
    }

    function populate(item) {
        if (!editors) {
            editors = { name: ctx.CreateEditor(""), url: ctx.CreateEditor(""), key: ctx.CreateEditor(""), query: ctx.CreateEditor("") }
            for (const editor of [editors.url, editors.key]) {
                editor.Changed.Connect(() => send({ type: "connection" }))
            }
            editors.name.Changed.Connect(() => changed.Fire())
            editors.query.Changed.Connect(() => changed.Fire())
            editors.query.Submitted.Connect(addManual)
        }
        editors.name.SetText(item?.name || "")
        editors.url.SetText(item?.baseURL || "")
        editors.key.SetText("")
        editors.query.SetText("")
    }

    async function request(input) {
        const pending = state
        function fail(message) {
            if (state !== pending) return
            if (pending.action === "delete" || pending.phase === "deleting") {
                close()
                Toast.Error(title("remove"), message)
            } else send({ type: "failed", message })
        }
        try {
            const response = await Server.RpcAsync("valimart.harness", "endpoints", input, { server: "local", timeout: 20 })
            if (state !== pending) return
            const result = machine.unwrapRpc(response, title("unavailable"))
            if (!result?.ok || !Array.isArray(result.items)) return fail(result?.message || title("unavailable"))
            if (input.action === "list") {
                const item = result.items.find((entry) => entry.id === pending.id)
                if (!item) return fail(title("missing"))
                if (pending.action !== "delete") populate(item)
                send({ type: "loaded", item })
                if (state.phase === "confirm") return remove(item)
                if (state.form.compact) editors.query.Focus()
                return
            }
            if (input.action === "discover") {
                if (!Array.isArray(result.discovered)) return fail(title("unavailable"))
                const compact = result.discovered.length > 0 && Boolean(editors.name.Text().trim())
                send({ type: "discovered", ids: result.discovered, images: result.discoveredImages, compact })
                if (result.discovered.length) editors.query.Focus()
                return
            }
            if (input.action === "save") cancel()
            else close()
            if (!Layout.Narrow()) {
                notification = Toast.Show({ title: title(input.action === "delete" ? "deleted" : "saved"), variant: "success", duration: 1.5 })
            }
        } catch {
            fail(title("unavailable"))
        }
    }

    async function remove(item) {
        const pending = state
        const confirmed = await Dialog.ConfirmAsync({
            title: title("confirm", { name: item.name }),
            body: title("confirmBody"),
            confirmLabel: title("remove"),
            cancelLabel: I18n.T("action.cancel"),
            destructive: true,
        })
        if (state !== pending) return
        if (!confirmed) return close()
        send({ type: "delete" })
        await request({ action: "delete", id: item.id })
    }

    function submit(action) {
        if (state.phase !== "editing") return
        const form = state.form
        const apiKey = editors.key.Text().trim()
        const input = {
            action,
            ...(form.item ? { id: form.item.id } : {}),
            baseURL: editors.url.Text().trim(),
            protocol: form.protocol,
            ...(form.clearKey ? { clearKey: true } : apiKey ? { apiKey } : {}),
            ...(action === "save" ? { name: editors.name.Text().trim(), models: form.selected, imageModels: form.imageModels.filter((id) => form.selected.includes(id)) } : {}),
        }
        send({ type: action })
        void request(input)
    }

    function open(input) {
        if (state.phase !== "closed") return false
        const [action, id] = (input || "add").split(":")
        if (input && (!id || !["edit", "models", "delete"].includes(action))) return false
        notification?.Dismiss()
        notification = null
        if (!id) populate(null)
        send({ type: "open", action, id })
        if (action !== "delete") Dialog.Open("endpoint", {})
        if (id) void request({ action: "list" })
        else editors.name.Focus()
    }

    actions.manageModels = () => Layout.OpenSettings("models")
    ctx.AddCommand({
        id: "provider", title: title("add"), group: I18n.T("command.group"), hidden: true, run: open,
    })
    ctx.AddDialog({
        id: "endpoint", title: title("title"), size: "large", radius: 14,
        onDismiss: close,
        render: (view) => {
            const narrow = Layout.Narrow()
            const version = env.version(...(editors ? Object.values(editors) : [])) + "|" + narrow
            return view.Memo("endpoint-form", version, () => require("./endpoint-view").form({
                title, I18n, state, editors, narrow, version, cancel, submit, select, addManual,
                image: (id, checked) => {
                    if (state.phase !== "editing") return
                    send({ type: "image", id, checked })
                },
                retry: () => {
                    if (state.phase !== "failed") return
                    send({ type: "retry" })
                    void request({ action: "list" })
                },
                change: (patch) => {
                    if (state.phase !== "editing") return
                    if (patch.clearKey) editors.key.SetText("")
                    send({ type: "connection", patch })
                },
                details: (compact) => send({ type: "details", compact }),
            }))
        },
    })
    ctx.Disposing.Connect(() => send({ type: "dispose" }))
}
