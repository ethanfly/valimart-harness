// Native Rune views for the Valimart Harness company workbench.

const ui = require("@opencode/ui")
const machine = require("./machine")

const view = {}

const TABS = Object.freeze([
    { id: "overview", icon: "workspace", label: "tab.overview" },
    { id: "models", icon: "models", label: "tab.models" },
    { id: "memory", icon: "brain", label: "tab.memory" },
    { id: "tasks", icon: "task", label: "tab.tasks" },
    { id: "notices", icon: "notifications", label: "tab.notices" },
    { id: "share", icon: "share", label: "tab.share" },
    { id: "usage", icon: "window-analytics", label: "tab.usage" },
])

const CARD = Object.freeze({
    w: "full",
    fill: "surface-1",
    border: "border-weak",
    borderWidth: 0.5,
    radius: 10,
    pad: 16,
    gap: 12,
})

const SUB_CARD = Object.freeze({
    w: "full",
    fill: "surface-2",
    border: "border-weak",
    borderWidth: 0.5,
    radius: 8,
    pad: 12,
    gap: 8,
})

const LABEL = Object.freeze({
    size: 12,
    weight: "medium",
    lineHeight: 16,
    color: "text-muted",
})

const BODY = Object.freeze({
    size: 13,
    weight: "regular",
    lineHeight: 20,
    color: "text-base",
    wrap: true,
    w: "full",
})

const MUTED = Object.freeze({
    size: 12,
    weight: "regular",
    lineHeight: 18,
    color: "text-muted",
    wrap: true,
    w: "full",
})

const MUTED_GROW = Object.freeze({
    size: 12,
    weight: "regular",
    lineHeight: 18,
    color: "text-muted",
    wrap: true,
    grow: 1,
})

const MUTED_INLINE = Object.freeze({
    size: 12,
    weight: "regular",
    lineHeight: 18,
    color: "text-muted",
    wrap: true,
})

const ALERT = Object.freeze({
    w: "full",
    fill: "status-danger-bg",
    border: "border-weak",
    borderWidth: 0.5,
    radius: 8,
    pad: 12,
    gap: 8,
})

function button(text, props) {
    return ui.button({
        variant: "neutral",
        size: "small",
        ...props,
        text,
    })
}

function pill(text, props) {
    return ui.pill({
        text,
        ...props,
    })
}

function heading(title, description) {
    const children = [
        ui.text(title, {
            size: 18,
            weight: "semibold",
            lineHeight: 24,
            tracking: -0.2,
            color: "text-strong",
        }),
    ]
    if (description) {
        children.push(
            ui.text(description, {
                size: 13,
                weight: "regular",
                lineHeight: 20,
                color: "text-muted",
                wrap: true,
                w: "full",
            }),
        )
    }
    return ui.col({ w: "full", gap: 4 }, children)
}

function section(title, description, children, key) {
    return ui.col(key ? { ...CARD, key } : CARD, [
        heading(title, description),
        ...children,
    ])
}

function calloutStyle(icon, title, description, family, actions, key) {
    const children = [
        ui.row({ w: "full", gap: 10, align: "start" }, [
            ui.icon(icon, { size: 18, color: family === "info" ? "status-info" : family === "warning" ? "status-warning" : "status-danger" }),
            ui.col({ grow: 1, gap: 4 }, [
                ui.text(title, { size: 13, weight: "semibold", lineHeight: 18, color: "text-strong" }),
                ui.text(description, { ...MUTED }),
            ]),
        ]),
    ]
    if (actions && actions.length) {
        children.push(ui.row({ w: "full", gap: 8, align: "center", wrap: true }, actions))
    }
    return ui.col(
        {
            ...(key ? { key } : {}),
            w: "full",
            fill: family === "info" ? "status-info-bg" : family === "warning" ? "status-warning-bg" : "status-danger-bg",
            border: "border-weak",
            borderWidth: 0.5,
            radius: 10,
            pad: 16,
            gap: 10,
        },
        children,
    )
}

function spinner(label) {
    return ui.row({ w: "full", minH: 140, gap: 10, align: "center", justify: "center" }, [
        ui.loader({ size: 18 }),
        ui.text(label, { size: 13, weight: "regular", lineHeight: 20, color: "text-weak" }),
    ])
}

function emptyState(icon, title, description, action) {
    return ui.col({ w: "full", minH: 150, pad: 24, gap: 8, align: "center", justify: "center" }, [
        ui.icon(icon, { size: 24, color: "icon-weak" }),
        ui.text(title, { size: 14, weight: "semibold", lineHeight: 20, color: "text-strong", textAlign: "center" }),
        ui.text(description, { ...MUTED, textAlign: "center", maxW: 420 }),
        ...(action ? [action] : []),
    ])
}

function errorBlock(message, onRetry, retryText) {
    return ui.col(ALERT, [
        ui.row({ w: "full", gap: 10, align: "start" }, [
            ui.icon("warning", { size: 18, color: "status-danger" }),
            ui.col({ grow: 1, gap: 4 }, [
                ui.text(message, { size: 13, weight: "medium", lineHeight: 20, color: "text-strong", wrap: true }),
            ]),
        ]),
        ...(onRetry
            ? [
                  ui.row({ w: "full", gap: 8 }, [
                      ui.spacer(),
                      button(retryText, { key: `${retryText}-retry`, variant: "neutral", onPress: onRetry }),
                  ]),
              ]
            : []),
    ])
}

function degradedBanner(remote, onRetry, retryText) {
    if (remote.status !== "error" || !machine.hasData(remote)) return null
    return ui.row(
        {
            w: "full",
            fill: "status-warning-bg",
            border: "border-weak",
            borderWidth: 0.5,
            radius: 8,
            px: 12,
            py: 8,
            gap: 8,
            align: "center",
        },
        [
            ui.icon("warning", { size: 14, color: "status-warning" }),
            ui.text(remote.error || "", {
                size: 12,
                weight: "regular",
                lineHeight: 18,
                color: "text-weak",
                grow: 1,
                wrap: true,
            }),
            button(retryText, { key: "degraded-retry", variant: "ghost", onPress: onRetry }),
        ],
    )
}

function metric(label, value, detail, icon) {
    // 有效期和长岗位名称按字段宽度换行，避免中文日期越过概览卡片的右边界。
    const compact = String(value).length > 10
    return ui.col(
        {
            key: `metric-${label}`,
            grow: 1,
            minW: 160,
            fill: "surface-1",
            border: "border-weak",
            borderWidth: 0.5,
            radius: 10,
            pad: 14,
            gap: 6,
        },
        [
            ui.row({ w: "full", gap: 8, align: "center" }, [
                ui.icon(icon, { size: 15, color: "icon-weak" }),
                ui.text(label, LABEL),
            ]),
            ui.text(value, {
                w: "full",
                wrap: true,
                size: compact ? 15 : 22,
                weight: "semibold",
                lineHeight: compact ? 22 : 28,
                color: "text-strong",
                tabular: true,
            }),
            ...(detail
                ? [ui.text(detail, { size: 12, weight: "regular", lineHeight: 18, color: "text-muted", wrap: true })]
                : []),
        ],
    )
}

function valueRow(label, value, mono) {
    return ui.row({ w: "full", gap: 12, align: "start" }, [
        ui.text(label, { ...LABEL, w: 112, shrink: false }),
        ui.text(value === undefined || value === null || value === "" ? "—" : String(value), {
            size: 13,
            weight: "regular",
            lineHeight: 20,
            color: "text-base",
            wrap: true,
            grow: 1,
            mono: mono === true,
            selectable: true,
        }),
    ])
}

function phaseLabel(I18n, phase) {
    return I18n.T(`phase.${phase}`)
}

function phaseTone(phase) {
    if (phase === "ready") return "success"
    if (phase === "degraded" || phase === "needs-origin" || phase === "unavailable") return "warning"
    return undefined
}

