// Pure state and data normalization for the Valimart desktop workbench.

const machine = {}

// 模型目录降级、员工密码错误、本地服务未启动都不代表需要更换网关。
machine.gatewayFailed = (status) => !!status && status.phase !== "discovering" && (
    status.gatewayReachable === false || status.phase === "needs-origin" ||
    (status.gatewayReachable === undefined && status.phase === "signed-out" && status.gatewayHealth === "degraded")
)

machine.legacyStep = (current, event) => {
    switch (event.type) {
        case "open": return { phase: "source", source: {} }
        case "close": return { phase: "closed" }
        case "choose": return { phase: "choosing", source: current.source, previous: current }
        case "chosen": return event.path
            ? { phase: "source", source: { ...current.source, [event.field]: event.path } }
            : current.previous
        case "preview": return { phase: "scanning", source: current.source }
        case "confirm": return { phase: "importing", source: current.source, result: current.result }
        case "result": return { phase: event.result.phase, source: current.source, result: event.result }
        default: return current
    }
}

// 登录只在网关探测完成后展示输入框。后台刷新与登录提交共用同一组状态转换。
machine.loginStep = (current, event) => {
    switch (event.type) {
        case "close": return { phase: "closed" }
        case "open": return { phase: "checking" }
        case "service": return { phase: "service" }
        case "status": {
            const next = event.status
            if (!next || next.phase === "discovering") return { phase: "checking" }
            const origin = next.gatewayOrigin || ""
            if (!origin || machine.gatewayFailed(next)) {
                return { phase: next.originSource === "environment" ? "managed" : "address", origin }
            }
            if (current.phase === "credentials" && current.origin === origin) return current
            return { phase: "credentials", origin }
        }
        case "edit": return current.message ? { phase: current.phase, origin: current.origin } : current
        case "submit": return { phase: current.phase === "credentials" ? "authenticating" : "verifying", origin: current.origin }
        case "fail": return { phase: event.field, origin: current.origin, message: event.message }
        default: return current
    }
}

const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key)

machine.idle = () => ({ status: "idle" })
machine.loading = (previous) => ({
    status: "loading",
    ...(previous && previous.data !== undefined ? { data: previous.data } : {}),
})
machine.ready = (data) => ({ status: "ready", data })
machine.failed = (previous, error) => ({
    status: "error",
    error,
    ...(previous && previous.data !== undefined ? { data: previous.data } : {}),
})
machine.hasData = (remote) => remote != null && remote.data !== undefined

machine.errorMessage = (error, fallback) => {
    if (error instanceof Error && error.message) return error.message
    if (typeof error === "string" && error) return error
    if (error && typeof error === "object") {
        if (typeof error.message === "string" && error.message) return error.message
        if (typeof error.error === "string" && error.error) return error.error
    }
    return fallback
}

// Server.RpcAsync resolves with the HTTP response. The RPC envelope carries the handler result
// under `output`; older transport paths nested it under `data.output`. Accept both without
// leaking a transport envelope into the views.
machine.unwrapRpc = (response, fallback) => {
    if (response == null || typeof response !== "object") {
        throw new Error(fallback)
    }
    if (response.ok !== true) {
        const body = response.json
        let message = response.error || response.text || fallback
        if (body && typeof body === "object") {
            if (typeof body.message === "string" && body.message) message = body.message
            else if (body.error && typeof body.error === "object" && typeof body.error.message === "string") {
                message = body.error.message
            } else if (typeof body.error === "string" && body.error) message = body.error
        }
        const error = new Error(String(message || fallback))
        error.status = typeof response.status === "number" ? response.status : 0
        throw error
    }
    const body = response.json
    if (body && typeof body === "object") {
        if (hasOwn(body, "output")) return body.output
        if (body.data && typeof body.data === "object" && hasOwn(body.data, "output")) {
            return body.data.output
        }
    }
    return body
}

machine.gateway = (value, fallback) => {
    if (value && typeof value === "object" && typeof value.ok === "boolean") {
        return {
            ok: value.ok,
            status: typeof value.status === "number" ? value.status : value.ok ? 200 : 0,
            ...(typeof value.message === "string" && value.message ? { message: value.message } : {}),
            ...(value.data !== undefined ? { data: value.data } : {}),
        }
    }
    return { ok: true, status: 200, data: value ?? null, ...(value === undefined ? { message: fallback } : {}) }
}

machine.gatewayError = (result, fallback) => {
    if (result && typeof result.message === "string" && result.message) return result.message
    if (result && typeof result.status === "number" && result.status > 0) {
        return `${fallback}（HTTP ${result.status}）`
    }
    return fallback
}

machine.statusPhase = (status) => (status && typeof status.phase === "string" ? status.phase : "discovering")
machine.signedIn = (status) => {
    const phase = machine.statusPhase(status)
    return status != null && (phase === "ready" || phase === "degraded")
}

