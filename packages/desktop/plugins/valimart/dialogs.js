// Native dialogs for Valimart sign-in and ZenTao form actions.

const ui = require("@opencode/ui")
const machine = require("./machine")

const view = {}

const LABEL = Object.freeze({
    size: 13,
    weight: "medium",
    lineHeight: 16,
    color: "text-chrome",
})

const BODY = Object.freeze({
    size: 13,
    weight: "regular",
    lineHeight: 20,
    color: "text-muted",
    wrap: true,
    w: "full",
})

function fieldGroup(label, editor, props) {
    return ui.col({ key: props.key ? props.key + "-group" : undefined, w: "full", gap: 8 }, [
        ui.text(label, LABEL),
        ui.field({
            editor,
            label,
            w: "full",
            // 任务备注等多行控件不能继承单行框的字符串尺寸，否则宿主会中断绘制。
            ...(props.multiline ? {} : { size: "large" }),
            ...props,
        }),
    ])
}

function errorLine(message) {
    if (!message) return null
    return ui.col(
        {
            key: "valimart-dialog-error",
            w: "full",
            fill: "status-danger-bg",
            radius: 8,
            pad: 10,
            gap: 6,
            role: "alert",
        },
        [
            ui.row({ w: "full", gap: 8, align: "start" }, [
                ui.icon("warning", { size: 15, color: "status-danger" }),
                ui.text(message, {
                    size: 12,
                    weight: "regular",
                    lineHeight: 18,
                    color: "text-base",
                    wrap: true,
                    grow: 1,
                }),
            ]),
        ],
    )
}

view.login = function (env, narrow) {
    const { I18n, state, actions, editors } = env
    const login = state.login
    const busy = login.phase === "verifying" || login.phase === "authenticating"
    const checking = login.phase === "checking"
    const credentials = login.phase === "credentials" || login.phase === "authenticating"
    const managed = state.status?.originSource === "environment"
    const address = login.phase === "address" || (login.phase === "verifying" && !managed)
    const inset = narrow ? 16 : 24
    const incomplete = credentials ? !editors.account.Text().trim() || !editors.password.Text() : address && !editors.loginOrigin.Text().trim()
    const submit = login.phase === "verifying" ? "login.verifying" : login.phase === "authenticating" ? "login.signingIn"
        : credentials ? "action.login" : address && editors.loginOrigin.Text().trim() !== login.origin ? "login.connect" : "action.retry"
    const subtitle = checking ? "login.checking" : credentials ? "login.description" : address ? "login.manual"
        : login.phase === "service" ? "login.unavailable" : "login.managed"
    const fields = []
    if (checking) fields.push(ui.loader({ size: 18 }))
    if (address) fields.push(fieldGroup(I18n.T("field.gatewayOrigin"), editors.loginOrigin, {
        key: "valimart-login-origin",
        dir: "ltr",
        placeholder: I18n.T("placeholder.gatewayOrigin"),
        invalid: Boolean(login.message),
        disabled: busy,
    }))
    if (credentials) fields.push(
        fieldGroup(I18n.T("field.account"), editors.account, {
            key: "valimart-login-account",
            placeholder: I18n.T("placeholder.account"),
            disabled: busy,
        }),
        fieldGroup(I18n.T("field.password"), editors.password, {
            key: "valimart-login-password",
            placeholder: I18n.T("placeholder.password"),
            secure: true,
            invalid: Boolean(login.message),
            disabled: busy,
        }),
    )
    if (login.message) fields.push(errorLine(login.message))
    // normal 由宿主按内容居中并负责滚动，避免 tall 将短表单锚在窗口上方。
    return ui.col({ key: "valimart-login-dialog", w: "full" }, [
        ui.row({ key: "login-heading", w: "full", px: inset, pt: inset, pb: narrow ? 12 : 20, align: "center", gap: 12 }, [
            ui.icon("valimart", { size: narrow ? 36 : 44, shrink: false }),
            ui.col({ grow: 1, minW: 0, gap: 4 }, [
                ui.text("Valimart Harness", { size: narrow ? 18 : 20, weight: "semibold", lineHeight: 26, color: "text-strong", wrap: true }),
                ui.text(I18n.T(subtitle), BODY),
            ]),
            ui.iconButton({
                key: "login-close",
                label: I18n.T("action.close"),
                icon: "close",
                variant: "ghost-muted",
                disabled: busy,
                onPress: () => actions.closeLogin(),
            }),
        ]),
        ...(fields.length ? [ui.col({ key: "login-body", w: "full", px: inset, py: 4, gap: narrow ? 10 : 16, align: "center" }, fields)] : []),
        ui.row({ key: "login-actions", w: "full", px: inset, pt: narrow ? 12 : 20, pb: inset, gap: 12, align: "center", wrap: true }, [
            ui.button({
                key: "valimart-login-cancel",
                text: I18n.T("login.later"),
                size: "large",
                variant: "ghost",
                disabled: busy,
                onPress: () => actions.closeLogin(),
            }),
            ...(checking ? [] : [ui.button({
                key: "valimart-login-submit",
                text: I18n.T(submit),
                size: "large",
                variant: "contrast",
                grow: 1,
                disabled: busy || incomplete,
                loading: busy,
                onPress: () => actions.submitLogin(),
            })]),
        ]),
    ])
}