function healthLabel(I18n, health) {
    return I18n.T(`health.${health || "unknown"}`)
}

function renderHeader(env, compact) {
    const { I18n, state, actions } = env
    const status = state.status
    const phase = state.statusRequest === "unavailable" ? "unavailable" : machine.statusPhase(status)
    const employee = status && status.employee
    const badges = []
    const phaseProps = { key: "valimart-phase", text: phaseLabel(I18n, phase), icon: phase === "ready" ? "circle-check" : "globe" }
    const tone = phaseTone(phase)
    if (tone !== undefined) phaseProps.tone = tone
    badges.push(pill(phaseProps.text, phaseProps))
    if (phase !== "unavailable" && status?.gatewayHealth && status.gatewayHealth !== "unknown") {
        const healthProps = {
            key: "valimart-health",
            icon: status.gatewayHealth === "ready" ? "circle-check" : "warning",
        }
        if (status.gatewayHealth === "ready") healthProps.tone = "success"
        else if (status.gatewayHealth === "degraded") healthProps.tone = "warning"
        badges.push(pill(healthLabel(I18n, status.gatewayHealth), healthProps))
    }
    const titleColumn = [
        ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
            ui.text("Valimart Harness", {
                size: compact ? 16 : 20,
                weight: "semibold",
                lineHeight: compact ? 22 : 28,
                tracking: -0.4,
                color: "text-strong",
            }),
            ...badges,
        ]),
    ]
    // 完整设置页已含简介和内边距，只有独立侧栏需要补充说明。
    if (compact && !employee) titleColumn.push(ui.text(I18n.T("header.compactSubtitle"), MUTED))
    if (employee) {
        titleColumn.push(
            ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
                ui.icon("workspace", { size: 13, color: "icon-weak" }),
                ui.text(`${employee.displayName} · ${employee.employeeId}`, {
                    size: 12,
                    weight: "medium",
                    lineHeight: 18,
                    color: "text-muted",
                    wrap: true,
                    grow: 1,
                }),
            ]),
        )
    }
    const actionChildren = [
        button(I18n.T("action.refresh"), {
            key: "valimart-refresh",
            icon: "refresh",
            variant: "ghost",
            loading: state.statusRequest === "loading",
            disabled: !!state.pending,
            onPress: () => actions.refreshStatus(true),
        }),
    ]
    if (!compact && status?.gatewayOrigin && phase !== "unavailable" && phase !== "discovering") {
        if (machine.signedIn(status)) {
            actionChildren.push(
                button(I18n.T("action.logout"), {
                    key: "valimart-logout",
                    icon: "arrow-up-right",
                    variant: "ghost",
                    disabled: state.pending === "logout",
                    loading: state.pending === "logout",
                    onPress: () => actions.logout(),
                }),
            )
        } else if (!machine.gatewayFailed(status) && state.tab !== "overview") {
            actionChildren.push(
                button(I18n.T("action.login"), {
                    key: "valimart-login",
                    icon: "lock",
                    variant: "primary",
                    onPress: () => actions.openLogin(),
                }),
            )
        }
    }
    return ui.row({ key: "valimart-heading", w: "full", gap: compact ? 10 : 14, align: "center", wrap: true }, [
        ui.icon("valimart", { key: "valimart-logo", size: compact ? 32 : 36, shrink: false }),
        ui.col({ grow: 1, minW: 140, gap: 2 }, titleColumn),
        ui.row({ gap: 6, align: "center", wrap: true, shrink: true }, actionChildren),
    ])
}

function renderTabs(env) {
    const { I18n, state, actions } = env
    // 登录后插入导航行，保留原网关表单的控件身份和焦点。
    return ui.row({ key: "valimart-tabs", w: "full", gap: 6, wrap: true }, [
        ...TABS.map((tab) =>
            button(I18n.T(tab.label), {
                key: `valimart-tab-${tab.id}`,
                icon: tab.icon,
                variant: state.tab === tab.id ? "neutral" : "ghost",
                pressed: state.tab === tab.id,
                onPress: () => actions.setTab(tab.id),
            }),
        ),
    ])
}

function legacySection({ I18n, state, actions }) {
    const { phase, source, result } = state.legacy
    const busy = ["choosing", "scanning", "importing"].includes(phase)
    const t = (key, args) => I18n.T("legacy." + key, args || {})
    const control = (key, action, props, field) => button(t(key, { count: result?.pending || 0 }), {
        key: "legacy-" + key, disabled: busy, onPress: () => actions.legacy(action, field), ...props,
    })
    const row = (key, nodes) => ui.row({ key, w: "full", wrap: true, align: "center", gap: 8 }, nodes)
    const children = [row("legacy-heading", [
        ui.icon("archive", { size: 18, color: "icon-weak", shrink: false }),
        ui.col({ grow: 1, minW: 144, gap: 3 }, [
            ui.text(t("title"), { ...BODY, weight: "semibold", color: "text-strong" }),
            ui.text(t("description"), MUTED),
        ]),
        phase === "closed" ? control("open", "open", {}) : button(I18n.T("action.close"), {
            key: "legacy-close", variant: "ghost", disabled: busy, onPress: () => actions.legacy("close"),
        }),
    ])]
    if (phase !== "closed") {
        const fields = [ui.text(t("source"), MUTED)]
        for (const key of ["directory", "history"]) {
            fields.push(row("legacy-" + key + "-row", [
                control(key, "choose", { icon: "folder" }, key),
                ...(source[key] ? [ui.text(source[key], { ...MUTED_GROW, minW: 120, selectable: true })] : []),
            ]))
        }
        children.push(ui.col({ ...SUB_CARD, key: "legacy-source" }, fields))
        if (phase === "error") children.push(errorBlock(t(result.issue)))
        if (phase === "preview" || phase === "done") {
            const details = [ui.text(t(phase === "done" ? "done" : "counts", result), { ...BODY, weight: "medium" })]
            if (result.roots) details.push(ui.text(t("summary", result), MUTED))
            if (!result.roots) details.push(ui.text(t("empty"), MUTED))
            else if (phase === "done" || !result.pending) details.push(ui.text(t("where"), MUTED))
            if (result.failed || result.skipped) details.push(ui.text(t("partial"), MUTED))
            children.push(ui.col({ key: "legacy-counts", w: "full", gap: 4 }, details))
        }
        const buttons = []
        if (source.directory || source.history) buttons.push(control("auto", "open", { variant: "ghost" }))
        if (phase === "importing" || phase === "scanning") buttons.push(control(phase, "preview", { loading: true }))
        else {
            const confirm = phase === "preview" && result.pending > 0
            buttons.push(control(result ? "again" : "preview", "preview", { variant: confirm ? "neutral" : "primary" }))
            if (confirm) buttons.push(control("confirm", "confirm", { variant: "primary" }))
        }
        children.push(row("legacy-actions", buttons))
    }
    return ui.col({ ...CARD, key: "valimart-legacy" }, children)
}