machine.asArray = (value) => (Array.isArray(value) ? value : [])
machine.asObject = (value) => (value && typeof value === "object" ? value : {})
machine.text = (value, fallback = "") => {
    if (typeof value === "string") return value
    if (typeof value === "number" || typeof value === "boolean") return String(value)
    return fallback
}
machine.integer = (value, fallback = 0) => {
    const next = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN
    return Number.isFinite(next) ? Math.trunc(next) : fallback
}

// Preserve decimal strings so BigInt usage counters never pass through an imprecise Number.
machine.groupInteger = (value) => {
    if (value === undefined || value === null || value === "") return "—"
    const raw = String(value).trim()
    if (!/^-?\d+$/.test(raw)) return raw
    const negative = raw.startsWith("-")
    const digits = negative ? raw.slice(1) : raw
    const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",")
    return negative ? `-${grouped}` : grouped
}

machine.formatNumber = (value) => {
    if (typeof value === "number") {
        if (!Number.isFinite(value)) return "—"
        return machine.groupInteger(String(Math.trunc(value)))
    }
    return machine.groupInteger(value)
}

machine.formatTime = (I18n, value) => {
    if (value === undefined || value === null) return "—"
    if (typeof value !== "number") return machine.text(value, "—")
    if (!Number.isFinite(value)) return "—"
    try {
        // 插件日期接口不支持 short，使用契约中的本地日期时间格式，避免有效时间被误显示为空。
        return I18n.Date(value, "monthDayYearTime")
    } catch {
        return "—"
    }
}

machine.usageRows = (totals) => {
    if (!totals || typeof totals !== "object") return []
    const picks = [
        [["requestCount"], "requestCount"],
        [["successCount"], "successCount"],
        [["failureCount"], "failureCount"],
        [["cancelledCount"], "cancelledCount"],
        [["usageRequestCount"], "usageRequestCount"],
        [["inputTokens", "input_tokens"], "inputTokens"],
        [["outputTokens", "output_tokens"], "outputTokens"],
        [["cacheReadInputTokens", "cache_read_input_tokens"], "cacheRead"],
        [["cacheCreationInputTokens", "cache_creation_input_tokens"], "cacheWrite"],
        [["durationMs", "duration_ms"], "duration"],
    ]
    const rows = []
    for (const [keys, label] of picks) {
        const key = keys.find((candidate) => totals[candidate] !== undefined)
        if (key === undefined) continue
        // 账本只累加上游明确返回的用量，缺少回执时不能把数据库初始值当作实际消耗。
        const tokens = label === "inputTokens" || label === "outputTokens"
        const cache = label === "cacheRead" || label === "cacheWrite"
        const unknown = (tokens && String(totals.usageRequestCount) === "0") ||
            (cache && String(totals.cacheUsageRequestCount) === "0")
        rows.push({ label, value: unknown ? "—" : machine.formatNumber(totals[key]) })
    }
    return rows
}

// Task action values are kept as strings while editing, then converted according to the field
// metadata at the single submission boundary.
// 禅道时间是服务器日历值。使用数字选择，不经过本机时区和夏令时换算。
const two = (n) => (n < 10 ? "0" : "") + n
const days = (year, month) => {
    if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28
    return [4, 6, 9, 11].includes(month) ? 30 : 31
}
const parts = (value) => {
    const match = /^([1-9]\d{3})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value || "")
    if (!match) return
    const [y, m, d, h, min, s] = match.slice(1).map((v) => Number(v || 0))
    if (m < 1 || m > 12 || d < 1 || d > days(y, m) || h > 23 || min > 59 || s > 59) return
    return [y, m, d, h, min, s]
}
machine.timeText = (values) => {
    if (!values || values.includes(null)) return ""
    return values.slice(0, 3).map(two).join("-") + " " + values.slice(3).map(two).join(":")
}
machine.timeOptions = (values, index) => {
    const [year, month] = values
    const start = index === 0 ? Math.min(2000, year || 2000) : index < 3 ? 1 : 0
    const end = [Math.max(2100, year || 2100), 12, days(year || 2000, month), 23, 59, 59][index]
    const options = []
    for (let n = start; n <= end; n++) options.push({ value: String(n), label: two(n) })
    return options
}

machine.timeStep = (current, event) => {
    if (current.phase === "editing" && event.type === "pick") {
        const data = current.values
        const draft = parts(data[event.field.name]) || parts(data.finishedDate) || parts(data.realStarted)
        return { ...current, phase: "picking", field: event.field, draft: draft || [null, null, null, 0, 0, 0] }
    }
    if (current.phase !== "picking") return current
    const { field, draft, ...form } = current
    if (event.type === "cancel") return { ...form, phase: "editing" }
    if (event.type === "change") {
        const next = draft.slice()
        next[event.index] = Number(event.value)
        if (next[2]) next[2] = Math.min(next[2], days(next[0] || 2000, next[1]))
        return { ...current, draft: next }
    }
    const value = machine.timeText(draft)
    if (event.type !== "apply" || !parts(value)) return current
    return { ...form, phase: "editing", error: null, invalidField: null, values: { ...form.values, [field.name]: value } }
}