function visibleTaskFields(form) {
    return machine.asArray(form && form.fields).filter(
        (field) => field && typeof field.name === "string" && field.type !== "hidden",
    )
}

function timePicker({ I18n, actions }, current) {
    const t = (name) => I18n.T("tasks.time." + name)
    const labels = ["year", "month", "day", "hour", "minute", "second"]
    const preview = machine.timeText(current.draft)
    const row = (start) => ui.row({ key: "time-row-" + start, w: "full", gap: 10, wrap: true },
        labels.slice(start, start + 3).map((unit, offset) => {
            const index = start + offset
            const label = t(unit)
            const value = current.draft[index]
            return ui.col({ key: unit, grow: 1, minW: index === 0 ? 84 : 68, gap: 6 }, [
                ui.text(label, LABEL),
                ui.col({ w: "full", pad: 4, radius: 8, fill: "surface-1", border: "border-weak", borderWidth: 1 }, [
                    ui.select({
                        key: "time-" + unit, label, w: "full", dir: "ltr",
                        value: value === null ? "" : String(value), placeholder: "—",
                        options: machine.timeOptions(current.draft, index),
                        onChange: (event) => actions.taskTime({ type: "change", index, value: event.value }),
                    }),
                ]),
            ])
        }),
    )
    return ui.col({ key: "task-time-picker", w: "full" }, [
        ui.dialogHeader({ title: current.field.label, closeLabel: I18n.T("action.close") }),
        ui.col({ key: "time-body", w: "full", h: 256, px: 18, gap: 16, pb: 18, shrink: true, scrollY: true }, [
            ui.row({ key: "time-preview", w: "full", pad: 12, radius: 10, fill: "surface-2", gap: 10, align: "center", justify: "center" }, [
                ui.icon("clock", { size: 18, color: "icon-weak" }),
                ui.text(preview || t("choose"), { size: 16, lineHeight: 24, weight: "semibold", tabular: true, color: "text-strong" }),
            ]),
            row(0), row(3),
        ]),
        ui.row({ key: "time-actions", w: "full", gap: 8, px: 18, pb: 16, pt: 8, justify: "end", wrap: true }, [
            ui.button({ key: "time-back", text: I18n.T("action.cancel"), variant: "ghost", onPress: () => actions.taskTime({ type: "cancel" }) }),
            ui.button({ key: "time-use", text: t("accept"), variant: "contrast", icon: "check", disabled: !preview, onPress: () => actions.taskTime({ type: "apply" }) }),
        ]),
    ])
}