function overviewView(env, compact) {
    const { I18n, state, actions } = env
    const status = state.status
    const children = [gatewaySection(env), legacySection(env)]
    if (!status?.gatewayOrigin || state.statusRequest === "unavailable" || status.phase === "discovering") {
        return ui.col({ key: "valimart-overview", w: "full", gap: 14 }, children)
    }

    const employee = status.employee

    if (employee) {
        const scopes = machine.asArray(employee.writableScopes)
        children.push(
            section(I18n.T("overview.employeeTitle"), I18n.T("overview.employeeDescription"), [
                ui.row({ w: "full", gap: 12, wrap: true }, [
                    metric(I18n.T("overview.role"), employee.roleId || "—", I18n.T("overview.roleHint"), "shield"),
                    metric(I18n.T("overview.scopes"), scopes.length ? String(scopes.length) : "0", scopes.length ? scopes.map((scope) => ["personal", "role", "company"].includes(scope) ? I18n.T("memory." + scope) : scope).join(" · ") : I18n.T("overview.noWriteScope"), "lock"),
                    metric(I18n.T("overview.expires"), machine.formatTime(I18n, status.expiresAt), I18n.T("overview.expiresHint"), "clock"),
                ]),
            ], "valimart-employee"),
        )
    } else if (!machine.gatewayFailed(status)) {
        children.push(
            calloutStyle("lock", I18n.T("overview.signedOutTitle"), I18n.T("overview.signedOutBody"), "info", [
                button(I18n.T("action.login"), { key: "overview-login", icon: "lock", variant: "primary", disabled: !!state.pending, onPress: () => actions.openLogin() }),
            ], "valimart-sign-in"),
        )
    }

    if (!machine.signedIn(status)) return ui.col({ key: "valimart-overview", w: "full", gap: 14 }, children)
    children.push(
        ui.row({ key: "valimart-metrics", w: "full", gap: 12, wrap: true }, [
            metric(I18n.T("overview.models"), machine.formatNumber(status.modelCount || 0), status.defaultModel ? I18n.T("overview.defaultModel", { model: status.defaultModel }) : I18n.T("overview.noDefaultModel"), "models"),
            metric(I18n.T("overview.notices"), machine.formatNumber(status.noticeCount || 0), I18n.T("overview.noticesHint"), "notifications"),
            metric(I18n.T("overview.gateway"), healthLabel(I18n, status.gatewayHealth || "unknown"), status.gatewayOrigin || I18n.T("overview.originMissing"), "server"),
        ]),
    )

    if (state.error && state.error !== status.lastError) children.push(errorBlock(state.error))
    if (compact) {
        children.push(
            ui.row({ key: "valimart-account-actions", w: "full", gap: 8, justify: "end", align: "center" }, [
                button(I18n.T("action.logout"), {
                    key: "overview-logout",
                    icon: "arrow-up-right",
                    variant: "danger",
                    disabled: state.pending === "logout",
                    loading: state.pending === "logout",
                    onPress: () => actions.logout(),
                }),
            ]),
        )
    }
    return ui.col({ key: "valimart-overview", w: "full", gap: 14 }, children)
}

function gatewaySection(env) {
    const { I18n, state, actions, editors } = env
    const status = state.status
    const fixed = status?.originSource === "environment"
    const offline = state.statusRequest === "unavailable"
    const editable = !fixed && !offline && machine.gatewayFailed(status)
    const editor = editors.origin
    const empty = editor.Text().trim() === ""
    const buttons = []
    const fields = []
    if (editable) {
        // 校验提示会在输入框与按钮之间插入，固定各行标识以免 Rune 复用错误的控件。
        fields.push(ui.col({ key: "valimart-address", w: "full", gap: 6 }, [
            ui.text(I18n.T("field.gatewayOrigin"), LABEL),
            ui.field({
                key: "valimart-origin",
                editor,
                label: I18n.T("field.gatewayOrigin"),
                invalid: !!state.originError,
                w: "full",
                size: "large",
                dir: "ltr",
                placeholder: I18n.T("placeholder.gatewayOrigin"),
            }),
        ]))
        buttons.push(button(I18n.T("action.saveGateway"), {
            key: "valimart-save-origin",
            variant: "primary",
            disabled: !!state.pending || empty,
            loading: state.pending === "configure",
            onPress: () => actions.configure(),
        }))
    }
    buttons.push(button(I18n.T(offline || status?.gatewayOrigin ? "action.retry" : "action.discover"), {
        key: "valimart-discover",
        icon: offline || status?.gatewayOrigin ? "refresh" : "globe",
        disabled: !!state.pending || state.statusRequest === "loading",
        loading: state.pending === "discover",
        onPress: () => offline ? actions.refreshStatus(true) : actions.discover(),
    }))
    if (editable) {
        buttons.push(button(I18n.T("action.clearOrigin"), {
            key: "valimart-clear-origin",
            variant: "ghost",
            disabled: !!state.pending || empty,
            onPress: () => {
                editor.SetText("")
                editor.Focus()
            },
        }))
    }
    const error = offline ? I18n.T("status.unavailableBody") : state.originError || status?.lastError
    if (error) {
        fields.push(ui.row({ key: "valimart-origin-error", w: "full", gap: 8, align: "start" }, [
            ui.icon("warning", { size: 16, color: "status-warning" }),
            ui.text(error, MUTED_GROW),
        ]))
    }
    fields.push(ui.row({ key: "valimart-origin-actions", w: "full", gap: 8, align: "center", wrap: true }, buttons))
    if (status?.gatewayOrigin) {
        fields.push(ui.col({ key: "valimart-current-origin", w: "full", gap: 8 }, [
            valueRow(I18n.T("overview.origin"), status.gatewayOrigin, true),
            valueRow(I18n.T("overview.originSource"), I18n.T(`origin.${status.originSource || "unknown"}`)),
        ]))
    }
    return section(I18n.T("overview.connectionTitle"), fixed ? I18n.T("overview.managed") : editable ? I18n.T("overview.connectionDescription") : null, fields, "valimart-gateway")
}

function modelsView(env) {
    const { I18n, state, actions, remotes } = env
    const remote = remotes.models
    if (remote.status === "idle" || (remote.status === "loading" && !machine.hasData(remote))) return spinner(I18n.T("loading.models"))
    if (remote.status === "error" && !machine.hasData(remote)) {
        return errorBlock(remote.error || I18n.T("error.models"), () => actions.loadModels(), I18n.T("action.retry"))
    }
    const data = machine.asObject(remote.data)
    const models = machine.asArray(data.models)
    if (models.length === 0) {
        return ui.col({ w: "full", gap: 12 }, [
            degradedBanner(remote, () => actions.loadModels(), I18n.T("action.retry")),
            expireEmpty(
                I18n,
                "models.noneTitle",
                "models.noneBody",
                button(I18n.T("action.refresh"), { key: "models-refresh", icon: "refresh", onPress: () => actions.loadModels() }),
            ),
        ])
    }
    const cards = []
    for (const model of models) {
        if (!model || typeof model !== "object") continue
        const id = machine.text(model.id)
        const name = machine.text(model.name, id)
        const protocols = machine.asArray(model.protocols).filter((value) => typeof value === "string" && value)
        const protocol = machine.text(model.protocol) || protocols[0] || "chat-completions"
        const names = [...new Set([protocol, ...protocols])]
            .filter((value) => value !== "images")
            .map((value) => knownLabel(I18n, "models.protocol", value))
        const levels = machine.asArray(model.reasoningLevels)
            .filter((level) => typeof level === "string" && level)
            .map((level) => knownLabel(I18n, "models.effort", level))
        const isDefault = data.default === id
        const isImageGeneration = protocol === "images" || protocols.includes("images")
        const badges = [
            ...(names.length ? [pill(names.join(" / "), { key: `model-protocol-${id}`, icon: "code" })] : []),
            ...(isImageGeneration
                ? [pill(I18n.T("models.imageGeneration"), { key: `model-imagegen-${id}`, icon: "photo", tone: "success" })]
                : []),
            ...(model.supportsImage
                ? [pill(I18n.T("models.image"), { key: `model-image-${id}`, icon: "photo", tone: "accent" })]
                : []),
            ...(isDefault
                ? [pill(I18n.T("models.default"), { key: `model-default-${id}`, icon: "circle-check", tone: "success" })]
                : []),
        ]
        cards.push(
            ui.col(SUB_CARD, [
                ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
                    ui.text(name, { size: 14, weight: "semibold", lineHeight: 20, color: "text-strong", grow: 1 }),
                    ...badges,
                ]),
                ...(name !== id
                    ? [
                          ui.text(id, {
                              size: 11,
                              weight: "regular",
                              lineHeight: 16,
                              color: "text-weaker",
                              mono: true,
                              selectable: true,
                          }),
                      ]
                    : []),
                ui.row({ w: "full", gap: 12, wrap: true }, [
                    ui.text(
                        I18n.T("models.context", {
                            value: model.contextWindow
                                ? machine.formatNumber(model.contextWindow)
                                : I18n.T("models.notApplicable"),
                        }),
                        MUTED_INLINE,
                    ),
                    ui.text(
                        I18n.T("models.output", {
                            value: model.maxOutputTokens
                                ? machine.formatNumber(model.maxOutputTokens)
                                : I18n.T("models.notApplicable"),
                        }),
                        MUTED_INLINE,
                    ),
                ]),
                ...(levels.length
                    ? [ui.text(I18n.T("models.reasoning", { levels: levels.join(" · ") }), { ...MUTED, color: "text-weak" })]
                    : []),
            ]),
        )
    }
    return ui.col({ w: "full", gap: 12 }, [
        degradedBanner(remote, () => actions.loadModels(), I18n.T("action.retry")),
        ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
            ui.text(I18n.T("models.count", { count: models.length }), { ...MUTED, grow: 1 }),
            button(I18n.T("action.refresh"), { key: "models-refresh", icon: "refresh", onPress: () => actions.loadModels() }),
        ]),
        ...cards,
    ])
}

