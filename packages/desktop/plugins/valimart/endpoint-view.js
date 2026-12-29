const ui = require("@opencode/ui")

const label = { size: 13, weight: "medium", lineHeight: 18, color: "text-strong" }
const muted = { size: 12, lineHeight: 18, color: "text-muted", wrap: true }
const flexible = { grow: 1, shrink: true, minW: 0 }
const rowHeight = 34
const field = (key, editor, placeholder, props) => ui.field({
    key: "ep-field-" + key, editor, placeholder, label: placeholder, size: "large", w: "full", ...props,
})

function notice(message, error) {
    return ui.row({ w: "full", gap: 7, align: "start" }, [
        ui.icon(error ? "warning" : "lock", { color: error ? "status-danger" : "icon-weak", size: 14, shrink: false, mt: 2 }),
        ui.text(message, { ...muted, ...flexible, color: error ? "status-danger" : "text-muted", role: error ? "alert" : "status" }),
    ])
}

function connection({ title, state, editors, narrow, change, details }, busy) {
    const draft = state.form
    if (draft.compact) {
        return ui.row({ key: "provider-summary", w: "full", gap: 10, align: "center" }, [
            ui.col({ ...flexible, gap: 3 }, [
                ui.text(editors.name.Text().trim(), { ...label, truncate: true, w: "full" }),
                ui.text(editors.url.Text().trim(), { size: 12, color: "text-muted", truncate: true, w: "full", dir: "ltr" }),
            ]),
            ui.button({ key: "provider-details", text: title("edit"), icon: "edit", variant: "neutral", disabled: busy, onPress: () => details(false) }),
        ])
    }
    const group = (name, child) => ui.col({ key: "ep-" + name, w: "full", gap: 5 }, [ui.text(title(name), label), child])
    const name = group("name", field("name", editors.name, title("nameHint"), { disabled: busy, label: title("name") }))
    const protocol = group("protocol", ui.col({ w: "full", h: 34, pad: 3, radius: 8, border: "border-weak", fill: "surface-1" }, [
        ui.select({
            key: "endpoint-protocol", label: title("protocol"), value: draft.protocol, disabled: busy, w: "full",
            options: [
                { value: "chat-completions", label: "OpenAI · Chat Completions" },
                { value: "responses", label: "OpenAI · Responses" },
                { value: "messages", label: "Anthropic · Messages" },
            ],
            onChange: (event) => change({ protocol: event.value }),
        }),
    ]))
    const hasKey = draft.item?.hasKey === true
    const keyTitle = ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
        ui.text(title("apiKey"), label),
        ...(hasKey ? [ui.spacer(), ui.checkbox({
            key: "endpoint-clear", text: title("clear"), checked: draft.clearKey, disabled: busy,
            onChange: (event) => change({ clearKey: event.checked === true }),
        })] : []),
    ])
    return ui.col({ key: "provider-connection", w: "full", gap: narrow ? 8 : 12 }, [
        ...(narrow ? [name, protocol] : [ui.row({ w: "full", gap: 14, align: "start" }, [
            ui.col({ ...flexible, w: 0 }, [name]), ui.col({ ...flexible, w: 0 }, [protocol]),
        ])]),
        group("address", field("address", editors.url, "https://api.example.com/v1", { disabled: busy, label: title("address"), dir: "ltr" })),
        ui.col({ w: "full", gap: 5 }, [
            keyTitle,
            field("apiKey", editors.key, title(hasKey && !draft.clearKey ? "keep" : "noKey"), {
                secure: true, label: title("apiKey"), disabled: busy || draft.clearKey, dir: "ltr",
            }),
        ]),
        ...(/^http:\/\//i.test(editors.url.Text().trim()) ? [ui.text(title("plain"), { ...muted, w: "full" })] : []),
    ])
}

function modelList({ title, state, version, select, image, editors }, busy) {
    const draft = state.form
    const query = editors.query.Text().trim().toLowerCase()
    const selected = new Set(draft.selected)
    const images = new Set(draft.imageModels)
    const all = Array.from(new Set(draft.manual.concat(draft.catalog || [])))
    const shown = query ? all.filter((id) => id.toLowerCase().includes(query)) : all
    const checked = shown.filter((id) => selected.has(id)).length
    const every = shown.length > 0 && checked === shown.length
    const header = ui.row({ key: "endpoint-counts", w: "full", h: 34, px: 12, gap: 8, align: "center" }, [
        ui.checkbox({
            key: "endpoint-all", text: title(query ? "allShown" : "all"), checked: every, indeterminate: checked > 0 && !every,
            surface: "layer-1", disabled: busy || !shown.length, onChange: () => select(shown, !every),
        }),
        ui.spacer(),
        ui.text(title("count", { count: String(selected.size), total: String(all.length) }), { size: 12, color: "text-muted", role: "status" }),
    ])
    const status = state.phase === "discovering" ? "fetching" : query ? "noMatch" : draft.catalog ? "empty" : "emptyHint"
    const list = shown.length ? ui.listbox({
        key: "endpoint-options", label: title("models"), focusGroup: true, w: "full", h: "full", shrink: true, minH: 0,
    }, [ui.virtualList({
        key: "endpoint-choices", w: "full", h: "full", shrink: true, minH: 0, pad: 4,
        count: shown.length, estimatedRowHeight: rowHeight, version,
        rowKey: (index) => "endpoint-model-" + shown[index],
        renderRow: (index) => {
            const id = shown[index]
            const active = selected.has(id)
            return ui.option({
                direction: "row", label: id, selected: active,
                h: rowHeight, w: "full", px: 8, gap: 9, radius: 6, align: "center", hover: "surface-hover",
                onPress: () => select([id], !active),
            }, [
                ui.checkbox({ text: "", key: "endpoint-box-" + index, checked: active, surface: "layer-1", presentation: true }),
                ui.text(id, { ...flexible, size: 13, lineHeight: 20, color: active ? "text-strong" : "text-base", truncate: true, dir: "ltr", help: id }),
                ui.checkbox({
                    key: "endpoint-image-" + index, text: title("image"), checked: active && images.has(id), surface: "layer-1",
                    disabled: busy || !active, onChange: (event) => image(id, event.checked === true),
                }),
            ])
        },
    })]) : ui.row({ key: "endpoint-empty", w: "full", grow: 1, px: 18, align: "center", justify: "center" }, [
        ui.text(title(status), { ...muted, shrink: true, minW: 0, role: "status" }),
    ])
    return ui.col({ key: "endpoint-list", w: "full", minH: 110, grow: 1, shrink: true, radius: 9, border: "border-weak", fill: "surface-1", clip: true }, [
        ...(all.length ? [header, ui.divider({ key: "endpoint-rule" })] : []), list,
    ])
}