view.taskAction = function (env) {
    const { I18n, state, actions, editors } = env
    const current = state.taskAction
    if (!current || !current.form) return null
    if (current.phase === "picking") return timePicker(env, current)
    const submitting = current.phase === "submitting"
    const fields = visibleTaskFields(current.form)
    const children = []
    const values = current.values || {}
    fields.forEach((field, index) => {
        const name = field.name
        const label = machine.text(field.label || field.name, field.name)
        const value = values[name] ?? ""
        const editor = editors.taskFields[index]
        const invalid = current.invalidField === name
        if (field.type === "datetime-local") {
            children.push(ui.col({ key: "time-field-" + name, w: "full", gap: 7 }, [
                ui.text(label, LABEL),
                ui.button({
                    key: "pick-" + name, text: value || I18n.T("tasks.time.choose"), icon: "clock",
                    label: label + " " + value, variant: "outline", size: "large", w: "full", dir: "ltr",
                    disabled: submitting || field.readOnly === true,
                    onPress: () => actions.taskTime({ type: "pick", field }),
                }),
                ...(invalid && !value ? [ui.text(I18n.T("tasks.time.choose"), { ...BODY, color: "status-danger" })] : []),
            ]))
            return
        }
        if (field.type === "checkbox") {
            children.push(
                ui.col({ w: "full", gap: 4 }, [
                    ui.checkbox({
                        key: `valimart-task-check-${name}`,
                        text: label,
                        description: field.required ? I18n.T("tasks.form.required") : undefined,
                        checked: value === "1",
                        disabled: submitting,
                        surface: "base",
                        onChange: (event) => actions.setTaskField(name, event.checked === true ? "1" : ""),
                    }),
                    ...(invalid
                        ? [
                              ui.text(I18n.T("tasks.form.requiredField", { field: label }), {
                                  size: 11,
                                  weight: "regular",
                                  lineHeight: 16,
                                  color: "status-danger",
                              }),
                          ]
                        : []),
                ]),
            )
            return
        }
        if (field.type === "select") {
            const options = machine.asArray(field.options).map((option, optionIndex) => ({
                value: machine.text(option && option.value, String(optionIndex)),
                label: machine.text(option && option.label, machine.text(option && option.value, "")),
            }))
            children.push(
                ui.col({ w: "full", gap: 8 }, [
                    ui.text(label, LABEL),
                    ui.select({
                        key: `valimart-task-select-${name}`,
                        label,
                        value: String(value),
                        options,
                        disabled: submitting,
                        w: "full",
                        onChange: (event) => actions.setTaskField(name, event.value || ""),
                    }),
                    ...(invalid
                        ? [
                              ui.text(I18n.T("tasks.form.requiredField", { field: label }), {
                                  size: 11,
                                  weight: "regular",
                                  lineHeight: 16,
                                  color: "status-danger",
                              }),
                          ]
                        : []),
                ]),
            )
            return
        }
        const multiline = field.type === "textarea" || field.type === "multiline" || Number(field.rows || 0) > 1
        const numeric = field.type === "number"
        children.push(
            fieldGroup(label, editor, {
                key: `valimart-task-field-${name}`,
                placeholder: numeric
                    ? I18n.T("placeholder.number")
                    : field.maxLength
                      ? I18n.T("placeholder.maxLength", { max: field.maxLength })
                      : label,
                multiline,
                disabled: submitting || field.readOnly === true,
                invalid,
                mono: numeric,
                onSubmit: multiline ? undefined : () => actions.submitTaskAction(),
            }),
        )
        if (invalid || (field.maxLength && [...String(value)].length > Number(field.maxLength))) {
            children.push(
                ui.text(
                    invalid ? I18n.T("tasks.form.requiredField", { field: label }) : I18n.T("tasks.form.tooLong", { field: label, max: field.maxLength }),
                    {
                        key: `valimart-task-field-error-${name}`,
                        size: 11,
                        weight: "regular",
                        lineHeight: 16,
                        color: "status-danger",
                        wrap: true,
                        w: "full",
                        mt: -4,
                    },
                ),
            )
        }
    })
    if (children.length === 0) {
        children.push(ui.text(I18n.T("tasks.form.noFields"), BODY))
    }
    if (current.error) children.push(errorLine(current.error))
    const submitText = submitting ? I18n.T("tasks.form.submitting") : I18n.T("tasks.form.submit")
    // 内容自适应的弹窗无法给 grow 滚动区分配高度，导致只露出第一个标签。
    const height = fields.reduce((sum, field) => sum + (field.type === "textarea" || field.type === "multiline" ? 110 : 76), 24)
    return ui.col({ key: "valimart-task-dialog", w: "full", gap: 0 }, [
        ui.dialogHeader({
            title: machine.text(current.form.label, I18n.T("tasks.form.fallbackTitle")),
            description: I18n.T("tasks.form.description", { id: String(current.taskId) }),
            closeLabel: I18n.T("action.close"),
        }),
        ui.col(
            {
                key: "valimart-task-form-body",
                w: "full",
                h: Math.min(390, height + (current.error ? 76 : 0)),
                shrink: true,
                scrollY: true,
                px: 16,
                pb: 12,
                gap: 14,
            },
            children,
        ),
        ui.row(
            {
                key: "valimart-task-form-footer",
                w: "full",
                px: 16,
                pb: 14,
                pt: 10,
                gap: 8,
                align: "center",
                wrap: true,
            },
            [
                ui.spacer(),
                ui.button({
                    key: "valimart-task-cancel",
                    text: I18n.T("action.cancel"),
                    variant: "ghost",
                    disabled: submitting,
                    onPress: () => actions.closeTaskForm(),
                }),
                ui.button({
                    key: "valimart-task-submit",
                    text: submitText,
                    icon: "check",
                    variant: "contrast",
                    disabled: submitting,
                    loading: submitting,
                    onPress: () => actions.submitTaskAction(),
                }),
            ],
        ),
    ])
}