function expireEmpty(I18n, titleKey, bodyKey, action) {
    return emptyState("dot-grid", I18n.T(titleKey), I18n.T(bodyKey), action)
}

// 网关返回的是字段名和状态码。只对约定的字段做展示转换，保留未识别的网关提示。
function knownLabel(I18n, group, raw) {
    const key = group + "." + raw
    return I18n.Has(key) ? I18n.T(key) : raw
}

function memoryValue(I18n, field, value) {
    if (typeof value === "boolean") return I18n.T(value ? "memory.state.on" : "memory.state.off")
    if (typeof value === "number") {
        if (["lastRecord", "lastDistill", "lastMaintenance"].includes(field)) return machine.formatTime(I18n, value)
        if (field === "intervalHours") return I18n.T("memory.state.hours", { count: String(value) })
        return machine.text(value)
    }
    if (typeof value !== "string") return ""
    if (field === "running") return knownLabel(I18n, "memory.operation", value)
    if (field === "error") return knownLabel(I18n, "memory.error", value)
    return value
}

function flattenStatus(I18n, data) {
    const rows = []
    for (const field of Object.keys(machine.asObject(data))) {
        const entry = data[field]
        const key = knownLabel(I18n, "memory.field", field)
        if (field === "settings" || field === "capabilities") {
            const items = []
            for (const name of Object.keys(machine.asObject(entry))) {
                const label = knownLabel(I18n, "memory.field", name)
                const item = entry[name]
                if (typeof item === "boolean") {
                    const setting = item ? "memory.state.settingOn" : "memory.state.settingOff"
                    const capability = item ? "memory.state.available" : "memory.state.unavailable"
                    items.push(I18n.T(field === "settings" ? setting : capability, { label }))
                } else {
                    const value = memoryValue(I18n, name, item)
                    if (value) items.push(label + " " + value)
                }
            }
            if (items.length) rows.push({ key, value: items.join(" · ") })
            continue
        }
        const value = memoryValue(I18n, field, entry)
        if (value) rows.push({ key, value })
    }
    return rows
}

function memoryView(env) {
    const { I18n, state, actions, remotes, editors } = env
    const remote = remotes.memory
    const autoRemote = remotes.memoryStatus
    const employee = state.status && state.status.employee
    const scopes = machine.asArray(employee && employee.writableScopes)
    const canWrite = scopes.includes(state.memoryScope)
    const scopeItems = [
        { id: "personal", label: I18n.T("memory.personal"), key: "memory-scope-personal" },
        { id: "role", label: I18n.T("memory.role"), key: "memory-scope-role" },
        { id: "company", label: I18n.T("memory.company"), key: "memory-scope-company" },
    ]
    const controls = ui.col({ w: "full", gap: 10 }, [
        ui.segmented({
            key: "valimart-memory-scope",
            items: scopeItems,
            value: state.memoryScope,
            onChange: (event) => actions.setMemoryScope(event.value || "personal"),
        }),
        ui.row({ w: "full", gap: 8, align: "end", wrap: true }, [
            ui.col({ grow: 1, minW: 180, gap: 6 }, [
                ui.text(I18n.T("memory.searchLabel"), LABEL),
                ui.field({
                    key: "valimart-memory-query",
                    editor: editors.memoryQuery,
                    w: "full",
                    placeholder: I18n.T("placeholder.memoryQuery"),
                    icon: "magnifying-glass",
                    clearable: editors.memoryQuery.Text().length > 0,
                }),
            ]),
            button(I18n.T("action.search"), {
                key: "valimart-memory-search",
                icon: "magnifying-glass",
                variant: "primary",
                disabled: remote.status === "loading" || editors.memoryQuery.Text().trim() === "",
                onPress: () => actions.loadMemory(editors.memoryQuery.Text()),
            }),
            button(I18n.T("action.clearSearch"), {
                key: "valimart-memory-clear",
                variant: "ghost",
                onPress: () => actions.clearMemorySearch(),
            }),
        ]),
    ])
    const children = [controls]

    // 查询或范围变化后，旧数据不再代表当前检索。等待和失败时分别展示进度和重试入口。
    if (remote.status === "idle" || remote.status === "loading") {
        children.push(spinner(I18n.T(state.memoryQuery ? "loading.memorySearch" : "loading.memory")))
    } else if (remote.status === "error") {
        children.push(errorBlock(remote.error || I18n.T("error.memory"), () => actions.loadMemory(), I18n.T("action.retry")))
    } else {
        const parsed = machine.memoryView(remote.data)
        if (parsed.empty) {
            children.push(
                emptyState("brain", I18n.T("memory.noHitTitle"), I18n.T("memory.noHitBody"), null),
            )
        } else if (parsed.lines.length === 0) {
            children.push(
                emptyState("brain", I18n.T("memory.emptyTitle"), I18n.T("memory.emptyBody"), null),
            )
        } else {
            children.push(
                ui.col(CARD, [
                    ui.row({ w: "full", gap: 8, align: "center" }, [
                        ui.icon("brain", { size: 16, color: "icon-weak" }),
                        ui.text(I18n.T(parsed.title), { size: 14, weight: "semibold", lineHeight: 20, color: "text-strong", grow: 1 }),
                    ]),
                    ...parsed.lines.map((line, index) =>
                        ui.text(line || " ", {
                            key: `memory-line-${index}`,
                            size: 13,
                            weight: "regular",
                            lineHeight: 21,
                            color: "text-base",
                            wrap: true,
                            selectable: true,
                            w: "full",
                        }),
                    ),
                ]),
            )
        }
    }

    const statusRows = flattenStatus(I18n, autoRemote.data)
    if (autoRemote.status === "error" && !machine.hasData(autoRemote)) {
        children.push(
            calloutStyle("warning", I18n.T("memory.autoStatusTitle"), I18n.T("memory.autoStatusError"), "warning", []),
        )
    } else if (statusRows.length > 0) {
        children.push(
            section(I18n.T("memory.autoStatusTitle"), I18n.T("memory.autoStatusDescription"), [
                ui.col({ w: "full", gap: 8 }, statusRows.map((row) => valueRow(row.key, row.value))),
            ]),
        )
    }

    if (canWrite) {
        const noteText = editors.memoryNote.Text()
        const count = [...noteText.trim()].length
        children.push(
            section(I18n.T("memory.noteTitle"), I18n.T("memory.noteDescription", { scope: I18n.T(`memory.${state.memoryScope}`) }), [
                ui.field({
                    key: "valimart-memory-note",
                    editor: editors.memoryNote,
                    w: "full",
                    // 多行编辑器不接受单行控件的字符串尺寸，使用默认字号，避免整页停止绘制。
                    label: I18n.T("memory.noteTitle"),
                    multiline: true,
                    placeholder: I18n.T("placeholder.memoryNote"),
                    invalid: count > 500,
                }),
                ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
                    ui.text(I18n.T("memory.noteCount", { count, max: 500 }), {
                        size: 11,
                        weight: "regular",
                        lineHeight: 16,
                        color: count > 500 ? "status-danger" : "text-weak",
                        grow: 1,
                        tabular: true,
                    }),
                    button(I18n.T("action.saveNote"), {
                        key: "valimart-memory-note-save",
                        variant: "primary",
                        disabled: count === 0 || count > 500 || state.pending === "memoryNote",
                        loading: state.pending === "memoryNote",
                        onPress: () => actions.saveMemoryNote(),
                    }),
                ]),
            ]),
        )
    } else if (employee) {
        children.push(
            calloutStyle("lock", I18n.T("memory.readOnlyTitle"), I18n.T("memory.readOnlyBody", { scope: I18n.T(`memory.${state.memoryScope}`) }), "info", []),
        )
    }
    return ui.col({ w: "full", gap: 14 }, children)
}