machine.taskInitialValues = (form) => {
    const values = {}
    const fields = machine.asArray(form && form.fields)
    for (const field of fields) {
        if (!field || typeof field.name !== "string") continue
        if (field.type === "checkbox") values[field.name] = field.value === true || field.value === "1" ? "1" : ""
        else if (field.type === "datetime-local") values[field.name] = machine.timeText(parts(field.value))
        else values[field.name] = field.value === undefined || field.value === null ? "" : String(field.value)
    }
    return values
}

// 禅道可能返回富文本。详情与草稿共用纯文本，保留段落及代码里的比较符号。
machine.taskDescription = (task) => machine.text(task.description)
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<(?:br\b[^>]*|\/(?:p|div|li|h[1-6]|tr))>/gi, "\n")
    .replace(/<\/?(?:p|div|ul|ol|li|h[1-6]|span|b|strong|em|i|a|img|code|pre|table|td|tr|tbody|blockquote)\b[^>]*>/gi, "")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n").trim()

machine.taskPrompt = (task, I18n) => {
    const id = I18n.T("tasks.taskId", { id: String(task.id) })
    const facts = []
    for (const fact of machine.asArray(task.facts)) {
        const label = machine.text(fact?.label).trim()
        const value = machine.text(fact?.value).trim()
        if (label && value && value !== "—" && value !== "0000-00-00 00:00:00") facts.push(`- ${label} · ${value}`)
    }
    const handoff = machine.asArray(task.forms).some((form) => form.id === "finish")
    return [`${id}  ${machine.text(task.title, I18n.T("tasks.untitled"))}`, machine.taskDescription(task), facts.join("\n"),
        handoff ? I18n.T("tasks.finishInstruction", { id: String(task.id) }) : ""]
        .filter(Boolean).join("\n\n")
}

machine.validateTask = (form, values) => {
    const fields = machine.asArray(form && form.fields)
    for (const field of fields) {
        if (!field || typeof field.name !== "string" || field.type === "hidden") continue
        const label = machine.text(field.label, field.name)
        const raw = values[field.name] ?? ""
        if (field.type === "checkbox") {
            if (field.required && raw !== "1") return { ok: false, message: label, field: field.name }
            continue
        }
        if (field.required && String(raw).trim() === "") return { ok: false, message: label, field: field.name }
        if (String(raw).trim() === "") continue
        if (field.type === "datetime-local" && !parts(raw)) return { ok: false, field: field.name }
        if (field.type === "number") {
            const numeric = Number(raw)
            if (!Number.isFinite(numeric)) return { ok: false, message: label, field: field.name }
            if (field.min !== undefined && numeric < Number(field.min)) {
                return { ok: false, message: label, field: field.name }
            }
        }
        if (field.maxLength !== undefined && [...String(raw)].length > Number(field.maxLength)) {
            return { ok: false, message: label, field: field.name }
        }
    }
    if (form.id === "finish" && values.realStarted > values.finishedDate) {
        return { ok: false, field: "finishedDate", error: "tasks.time.order" }
    }
    return { ok: true }
}

machine.taskPayload = (form, values) => {
    const fields = {}
    for (const field of machine.asArray(form && form.fields)) {
        if (!field || typeof field.name !== "string") continue
        const raw = values[field.name] ?? ""
        if (field.type === "hidden") {
            if (typeof field.value === "number") fields[field.name] = field.value
            else if (String(raw) !== "") fields[field.name] = String(raw)
            continue
        }
        if (field.type === "checkbox") {
            if (raw === "1") fields[field.name] = "1"
            continue
        }
        if (String(raw).trim() === "") continue
        if (field.type === "number") fields[field.name] = Number(raw)
        else fields[field.name] = String(raw)
    }
    return fields
}

machine.memoryView = (data) => {
    if (!data || typeof data !== "object") return { title: "memory.overview", lines: [] }
    if (typeof data.overview === "string") {
        return { title: "memory.overview", lines: data.overview.split(/\r?\n/) }
    }
    if (typeof data.refused === "boolean") {
        if (data.refused) return { title: "memory.recall", lines: [], empty: "memory.recall.empty" }
        const lines = []
        if (typeof data.page === "string" && data.page) lines.push(data.page)
        if (typeof data.how === "string" && data.how) lines.push(data.how)
        return { title: "memory.recall", lines }
    }
    const lines = []
    for (const [key, value] of Object.entries(data)) {
        if (typeof value === "string") lines.push(value)
        else if (value !== null && value !== undefined) lines.push(`${key}: ${JSON.stringify(value)}`)
    }
    return { title: "memory.overview", lines }
}

module.exports = machine