view.taskBind = function (env) {
    const { I18n, state, actions, editors } = env
    return ui.col({ key: "valimart-bind-dialog", w: "full", h: 340 }, [
        ui.dialogHeader({
            title: I18n.T("tasks.bindDialogTitle"),
            description: I18n.T("tasks.bindDialogDescription"),
            closeLabel: I18n.T("action.close"),
        }),
        ui.col({ key: "valimart-bind-body", w: "full", px: 16, pb: 14, gap: 14 }, [
            fieldGroup(I18n.T("field.account"), editors.bindingAccount, {
                key: "valimart-bind-account",
                placeholder: I18n.T("placeholder.account"),
                disabled: state.pending === "bind",
                invalid: Boolean(state.bindingError),
            }),
            fieldGroup(I18n.T("field.password"), editors.bindingPassword, {
                key: "valimart-bind-password",
                placeholder: I18n.T("placeholder.password"),
                secure: true,
                disabled: state.pending === "bind",
                invalid: Boolean(state.bindingError),
            }),
            ...(state.bindingError ? [errorLine(state.bindingError)] : []),
        ]),
        ui.row({ w: "full", px: 16, pb: 14, gap: 8, align: "center", wrap: true }, [
            ui.spacer(),
            ui.button({
                key: "valimart-bind-cancel",
                text: I18n.T("action.cancel"),
                variant: "ghost",
                disabled: state.pending === "bind",
                onPress: () => actions.closeBinding(),
            }),
            ui.button({
                key: "valimart-bind-submit",
                text: I18n.T("action.bind"),
                icon: "lock",
                variant: "contrast",
                disabled:
                    state.pending === "bind" ||
                    editors.bindingAccount.Text().trim() === "" ||
                    editors.bindingPassword.Text() === "",
                loading: state.pending === "bind",
                onPress: () => actions.submitBinding(),
            }),
        ]),
    ])
}

module.exports = view
