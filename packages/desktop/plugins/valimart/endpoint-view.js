const ui = require("@opencode/ui")

const label = { size: 13, weight: "medium", lineHeight: 18, color: "text-strong" }
const muted = { size: 12, lineHeight: 18, color: "text-muted", wrap: true, w: "full" }
const card = { w: "full", radius: 12, border: "border-weak", borderWidth: 1, pad: 16, gap: 12 }

function notice(message, danger) {
    return ui.row({ w: "full", radius: 8, pad: 12, gap: 8, fill: danger ? "status-danger-bg" : "surface-1", align: "start" }, [
        ui.icon(danger ? "warning" : "lock", { color: danger ? "status-danger" : "icon-base", size: 15, shrink: false }),
        ui.col({ grow: 1, minW: 0 }, [ui.text(message, { ...muted, color: "text-base" })]),
    ])
}

const page = ({ title, I18n, items, error, busy, refresh, edit, remove, narrow }) => {
    const children = [
        ui.row({ key: "valimart-endpoint-add", w: "full", align: "center", wrap: true, gap: 10 }, [
            ui.button({ key: "endpoint-add", text: title("add"), icon: "plus", variant: "contrast", disabled: busy, onPress: () => edit(null) }),
            ui.button({ key: "endpoint-refresh", text: I18n.T("action.refresh"), icon: "refresh", variant: "ghost", loading: busy, disabled: busy, onPress: refresh }),
        ]),
        notice(title("privacy"), false),
    ]
    if (error) children.push(notice(error, true))
    if (!items && !error) children.push(ui.text(title("loading"), muted))
    if (items && !items.length) children.push(ui.col({ ...card, gap: 8 }, [
        ui.text(title("empty"), label),
        ui.text(title("emptyHint"), muted),
    ]))
    for (const item of items || []) {
        const info = ui.col({ gap: 4, ...(narrow ? { w: "full" } : { grow: 1, minW: 0 }) }, [
            ui.text(item.name, { ...label, size: 15, lineHeight: 21, w: "full", wrap: true }),
            ui.text(item.baseURL, { ...muted, mono: true }),
        ])
        const actions = ui.row({ gap: 6, align: "center", shrink: false }, [
            ui.button({ key: "edit-" + item.id, text: title("edit"), icon: "edit", variant: "neutral", size: "small", disabled: busy, onPress: () => edit(item) }),
            ui.iconButton({ key: "remove-" + item.id, label: title("remove"), icon: "trash", variant: "ghost-muted", disabled: busy, onPress: () => remove(item) }),
        ])
        children.push(ui.col({ ...card, key: item.id }, [
            narrow ? ui.col({ w: "full", gap: 10 }, [info, actions]) : ui.row({ w: "full", gap: 12, align: "center" }, [info, actions]),
            ui.row({ gap: 8, w: "full", wrap: true, align: "center" }, [
                ui.pill({ text: I18n.T("models.protocol." + item.protocol), icon: "code" }),
                ui.pill({ text: title("count", { count: String(item.models.length) }) }),
                ui.pill({ text: title(item.hasKey ? "keyed" : "anonymous"), icon: "lock" }),
            ]),
            ui.text(item.models.join("  ·  "), { ...muted, color: "text-base" }),
        ]))
    }
    return ui.col({ key: "endpoint-page", w: "full", gap: 14, pb: 24 }, children)
}

const form = ({ title, I18n, draft, editors, busy, narrow, change, save, cancel }) => {
    const inset = 16
    const hasKey = draft.item?.hasKey === true
    const group = (name, child) => ui.col({ key: "ep-" + name, w: "full", gap: 6 }, [ui.text(title(name), { ...label, wrap: true, w: "full" }), child])
    const field = (name, editor, hint, options) => group(name, ui.field({
        key: "ep-field-" + name, editor, label: title(name), placeholder: hint, disabled: busy, size: "large", w: "full", ...options,
    }))
    const plain = /^http:\/\//i.test(editors.url.Text().trim())
    const fields = [
        field("name", editors.name, title("nameHint")),
        group("protocol", ui.col({ w: "full", pad: 4, radius: 8, fill: "surface-1", border: "border-weak", borderWidth: 1 }, [ui.select({
            key: "endpoint-protocol", label: title("protocol"), value: draft.protocol, disabled: busy, w: "full",
            options: [
                { value: "chat-completions", label: "OpenAI · Chat Completions" },
                { value: "responses", label: "OpenAI · Responses" },
                { value: "messages", label: "Anthropic · Messages" },
            ],
            onChange: (event) => change({ protocol: event.value }),
        })])),
        field("address", editors.url, "https://api.example.com/v1", { mono: true }),
        ...(plain ? [ui.text(title("plain"), muted)] : []),
        field("models", editors.models, title("modelHint"), { mono: true }),
        field("apiKey", editors.key, title(hasKey && !draft.clearKey ? "keep" : "noKey"), { secure: true, disabled: busy || draft.clearKey }),
    ]
    if (hasKey) fields.push(ui.row({ w: "full", gap: 12, align: "center" }, [
        ui.text(title("clear"), { ...label, grow: 1, wrap: true }),
        ui.switch({ key: "endpoint-clear", label: title("clear"), disabled: busy, checked: draft.clearKey, onChange: (event) => change({ clearKey: event.checked === true }) }),
    ]))
    const hint = draft.error || title("privacy")
    const incomplete = !editors.name.Text().trim() || !editors.url.Text().trim() || !editors.models.Text().trim()
    return ui.col({ key: "endpoint-dialog", w: "full" }, [
        ui.dialogHeader({ title: title(draft.item ? "edit" : "add"), description: title("available"), closeLabel: I18n.T("action.close") }),
        ui.col({ key: "endpoint-fields", w: "full", h: narrow ? 310 : 342 + (hasKey ? 36 : 0) + (plain ? 30 : 0), minH: 0, shrink: true, scrollY: true, px: inset, pb: 8, gap: 12 }, fields),
        ui.col({ w: "full", px: inset, pt: 8 }, [notice(hint, Boolean(draft.error))]),
        ui.row({ w: "full", px: inset, pt: 14, pb: inset, gap: 10, align: "center", wrap: true }, [
            ui.spacer(),
            ui.button({ key: "endpoint-cancel", text: I18n.T("action.cancel"), variant: "ghost", disabled: busy, onPress: cancel }),
            ui.button({ key: "endpoint-save", text: title("save"), variant: "contrast", icon: "check", loading: busy, disabled: busy || incomplete, onPress: save }),
        ]),
    ])
}

module.exports = { page, form }