function form(props) {
    const { title, I18n, state, editors, narrow, submit, cancel, retry, addManual, details } = props
    const draft = state.form
    const inset = narrow ? 14 : 16
    const header = ui.dialogHeader({
        title: title(draft?.compact || state.action === "models" ? "choose" : draft?.item || state.id ? "edit" : "add"),
        description: title("available"), hideClose: state.phase === "saving", closeLabel: I18n.T("action.close"),
    })
    if (!draft) return ui.col({ key: "endpoint-loading", w: "full", h: "full" }, [header,
        ui.col({ w: "full", px: inset, gap: 12, align: "center", justify: "center", grow: 1 }, [
            ui.text(state.error || title("loading"), muted),
            state.phase === "failed" ? ui.button({ key: "provider-retry", text: I18n.T("action.refresh"), onPress: retry }) : ui.loader({ size: 16 }),
        ]),
    ])
    const busy = state.phase !== "editing"
    const url = editors.url.Text().trim()
    const query = editors.query.Text().trim()
    const incomplete = !editors.name.Text().trim() || !url
    const invalid = incomplete || !draft.selected.length
    const hasModels = draft.manual.length > 0 || draft.catalog?.length > 0
    const summarize = !draft.compact && hasModels && !incomplete
    const showList = !narrow || (!summarize && hasModels)
    const models = ui.row({ key: "endpoint-actions", w: "full", gap: 8, align: "center" }, [
        ...(summarize ? [ui.button({
            key: "endpoint-select", text: title("selected", { count: String(draft.selected.length) }),
            icon: "checklist", variant: "neutral", disabled: busy, onPress: () => details(true),
        }), ui.spacer()] : [ui.text(title("models"), { ...label, ...flexible })]),
        ui.button({
            key: "endpoint-discover", text: title(state.phase === "discovering" ? "fetching" : "fetch"), icon: "refresh", variant: "neutral",
            loading: state.phase === "discovering", disabled: busy || !url, onPress: () => submit("discover"),
        }),
    ])
    const search = ui.row({ key: "endpoint-search", w: "full", align: "center", gap: 8 }, [
        ui.col({ ...flexible }, [field("models", editors.query, title(draft.compact || hasModels ? "modelHint" : "manualHint"), {
            icon: hasModels ? "magnifying-glass" : undefined, clearable: Boolean(query), disabled: busy, dir: "ltr",
        })]),
        ui.button({ key: "endpoint-manual", text: title("manual"), icon: "plus", variant: "neutral", disabled: busy || !query, onPress: addManual }),
    ])
    return ui.col({ key: "endpoint-dialog", w: "full", h: "full" }, [
        header,
        ui.col({ key: "endpoint-fields", w: "full", grow: 1, minH: 0, shrink: true, scrollY: true, px: inset, pb: 3, pt: 3, gap: narrow ? 8 : 12 }, [
            connection(props, busy),
            ui.col({ key: "endpoint-controls", w: "full", gap: 8 }, [models, ...(summarize && narrow ? [] : [search])]),
            ...(showList ? [modelList(props, busy)] : []),
            ...(!hasModels && narrow ? [ui.text(title(draft.catalog ? "empty" : "emptyHint"), { ...muted, key: "endpoint-hint", w: "full" })] : []),
        ]),
        ui.col({ w: "full", px: inset, pt: 10, pb: 16, gap: 12 }, [
            notice(draft.error || title("privacy"), Boolean(draft.error)),
            ui.row({ w: "full", gap: 10, align: "center" }, [
                ui.spacer(),
                ui.button({ key: "endpoint-cancel", text: I18n.T("action.cancel"), variant: "ghost", disabled: state.phase === "saving", onPress: cancel }),
                ui.button({ key: "endpoint-save", text: title("save"), variant: "contrast", icon: "check", disabled: busy || invalid, loading: state.phase === "saving", onPress: () => submit("save") }),
            ]),
        ]),
    ])
}

module.exports = { form }