function taskValueRows(I18n, task) {
    return machine.asArray(task.facts).map((fact, index) => {
        if (!fact || typeof fact !== "object") return null
        return valueRow(machine.text(fact.label, I18n.T("tasks.factFallback")), machine.text(fact.value, "—"))
    }).filter(Boolean)
}

function tasksView(env) {
    const { I18n, state, actions, remotes } = env
    const remote = remotes.tasks
    const detail = remotes.taskDetail
    const selected = state.selectedTaskId

    if (selected !== null && selected !== undefined) {
        if (detail.status === "idle" || (detail.status === "loading" && !machine.hasData(detail))) {
            return ui.col({ w: "full", gap: 12 }, [
                ui.row({ w: "full", gap: 8, align: "center" }, [
                    button(I18n.T("action.back"), { key: "task-back", icon: "arrow-left", variant: "ghost", onPress: () => actions.closeTask() }),
                    ui.text(I18n.T("tasks.detailTitle", { id: String(selected) }), { size: 15, weight: "semibold", lineHeight: 20, color: "text-strong", grow: 1 }),
                    button(I18n.T("action.refresh"), { key: "task-detail-refresh", icon: "refresh", variant: "ghost", onPress: () => actions.loadTask(selected) }),
                ]),
                spinner(I18n.T("loading.task")),
            ])
        }
        if (detail.status === "error" && !machine.hasData(detail)) {
            return ui.col({ w: "full", gap: 12 }, [
                button(I18n.T("action.back"), { key: "task-back", icon: "arrow-left", variant: "ghost", onPress: () => actions.closeTask() }),
                errorBlock(detail.error || I18n.T("error.task"), () => actions.loadTask(selected), I18n.T("action.retry")),
            ])
        }
        const data = machine.asObject(detail.data)
        if (data.kind === "binding") {
            return ui.col({ w: "full", gap: 12 }, [
                button(I18n.T("action.back"), { key: "task-back", icon: "arrow-left", variant: "ghost", onPress: () => actions.closeTask() }),
                calloutStyle("lock", I18n.T("tasks.bindingTitle"), machine.text(data.message, I18n.T("tasks.bindingBody")), "warning", [
                    ...(data.canBind ? [button(I18n.T("action.bind"), { key: "task-detail-bind", variant: "primary", onPress: () => actions.openBinding() })] : []),
                    button(I18n.T("action.refresh"), { key: "task-detail-retry", icon: "refresh", onPress: () => actions.loadTask(selected) }),
                ]),
            ])
        }
        const forms = machine.asArray(data.forms)
        const team = machine.asArray(data.team)
        const activity = machine.asArray(data.activity)
        const facts = taskValueRows(I18n, data)
        const description = machine.taskDescription(data)
        const actionRows = [
            ...(data.hasNative
                ? [button(I18n.T("tasks.openNative"), { key: "task-native", icon: "arrow-up-right", onPress: () => actions.openTaskNative(selected) })]
                : []),
            button(I18n.T("tasks.start"), {
                key: "task-start",
                icon: "arrow-right",
                variant: "primary",
                disabled: detail.status !== "ready" || machine.integer(data.id) !== selected,
                onPress: () => actions.startTask(selected),
            }),
        ]
        return ui.col({ w: "full", gap: 14 }, [
            degradedBanner(detail, () => actions.loadTask(selected), I18n.T("action.retry")),
            ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
                button(I18n.T("action.back"), { key: "task-back", icon: "arrow-left", variant: "ghost", onPress: () => actions.closeTask() }),
                // 编号不是数量，传数字会被本地化组件插入千位分隔符。
                ui.text(I18n.T("tasks.taskId", { id: String(selected) }), MUTED_GROW),
                button(I18n.T("action.refresh"), { key: "task-detail-refresh", icon: "refresh", variant: "ghost", onPress: () => actions.loadTask(selected) }),
                ...actionRows,
            ]),
            ui.text(machine.text(data.title, I18n.T("tasks.untitled")), {
                size: 18,
                weight: "semibold",
                lineHeight: 24,
                color: "text-strong",
                wrap: true,
                w: "full",
            }),
            ...(description
                ? [
                      section(I18n.T("tasks.summary"), null, [
                          ui.text(description, {
                              ...BODY,
                              selectable: true,
                          }),
                      ]),
                  ]
                : []),
            section(I18n.T("tasks.facts"), null, [
                ...facts,
                ...(facts.length === 0 ? [ui.text(I18n.T("tasks.noFacts"), MUTED)] : []),
            ]),
            ...(team.length
                ? [
                      section(I18n.T("tasks.team"), null, [
                          ...team.map((member, index) =>
                              ui.col(
                                  {
                                      key: `team-${index}`,
                                      w: "full",
                                      fill: "surface-2",
                                      border: "border-weak",
                                      borderWidth: 0.5,
                                      radius: 8,
                                      pad: 10,
                                      gap: 4,
                                  },
                                  [
                                      ui.text(machine.text(member && member.name, I18n.T("tasks.unknownMember")), {
                                          size: 13,
                                          weight: "medium",
                                          lineHeight: 18,
                                          color: "text-base",
                                      }),
                                      ui.text(I18n.T("tasks.effort", { consumed: machine.text(member && member.consumed, "0"), left: machine.text(member && member.left, "0") }), { ...MUTED }),
                                  ],
                              ),
                          ),
                      ]),
                  ]
                : []),
            ...(activity.length
                ? [
                      section(I18n.T("tasks.activity"), null, [
                          ...activity.map((entry, index) =>
                              ui.col(
                                  {
                                      key: `activity-${index}`,
                                      w: "full",
                                      fill: "surface-2",
                                      border: "border-weak",
                                      borderWidth: 0.5,
                                      radius: 8,
                                      pad: 10,
                                      gap: 4,
                                  },
                                  [
                                      ui.text(machine.text(entry && entry.action, I18n.T("tasks.activityAction")), {
                                          size: 12,
                                          weight: "medium",
                                          lineHeight: 18,
                                          color: "text-weak",
                                      }),
                                      ...(entry && entry.comment
                                          ? [ui.text(machine.text(entry.comment), { ...BODY })]
                                          : []),
                                  ],
                              ),
                          ),
                      ]),
                  ]
                : []),
            ...(forms.length
                ? [
                      section(I18n.T("tasks.actionsTitle"), I18n.T("tasks.actionsDescription"), [
                          ui.row({ w: "full", gap: 8, wrap: true }, forms.map((form, index) =>
                              button(machine.text(form && form.label, I18n.T("tasks.actionFallback")), {
                                  key: `task-form-${index}`,
                                  variant: index === 0 ? "primary" : "neutral",
                                  icon: index === 0 ? "check" : "edit",
                                  onPress: () => actions.openTaskForm(selected, form),
                              }),
                          )),
                      ]),
                  ]
                : []),
        ])
    }

    if (remote.status === "idle" || (remote.status === "loading" && !machine.hasData(remote))) {
        return spinner(I18n.T("loading.tasks"))
    }
    if (remote.status === "error" && !machine.hasData(remote)) {
        return errorBlock(remote.error || I18n.T("error.tasks"), () => actions.loadTasks(), I18n.T("action.retry"))
    }
    const data = machine.asObject(remote.data)
    if (data.kind === "disabled") {
        return ui.col({ w: "full", gap: 12 }, [
            degradedBanner(remote, () => actions.loadTasks(), I18n.T("action.retry")),
            calloutStyle("task", I18n.T("tasks.disabledTitle"), I18n.T("tasks.disabledBody"), "info", [
                button(I18n.T("action.retry"), { key: "tasks-disabled-retry", icon: "refresh", onPress: () => actions.loadTasks() }),
            ]),
        ])
    }
    if (data.kind === "binding") {
        return ui.col({ w: "full", gap: 12 }, [
            degradedBanner(remote, () => actions.loadTasks(), I18n.T("action.retry")),
            calloutStyle("lock", I18n.T("tasks.bindingTitle"), machine.text(data.message, I18n.T("tasks.bindingBody")), "warning", [
                ...(data.canBind
                    ? [button(I18n.T("action.bind"), { key: "tasks-bind", variant: "primary", icon: "lock", onPress: () => actions.openBinding() })]
                    : []),
                button(I18n.T("action.retry"), { key: "tasks-binding-retry", icon: "refresh", onPress: () => actions.loadTasks() }),
            ]),
        ])
    }
    const tasks = machine.asArray(data.tasks)
    const page = machine.integer(data.page, state.taskPage)
    const total = machine.integer(data.total, 0)
    const limit = Math.max(1, machine.integer(data.limit, tasks.length || 20))
    const pages = Math.max(1, Math.ceil(total / limit))
    const children = [
        degradedBanner(remote, () => actions.loadTasks(), I18n.T("action.retry")),
        ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
            ui.text(I18n.T("tasks.total", { count: total }), MUTED_GROW),
            button(I18n.T("action.refresh"), { key: "tasks-refresh", icon: "refresh", onPress: () => actions.loadTasks() }),
        ]),
    ]
    if (tasks.length === 0) {
        children.push(emptyState("task", I18n.T("tasks.emptyTitle"), I18n.T("tasks.emptyBody"), null))
    } else {
        for (const task of tasks) {
            if (!task || typeof task !== "object") continue
            const id = machine.integer(task.id, 0)
            children.push(
                ui.row(
                    {
                        key: `task-row-${id}`,
                        w: "full",
                        fill: "surface-1",
                        border: "border-weak",
                        borderWidth: 0.5,
                        radius: 10,
                        pad: 14,
                        gap: 10,
                        align: "start",
                        hover: "surface-hover",
                        onPress: () => actions.openTask(id),
                    },
                    [
                        ui.col({ grow: 1, gap: 4 }, [
                            ui.text(machine.text(task.title, I18n.T("tasks.untitled")), {
                                size: 13,
                                weight: "semibold",
                                lineHeight: 19,
                                color: "text-strong",
                                wrap: true,
                                w: "full",
                            }),
                            ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
                                ui.text(`#${id}`, { size: 11, weight: "regular", lineHeight: 16, color: "text-weaker", mono: true }),
                                ...(task.status ? [pill(knownLabel(I18n, "tasks.status", machine.text(task.status)), { key: `task-status-${id}` })] : []),
                                ...(task.deadline ? [ui.text(machine.text(task.deadline), MUTED_INLINE)] : []),
                            ]),
                        ]),
                        ui.icon("chevron-right", { size: 16, color: "icon-weak" }),
                    ],
                ),
            )
        }
    }
    if (pages > 1) {
        children.push(
            ui.row({ w: "full", gap: 8, align: "center", justify: "center" }, [
                button(I18n.T("action.previous"), {
                    key: "tasks-prev",
                    icon: "chevron-left",
                    disabled: page <= 1 || remote.status === "loading",
                    onPress: () => actions.loadTasks(page - 1),
                }),
                ui.text(I18n.T("tasks.page", { page, pages }), { size: 12, lineHeight: 18, color: "text-weak", tabular: true }),
                button(I18n.T("action.next"), {
                    key: "tasks-next",
                    icon: "chevron-right",
                    disabled: page >= pages || remote.status === "loading",
                    onPress: () => actions.loadTasks(page + 1),
                }),
            ]),
        )
    }
    return ui.col({ w: "full", gap: 10 }, children)
}

function noticesView(env) {
    const { I18n, actions, remotes } = env
    const remote = remotes.notices
    if (remote.status === "idle" || (remote.status === "loading" && !machine.hasData(remote))) return spinner(I18n.T("loading.notices"))
    if (remote.status === "error" && !machine.hasData(remote)) {
        return errorBlock(remote.error || I18n.T("error.notices"), () => actions.loadNotices(), I18n.T("action.retry"))
    }
    const data = machine.asObject(remote.data)
    const items = machine.asArray(data.items)
    const children = [
        degradedBanner(remote, () => actions.loadNotices(), I18n.T("action.retry")),
        ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
            ui.text(I18n.T("notices.count", { count: items.length }), MUTED_GROW),
            button(I18n.T("action.refresh"), { key: "notices-refresh", icon: "refresh", onPress: () => actions.loadNotices() }),
        ]),
    ]
    if (items.length === 0) {
        children.push(emptyState("circle-check", I18n.T("notices.emptyTitle"), I18n.T("notices.emptyBody"), null))
        return ui.col({ w: "full", gap: 12 }, children)
    }
    items.forEach((item, index) => {
        if (!item || typeof item !== "object") return
        const id = machine.integer(item.id, index + 1)
        const taskId = item.taskId === undefined || item.taskId === null ? null : machine.integer(item.taskId, 0)
        const title = machine.text(item.title) || (taskId ? I18n.T("notices.taskFallback", { id: taskId }) : I18n.T("notices.generic"))
        children.push(
            ui.col(SUB_CARD, [
                ui.row({ w: "full", gap: 10, align: "start" }, [
                    ui.icon("notifications", { size: 16, color: "status-warning" }),
                    ui.col({ grow: 1, gap: 4 }, [
                        ui.text(title, {
                            size: 13,
                            weight: "semibold",
                            lineHeight: 19,
                            color: "text-strong",
                            wrap: true,
                            w: "full",
                        }),
                        ui.text(taskId ? I18n.T("notices.taskId", { id: taskId }) : I18n.T("notices.noticeId", { id }), {
                            size: 11,
                            weight: "regular",
                            lineHeight: 16,
                            color: "text-weaker",
                            mono: true,
                        }),
                    ]),
                ]),
                ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
                    ui.spacer(),
                    ...(taskId
                        ? [
                              button(I18n.T("action.viewTask"), {
                                  key: `notice-task-${id}`,
                                  icon: "arrow-right",
                                  variant: "ghost",
                                  onPress: () => actions.openTaskFromNotice(taskId),
                              }),
                          ]
                        : []),
                    button(I18n.T("action.ack"), {
                        key: `notice-ack-${id}`,
                        icon: "check",
                        disabled: env.state.pending === `ack:${id}`,
                        loading: env.state.pending === `ack:${id}`,
                        onPress: () => actions.ackNotice(id),
                    }),
                ]),
            ]),
        )
    })
    return ui.col({ w: "full", gap: 10 }, children)
}

function sharedView(env) {
    const { I18n, state, actions, remotes } = env
    const remote = remotes.share
    if (remote.status === "idle" || (remote.status === "loading" && !machine.hasData(remote))) return spinner(I18n.T("loading.share"))
    if (remote.status === "error" && !machine.hasData(remote)) {
        return errorBlock(remote.error || I18n.T("error.share"), () => actions.loadShare(), I18n.T("action.retry"))
    }
    const data = machine.asObject(remote.data)
    const servers = machine.asArray(data.mcpServers)
    const skills = machine.asArray(data.skills)
    const children = [
        degradedBanner(remote, () => actions.loadShare(), I18n.T("action.retry")),
        ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
            ui.text(I18n.T("share.counts", { mcp: servers.length, skills: skills.length }), MUTED_GROW),
            button(I18n.T("action.refresh"), { key: "share-refresh", icon: "refresh", onPress: () => actions.loadShare() }),
        ]),
        section(I18n.T("share.mcpTitle"), I18n.T("share.mcpDescription"), [
            ...(servers.length === 0
                ? [ui.text(I18n.T("share.mcpEmpty"), MUTED)]
                : servers.map((server, index) => {
                      if (!server || typeof server !== "object") return null
                      return ui.col(
                          {
                              key: `share-mcp-${index}`,
                              w: "full",
                              fill: "surface-2",
                              border: "border-weak",
                              borderWidth: 0.5,
                              radius: 8,
                              pad: 10,
                              gap: 6,
                          },
                          [
                              ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
                                  ui.icon("mcp", { size: 15, color: "icon-weak" }),
                                  ui.text(machine.text(server.name, I18n.T("share.unnamedMcp")), {
                                      size: 13,
                                      weight: "semibold",
                                      lineHeight: 19,
                                      color: "text-strong",
                                      grow: 1,
                                  }),
                                  pill(machine.text(server.type, "http"), { key: `share-mcp-type-${index}` }),
                              ]),
                              ...(server.url
                                  ? [
                                        ui.text(machine.text(server.url), {
                                            size: 11,
                                            weight: "regular",
                                            lineHeight: 16,
                                            color: "text-weaker",
                                            mono: true,
                                            wrap: true,
                                            selectable: true,
                                        }),
                                    ]
                                  : []),
                          ],
                      )
                  })),
        ]),
        section(I18n.T("share.skillsTitle"), I18n.T("share.skillsDescription"), [
            ...(skills.length === 0
                ? [ui.text(I18n.T("share.skillsEmpty"), MUTED)]
                : skills.map((skill, index) => {
                      if (!skill || typeof skill !== "object") return null
                      const name = machine.text(skill.name, I18n.T("share.unnamedSkill"))
                      const expanded = state.expandedSkills[name] === true
                      return ui.col(
                          {
                              key: `share-skill-${name}-${index}`,
                              w: "full",
                              fill: "surface-2",
                              border: "border-weak",
                              borderWidth: 0.5,
                              radius: 8,
                              pad: 12,
                              gap: 8,
                          },
                          [
                              ui.row(
                                  {
                                      w: "full",
                                      gap: 8,
                                      align: "center",
                                      role: "button",
                                      label: I18n.T(expanded ? "share.collapseSkill" : "share.expandSkill", { name }),
                                      hover: "surface-hover",
                                      onPress: () => actions.toggleSkill(name),
                                  },
                                  [
                                      ui.icon("post-skill", { size: 16, color: "icon-weak" }),
                                      ui.text(name, {
                                          size: 13,
                                          weight: "semibold",
                                          lineHeight: 19,
                                          color: "text-strong",
                                          grow: 1,
                                      }),
                                      ui.icon(expanded ? "chevron-down" : "chevron-right", { size: 15, color: "icon-weak" }),
                                  ],
                              ),
                              ...(expanded
                                  ? [
                                        ui.col(
                                            {
                                                w: "full",
                                                fill: "bg-base",
                                                border: "border-weak",
                                                borderWidth: 0.5,
                                                radius: 6,
                                                pad: 12,
                                                gap: 6,
                                            },
                                            [
                                                ui.markdown({
                                                    key: `share-skill-md-${name}-${index}`,
                                                    source: machine.text(skill.content, I18n.T("share.skillBodyEmpty")),
                                                    size: "normal",
                                                    selectable: true,
                                                    w: "full",
                                                }),
                                            ],
                                        ),
                                    ]
                                  : []),
                          ],
                      )
                  })),
        ]),
    ]
    return ui.col({ w: "full", gap: 14 }, children)
}

function usageTotals(env, totals, title, description) {
    const { I18n } = env
    const rows = machine.usageRows(totals)
    if (!rows.length) return section(title, description, [ui.text(I18n.T("usage.noTotals"), MUTED)])
    const primary = ["requestCount", "successCount", "failureCount", "cancelledCount"]
    const counts = rows.filter((row) => primary.includes(row.label))
    const details = rows.filter((row) => !primary.includes(row.label))
    const fields = []
    if (counts.length) fields.push(ui.row({ key: "usage-counts", w: "full", wrap: true, gap: 10 }, counts.map((row) =>
        ui.col({ key: row.label, grow: 1, minW: 130, gap: 4, pad: 12, radius: 8, fill: "surface-2" }, [
            ui.text(I18n.T("usage." + row.label), MUTED),
            ui.text(row.value, { size: 22, weight: "semibold", lineHeight: 28, tabular: true, color: "text-strong", wrap: true }),
        ]),
    )))
    if (details.length) fields.push(ui.row({ key: "usage-details", w: "full", wrap: true, gap: 12 }, details.map((row) =>
        ui.col({ key: row.label, grow: 1, minW: 170, gap: 2 }, [
            ui.text(I18n.T("usage." + row.label), MUTED),
            ui.text(row.value, { size: 15, weight: "medium", lineHeight: 22, tabular: true, color: "text-base", wrap: true }),
        ]),
    )))
    return section(title, description, fields)
}

function usageView(env) {
    const { I18n, state, actions, remotes } = env
    const remote = remotes.usage
    const rangeItems = [
        { id: "7d", label: I18n.T("usage.range7d"), key: "usage-range-7d" },
        { id: "30d", label: I18n.T("usage.range30d"), key: "usage-range-30d" },
        { id: "all", label: I18n.T("usage.rangeAll"), key: "usage-range-all" },
    ]
    const controls = ui.row({ key: "usage-controls", w: "full", gap: 8, align: "center", wrap: true }, [
        ui.segmented({
            key: "valimart-usage-range",
            items: rangeItems,
            value: state.usageRange,
            onChange: (event) => actions.setUsageRange(event.value || "30d"),
        }),
        ui.spacer(),
        button(I18n.T("action.refresh"), { key: "usage-refresh", icon: "refresh", onPress: () => actions.loadUsage() }),
    ])
    if (remote.status === "idle" || (remote.status === "loading" && !machine.hasData(remote))) {
        return ui.col({ w: "full", gap: 12 }, [controls, spinner(I18n.T("loading.usage"))])
    }
    if (remote.status === "error" && !machine.hasData(remote)) {
        return ui.col({ w: "full", gap: 12 }, [
            controls,
            errorBlock(remote.error || I18n.T("error.usage"), () => actions.loadUsage(), I18n.T("action.retry")),
        ])
    }
    const data = machine.asObject(remote.data)
    if (data.state === "unavailable") {
        // 老网关没有员工统计路由，不能将它误报成账本故障。
        const reason = data.reason === "unsupported" ? "usage.unsupported" : "usage.unavailable"
        return ui.col({ w: "full", gap: 12 }, [
            controls,
            degradedBanner(remote, () => actions.loadUsage(), I18n.T("action.retry")),
            calloutStyle("window-analytics", I18n.T(reason + "Title"), I18n.T(reason + "Body"), "info", []),
        ])
    }
    const byModel = machine.asArray(data.byModel)
    const children = [
        controls,
        degradedBanner(remote, () => actions.loadUsage(), I18n.T("action.retry")),
        usageTotals(env, data.totals, I18n.T("usage.rangeTitle", { range: I18n.T(`usage.range${state.usageRange === "7d" ? "7d" : state.usageRange === "all" ? "All" : "30d"}`) }), I18n.T("usage.rangeDescription")),
    ]
    if (byModel.length) {
        children.push(
            section(I18n.T("usage.byModelTitle"), I18n.T("usage.byModelDescription"), [
                ...byModel.map((item, index) => {
                    if (!item || typeof item !== "object") return null
                    const modelName = machine.text(item.model || item.modelId || item.id, I18n.T("usage.unknownModel"))
                    const rows = machine.usageRows(item)
                    return ui.col(
                        {
                            key: `usage-model-${index}`,
                            w: "full",
                            fill: "surface-2",
                            border: "border-weak",
                            borderWidth: 0.5,
                            radius: 8,
                            pad: 12,
                            gap: 8,
                        },
                        [
                            ui.text(modelName, {
                                size: 13,
                                weight: "semibold",
                                lineHeight: 19,
                                color: "text-strong",
                                wrap: true,
                                w: "full",
                            }),
                            ...(rows.length
                                ? [
                                      ui.row({ w: "full", gap: 12, wrap: true }, rows.map((row) =>
                                          ui.col({ key: `usage-model-${index}-${row.label}`, minW: 110, gap: 2 }, [
                                              ui.text(I18n.T(`usage.${row.label}`), MUTED_INLINE),
                                              ui.text(row.value, {
                                                  size: 14,
                                                  weight: "semibold",
                                                  lineHeight: 20,
                                                  color: "text-base",
                                                  tabular: true,
                                              }),
                                          ]),
                                      )),
                                  ]
                                : []),
                        ],
                    )
                }),
            ]),
        )
    }
    if (data.allTime && state.usageRange !== "all") {
        children.push(usageTotals(env, data.allTime, I18n.T("usage.allTimeTitle"), I18n.T("usage.allTimeDescription")))
    }
    return ui.col({ w: "full", gap: 14 }, children)
}

function extensionRow(env, id, title, description, badge, icon, actionLabel, onPress, disabled) {
    const { I18n } = env
    return ui.settingsRow(
        {
            id,
            title: I18n.T(title),
            description: I18n.T(description),
        },
        ui.row({ gap: 8, align: "center", shrink: false }, [
            ...(badge ? [pill(I18n.T(badge), { key: `${id}-badge` })] : []),
            button(I18n.T(actionLabel), {
                key: `${id}-action`,
                icon,
                variant: "neutral",
                disabled,
                onPress,
            }),
        ]),
    )
}

function extensionsView(env) {
    const { I18n, state, actions } = env
    const status = state.status
    const origin = status && typeof status.gatewayOrigin === "string" ? status.gatewayOrigin : ""
    const signedIn = machine.signedIn(status)
    return ui.col({ w: "full", gap: 14 }, [
        calloutStyle("extensions", I18n.T("extensions.title"), I18n.T("extensions.description"), "info", []),
        section(I18n.T("extensions.companyTitle"), I18n.T("extensions.companyDescription"), [
            ui.settingsList({ key: "valimart-extensions-company", title: I18n.T("extensions.companyListTitle") }, [
                extensionRow(env, "valimart-open-workbench", "extensions.workbench.title", "extensions.workbench.description", signedIn ? "extensions.connected" : "extensions.signedOut", "valimart", "extensions.workbench.action", () => actions.openWorkbench("tasks"), false),
                extensionRow(env, "valimart-open-admin", "extensions.admin.title", "extensions.admin.description", origin ? "extensions.available" : "extensions.unavailable", "arrow-up-right", "extensions.admin.action", () => actions.openAdmin(), !origin),
                extensionRow(env, "valimart-open-share", "extensions.share.title", "extensions.share.description", "extensions.shared", "share", "extensions.share.action", () => actions.openWorkbench("share"), false),
            ]),
        ]),
        section(I18n.T("extensions.devicesTitle"), I18n.T("extensions.devicesDescription"), [
            ui.settingsList({ key: "valimart-extensions-devices", title: I18n.T("extensions.devicesListTitle") }, [
                extensionRow(env, "valimart-open-remote", "extensions.remote.title", "extensions.remote.description", "extensions.remote.badge", "server", "extensions.remote.action", () => actions.openRemoteDevice(), false),
                extensionRow(env, "valimart-open-browser", "extensions.browser.title", "extensions.browser.description", "extensions.browser.badge", "globe", "extensions.browser.action", () => actions.openBrowserSettings(), false),
                extensionRow(env, "valimart-open-computer", "extensions.computer.title", "extensions.computer.description", env.computerSupported ? "extensions.computer.badge" : "extensions.unavailable", "monitor", "extensions.computer.action", () => actions.openComputerSettings(), !env.computerSupported),
                extensionRow(env, "valimart-open-automation", "extensions.automation.title", "extensions.automation.description", "extensions.automation.badge", "clock", "extensions.automation.action", () => actions.openAutomation(), false),
                extensionRow(env, "valimart-open-bots", "extensions.bots.title", "extensions.bots.description", "extensions.bots.badge", "mcp", "extensions.bots.action", () => actions.openToolSettings(), false),
            ]),
        ]),
        section(I18n.T("extensions.boundaryTitle"), I18n.T("extensions.boundaryDescription"), [
            ui.row({ w: "full", gap: 10, align: "start" }, [
                ui.icon("shield", { size: 16, color: "icon-weak" }),
                ui.text(I18n.T("extensions.boundaryBody"), { ...MUTED }),
            ]),
        ]),
    ])
}

view.renderContent = function (env, compact) {
    if (!machine.signedIn(env.state.status)) return overviewView(env, compact)
    switch (env.state.tab) {
        case "models":
            return ui.col({ w: "full", gap: 14 }, [
                ui.settingsRow({ title: env.I18n.T("endpoint.title"), description: env.I18n.T("endpoint.subtitle") },
                    button(env.I18n.T("endpoint.manage"), { key: "endpoint-manage", icon: "settings-gear", onPress: () => env.actions.manageModels() })),
                modelsView(env),
            ])
        case "memory":
            return memoryView(env)
        case "tasks":
            return tasksView(env)
        case "notices":
            return noticesView(env)
        case "share":
            return sharedView(env)
        case "usage":
            return usageView(env)
        case "overview":
        default:
            return overviewView(env, compact)
    }
}

view.page = function (env, props, compact) {
    const content = view.renderContent(env, compact)
    const body = ui.col({ w: "full", gap: 16 }, [
        renderHeader(env, compact === true),
        ...(machine.signedIn(env.state.status) ? [renderTabs(env)] : []),
        ui.box({ w: "full", h: 1, fill: "border-weak" }),
        // 标签内容结构差异较大，隔离各页的输入焦点和滚动控件。
        ui.col({ key: "valimart-content-" + env.state.tab, w: "full" }, [content]),
    ])
    if (compact === true) {
        return ui.col({ key: "valimart-panel-view", w: "full", grow: 1, minH: 0, scrollY: true }, [
            ui.col({ w: "full", px: 16, py: 16, gap: 16 }, [body]),
        ])
    }
    return ui.col({ key: "valimart-settings-view", w: "full", pb: 20 }, [body])
}

view.extensions = function (env) {
    const content = extensionsView(env)
    return ui.col({ key: "valimart-extensions-view", w: "full", align: "center" }, [
        ui.col({ w: "full", maxW: 980, px: 24, py: 20, gap: 16 }, [
            renderHeader(env, false),
            content,
        ]),
    ])
}

module.exports = view
