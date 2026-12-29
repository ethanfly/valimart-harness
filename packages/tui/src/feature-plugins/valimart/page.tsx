import type { Valimart } from "@opencode/schema/valimart"
import type { Plugin } from "@opencode/plugin/tui"
import { TextAttributes } from "@opentui/core"
import { createSignal, For, Match, onCleanup, onMount, Show, Switch } from "solid-js"
import { Spinner } from "../../component/spinner"
import { useTheme } from "../../context/theme"
import {
  confidenceLabel,
  effortLabel,
  formatTime,
  MEMORY_SCOPES,
  memoryFailure,
  memoryRows,
  type MemoryScope,
  protocolLabel,
  scopeLabel,
  taskStatus,
} from "./presentation"
import type { ValimartStore } from "./store"

export type ValimartTab =
  | "overview"
  | "models"
  | "memory"
  | "tasks"
  | "notices"
  | "share"
  | "usage"
  | "settings"
  | "endpoints"

const TABS: ReadonlyArray<{ readonly id: ValimartTab; readonly label: string; readonly hint: string }> = [
  { id: "overview", label: "概览", hint: "网关与员工状态" },
  { id: "models", label: "模型", hint: "公司模型目录" },
  { id: "memory", label: "记忆", hint: "KRouter 工作记忆" },
  { id: "tasks", label: "任务", hint: "禅道任务与操作" },
  { id: "notices", label: "通知", hint: "指派提醒" },
  { id: "share", label: "共享", hint: "共享技能 与 MCP" },
  { id: "usage", label: "用量", hint: "模型用量统计" },
  { id: "settings", label: "设置", hint: "网关地址与账号" },
  { id: "endpoints", label: "模型端点", hint: "管理个人直连模型" },
]

type Phase = "discovering" | "needs-origin" | "signed-out" | "ready" | "degraded"
type Tone = "info" | "success" | "warning" | "error" | "muted"

const PHASE_LABEL: Record<Phase, string> = {
  discovering: "正在发现公司网关",
  "needs-origin": "未配置公司网关",
  "signed-out": "未登录",
  ready: "已登录",
  degraded: "网关降级",
}

const ORIGIN_SOURCE_LABEL: Record<string, string> = {
  environment: "管理员环境变量",
  manual: "手动配置",
  default: "公司默认网关",
  local: "本机默认网关",
  discovery: "组播签名发现",
}

const HEALTH_LABEL: Record<string, string> = {
  ready: "网关正常",
  degraded: "网关降级",
  unknown: "网关待检测",
}

const healthTone = (health: string | undefined): Tone =>
  health === "ready" ? "success" : health === "degraded" ? "warning" : "muted"

const phaseTone = (phase: Phase): Tone =>
  phase === "ready" ? "success" : phase === "degraded" ? "warning" : phase === "discovering" ? "info" : "muted"

function toneColor(theme: ReturnType<typeof useTheme>, tone: Tone) {
  if (tone === "success") return theme.text.feedback.success.base
  if (tone === "warning") return theme.text.feedback.warning.base
  if (tone === "error") return theme.text.feedback.error.base
  if (tone === "info") return theme.text.feedback.info.base
  return theme.text.muted
}

function Badge(props: { label: string; tone?: Tone }) {
  const theme = useTheme()
  return (
    <text fg={toneColor(theme, props.tone ?? "muted")} wrapMode="none">
      ● {props.label}
    </text>
  )
}

function SectionHeader(props: { title: string; subtitle?: string }) {
  const theme = useTheme()
  return (
    <box flexDirection="column" flexShrink={0} gap={0}>
      <text fg={theme.text.base} attributes={TextAttributes.BOLD}>
        {props.title}
      </text>
      <Show when={props.subtitle}>
        <text fg={theme.text.muted} wrapMode="word">
          {props.subtitle}
        </text>
      </Show>
    </box>
  )
}

function EmptyState(props: { title: string; hint?: string }) {
  const theme = useTheme()
  return (
    <box
      flexDirection="column"
      alignItems="center"
      justifyContent="center"
      flexGrow={1}
      gap={1}
      paddingTop={2}
      paddingBottom={2}
    >
      <text fg={theme.text.muted}>{props.title}</text>
      <Show when={props.hint}>
        <text fg={theme.text.faint}>{props.hint}</text>
      </Show>
    </box>
  )
}

function ErrorState(props: { message: string }) {
  const theme = useTheme()
  return (
    <box
      flexShrink={0}
      border
      borderStyle="rounded"
      borderColor={theme.text.feedback.error.base}
      paddingLeft={1}
      paddingRight={1}
    >
      <text fg={theme.text.feedback.error.base} wrapMode="word">
        {props.message}
      </text>
    </box>
  )
}

function KeyHint(props: { key: string; label: string }) {
  const theme = useTheme()
  return (
    <text fg={theme.text.muted} wrapMode="none">
      <span style={{ fg: theme.text.action.primary.base, attributes: TextAttributes.BOLD }}>{props.key}</span>{" "}
      {props.label}
    </text>
  )
}

const formatNumber = (value: unknown) => {
  if (typeof value === "number") return Number.isFinite(value) ? value.toLocaleString("zh-CN") : "—"
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) {
    try {
      return BigInt(value).toLocaleString("zh-CN")
    } catch {
      return Number(value).toLocaleString("zh-CN")
    }
  }
  return value === undefined || value === null || value === "" ? "—" : String(value)
}

function manualGateway(store: ValimartStore) {
  const status = store.status()
  return (
    status &&
    status.originSource !== "environment" &&
    status.phase !== "discovering" &&
    (status.phase === "needs-origin" || status.gatewayReachable === false)
  )
}

async function loginFlow(context: Plugin.Context, store: ValimartStore) {
  if (!store.status()?.gatewayOrigin || manualGateway(store)) return configureFlow(context, store)
  const account = await context.ui.dialog.prompt({ title: "登录 Valimart 公司网关", placeholder: "员工账号" })
  if (account === undefined) return
  if (!account.trim()) {
    store.toast("请输入员工账号。", "warning", "登录公司网关")
    return
  }
  const password = await context.ui.dialog.prompt({
    title: "登录 Valimart 公司网关",
    placeholder: "密码",
    secure: true,
  })
  if (password === undefined) return
  const next = await store.run("登录公司网关", () => store.rpc.login({ account: account.trim(), password }))
  if (!next) return
  store.setStatus(next)
  if (!next.employee || (next.phase !== "ready" && next.phase !== "degraded")) {
    store.toast(next.lastError || "登录失败。", "error", "登录公司网关")
    return
  }
  if (next.lastError) store.toast(next.lastError, "warning", "已登录公司网关")
  else store.toast("已登录公司网关。", "success")
}

async function logoutFlow(context: Plugin.Context, store: ValimartStore) {
  const confirmed = await context.ui.dialog.confirm({
    title: "退出公司网关",
    message: "退出后将清除本机保存的员工会话，并移除公司模型与共享配置。",
  })
  if (!confirmed) return
  const next = await store.run("退出公司网关", () => store.rpc.logout({}), { success: "已退出公司网关。" })
  if (next) store.setStatus(next)
}

async function configureFlow(context: Plugin.Context, store: ValimartStore) {
  if (store.status()?.originSource === "environment") {
    store.toast("网关地址由管理员指定。如需更改，请联系管理员。", "info")
    return
  }
  if (!manualGateway(store)) return
  let draft = store.status()?.gatewayOrigin
  while (true) {
    const origin = await context.ui.dialog.prompt({
      title: "配置公司网关地址",
      placeholder: "https://gateway.example.com:8790",
      value: draft,
    })
    if (origin === undefined) return
    draft = origin.trim()
    const next = await store.run("验证并保存公司网关地址", () => store.rpc.configure({ origin: origin.trim() }))
    if (!next) continue
    if (!next.lastError && next.originSource === "manual" && next.gatewayOrigin) {
      store.setStatus(next)
      store.toast("公司网关地址已保存。", "success")
      return
    }
    store.toast(next.lastError || "网关地址未保存。", "error", "配置公司网关地址")
    if (next.originSource === "environment") return store.refresh()
  }
}

async function discoverFlow(store: ValimartStore) {
  const next = await store.run("重新发现公司网关", () => store.rpc.discover({}))
  if (next) store.setStatus(next)
}

function GatewayActions(props: { context: Plugin.Context; store: ValimartStore }) {
  const phase = () => props.store.status()?.phase ?? "discovering"
  return (
    <box flexDirection="row" flexWrap="wrap" columnGap={2} rowGap={0} flexShrink={0}>
      <Show when={phase() === "ready" || phase() === "degraded"}>
        <box onMouseUp={() => void logoutFlow(props.context, props.store)}>
          <KeyHint key="o" label="退出登录" />
        </box>
      </Show>
      <Show when={props.store.status()?.gatewayOrigin && phase() === "signed-out"}>
        <box onMouseUp={() => void loginFlow(props.context, props.store)}>
          <KeyHint key="l" label="登录公司网关" />
        </box>
      </Show>
      <Show when={manualGateway(props.store)}>
        <box onMouseUp={() => void configureFlow(props.context, props.store)}>
          <KeyHint key="g" label="配置网关地址" />
        </box>
      </Show>
      <box onMouseUp={() => void discoverFlow(props.store)}>
        <KeyHint key="d" label="重新发现" />
      </box>
      <box onMouseUp={() => void props.store.refresh()}>
        <KeyHint key="r" label="刷新状态" />
      </box>
    </box>
  )
}

function OverviewSection(props: { context: Plugin.Context; store: ValimartStore }) {
  const theme = useTheme()
  const status = () => props.store.status()
  props.context.keymap.layer(() => ({
    commands: [
      { bind: "l", title: "登录公司网关", run: () => void loginFlow(props.context, props.store) },
      { bind: "o", title: "退出公司网关", run: () => void logoutFlow(props.context, props.store) },
      ...(manualGateway(props.store)
        ? [{ bind: "g", title: "配置网关地址", run: () => void configureFlow(props.context, props.store) }]
        : []),
      { bind: "d", title: "重新发现公司网关", run: () => void discoverFlow(props.store) },
      { bind: "r", title: "刷新状态", run: () => void props.store.refresh() },
    ],
  }))

  return (
    <box flexDirection="column" flexGrow={1} gap={1} padding={1}>
      <SectionHeader title="公司工作台" subtitle="员工身份、公司网关与模型目录的统一入口。" />
      <Show
        when={status()}
        fallback={
          <box flexGrow={1} gap={1} flexDirection="column">
            <Show
              when={props.store.error()}
              fallback={<Spinner color={theme.text.muted}>正在读取公司网关状态…</Spinner>}
            >
              {(message) => <ErrorState message={message()} />}
            </Show>
            <GatewayActions context={props.context} store={props.store} />
          </box>
        }
      >
        {(current) => (
          <scrollbox flexGrow={1} contentOptions={{ minHeight: 0 }}>
            <box flexDirection="column" gap={1}>
              <box
                flexShrink={0}
                border
                borderStyle="rounded"
                borderColor={theme.border.base}
                title=" 员工身份 "
                titleColor={theme.text.muted}
                paddingLeft={2}
                paddingRight={2}
                paddingTop={1}
                paddingBottom={1}
                flexDirection="column"
                gap={1}
              >
                <box flexDirection="row" gap={2} flexWrap="wrap">
                  <Badge label={PHASE_LABEL[current().phase]} tone={phaseTone(current().phase)} />
                  <Badge
                    label={HEALTH_LABEL[current().gatewayHealth ?? "unknown"]}
                    tone={healthTone(current().gatewayHealth)}
                  />
                </box>
                <Show
                  when={current().employee}
                  fallback={
                    <text fg={theme.text.muted} wrapMode="word">
                      {current().phase === "needs-origin"
                        ? "尚未配置公司网关。按 g 填写网关地址，或按 d 重新发现。"
                        : "当前未登录。按 l 使用员工账号登录公司网关。"}
                    </text>
                  }
                >
                  {(employee) => (
                    <box flexDirection="column" gap={0}>
                      <text fg={theme.text.base} attributes={TextAttributes.BOLD}>
                        {employee().displayName}
                        <span style={{ fg: theme.text.muted }}>　{employee().employeeId}</span>
                      </text>
                      <text fg={theme.text.muted} wrapMode="word">
                        岗位：{employee().roleId}　可写范围：
                        {employee().writableScopes.map(scopeLabel).join("、") || "无"}
                      </text>
                      <text fg={theme.text.faint}>会话有效期至：{formatTime(current().expiresAt)}</text>
                    </box>
                  )}
                </Show>
              </box>

              <box
                flexShrink={0}
                border
                borderStyle="rounded"
                borderColor={theme.border.base}
                title=" 公司网关 "
                titleColor={theme.text.muted}
                paddingLeft={2}
                paddingRight={2}
                paddingTop={1}
                paddingBottom={1}
                flexDirection="column"
                gap={0}
              >
                <text fg={theme.text.base} wrapMode="word">
                  {current().gatewayOrigin ?? "未配置"}
                </text>
                <text fg={theme.text.muted}>来源：{ORIGIN_SOURCE_LABEL[current().originSource ?? ""] ?? "未确定"}</text>
              </box>

              <box flexDirection="row" gap={1} flexShrink={0} flexWrap="wrap">
                <box
                  flexGrow={1}
                  minWidth={16}
                  border
                  borderStyle="rounded"
                  borderColor={theme.border.base}
                  paddingLeft={2}
                  paddingRight={2}
                  paddingTop={1}
                  paddingBottom={1}
                  flexDirection="column"
                >
                  <text fg={theme.text.muted}>公司模型</text>
                  <text fg={theme.text.base} attributes={TextAttributes.BOLD}>
                    {current().modelCount} 个
                  </text>
                  <Show when={current().defaultModel}>
                    <text fg={theme.text.faint} wrapMode="none">
                      默认：{current().defaultModel}
                    </text>
                  </Show>
                </box>
                <box
                  flexGrow={1}
                  minWidth={16}
                  border
                  borderStyle="rounded"
                  borderColor={theme.border.base}
                  paddingLeft={2}
                  paddingRight={2}
                  paddingTop={1}
                  paddingBottom={1}
                  flexDirection="column"
                >
                  <text fg={theme.text.muted}>指派提醒</text>
                  <text fg={theme.text.base} attributes={TextAttributes.BOLD}>
                    {current().noticeCount} 条待处理
                  </text>
                </box>
              </box>

              <Show when={current().lastError || props.store.error()}>
                <ErrorState message={(current().lastError ?? props.store.error())!} />
              </Show>

              <GatewayActions context={props.context} store={props.store} />
            </box>
          </scrollbox>
        )}
      </Show>
    </box>
  )
}

type ModelEntry = {
  readonly id: string
  readonly name: string
  readonly protocol: string
  readonly protocols?: readonly string[]
  readonly supportsImage?: boolean
  readonly contextWindow?: number
  readonly maxOutputTokens?: number
  readonly reasoningLevels?: readonly string[]
}

type ModelView = {
  readonly models: readonly ModelEntry[]
  readonly default: string | null
  readonly health: string
}

function ModelsSection(props: { context: Plugin.Context; store: ValimartStore }) {
  const theme = useTheme()
  const [view, setView] = createSignal<ModelView>()
  const [loading, setLoading] = createSignal(false)
  const [failure, setFailure] = createSignal<string>()

  const load = async () => {
    setLoading(true)
    setFailure(undefined)
    const result = await props.store.run("刷新公司模型目录", () => props.store.rpc.models({}))
    setLoading(false)
    if (!result) {
      setFailure(props.store.error() ?? "无法读取模型目录。")
      return
    }
    if (!result.ok) {
      setFailure(result.message ?? `网关返回 ${result.status}。`)
      return
    }
    const data = result.data as ModelView | undefined
    if (!data || !Array.isArray(data.models)) {
      setFailure("网关返回了无法识别的模型目录。")
      return
    }
    setView(data)
  }

  onMount(() => void load())
  props.context.keymap.layer(() => ({
    commands: [{ bind: "r", title: "刷新模型目录", run: () => void load() }],
  }))

  return (
    <box flexDirection="column" flexGrow={1} gap={1} padding={1}>
      <box flexDirection="row" justifyContent="space-between" flexShrink={0}>
        <SectionHeader title="公司模型" subtitle="通过公司网关统一计费与鉴权，协议与上下文窗口来自网关目录。" />
        <KeyHint key="r" label="刷新" />
      </box>
      <Show when={loading()}>
        <Spinner color={theme.text.muted}>正在读取模型目录…</Spinner>
      </Show>
      <Show when={failure()}>{(message) => <ErrorState message={message()} />}</Show>
      <Show when={!loading() && view()}>
        {(current) => (
          <Show
            when={current().models.length > 0}
            fallback={<EmptyState title="暂无可用公司模型" hint="请联系管理员在网关管理台登记模型端点。" />}
          >
            <scrollbox flexGrow={1} contentOptions={{ minHeight: 0 }}>
              <box flexDirection="column" gap={1}>
                <For each={current().models}>
                  {(model) => (
                    <box
                      flexShrink={0}
                      border
                      borderStyle="rounded"
                      borderColor={theme.border.base}
                      paddingLeft={2}
                      paddingRight={2}
                      paddingTop={1}
                      paddingBottom={1}
                      flexDirection="column"
                      gap={0}
                    >
                      <box flexDirection="row" gap={1} flexWrap="wrap">
                        <text fg={theme.text.base} attributes={TextAttributes.BOLD}>
                          {model.name || model.id}
                        </text>
                        <Show when={current().default === model.id}>
                          <Badge label="默认" tone="info" />
                        </Show>
                        <Show when={model.supportsImage}>
                          <Badge label="支持图片" tone="success" />
                        </Show>
                        <Show when={model.protocol === "images"}>
                          <Badge label="图片生成" tone="info" />
                        </Show>
                      </box>
                      <text fg={theme.text.muted} wrapMode="none">
                        {model.id}
                      </text>
                      <text fg={theme.text.faint} wrapMode="word">
                        协议：
                        {[...new Set([model.protocol, ...(model.protocols ?? [])])].map(protocolLabel).join(" / ")}
                        {"　"}上下文：{model.contextWindow ? formatNumber(model.contextWindow) : "—"}
                        {"　"}最大输出：{model.maxOutputTokens ? formatNumber(model.maxOutputTokens) : "—"}
                        {model.reasoningLevels?.length
                          ? `　推理档位：${model.reasoningLevels.map(effortLabel).join(" / ")}`
                          : ""}
                      </text>
                    </box>
                  )}
                </For>
              </box>
            </scrollbox>
          </Show>
        )}
      </Show>
      <Show when={!loading() && !view() && !failure()}>
        <EmptyState title="尚未加载模型目录" hint="按 r 刷新。" />
      </Show>
    </box>
  )
}

function memoryLines(data: unknown): { title?: string; lines: string[] } {
  if (!data || typeof data !== "object") return { lines: [] }
  const value = data as Record<string, unknown>
  if (typeof value.overview === "string") return { title: "记忆概览", lines: value.overview.split(/\r?\n/) }
  if (typeof value.refused === "boolean") {
    if (value.refused) return { title: "召回结果", lines: ["没有找到与查询相关的记忆。"] }
    return {
      title: "召回结果",
      lines: [
        `范围：${scopeLabel(String(value.scope ?? "—"))}`,
        `来源：${String(value.page ?? "—")}`,
        ...(typeof value.how === "string" && value.how ? [`说明：${value.how}`] : []),
        ...(typeof value.confidence === "string" && value.confidence
          ? [`置信度：${confidenceLabel(value.confidence)}`]
          : []),
      ],
    }
  }
  return { lines: JSON.stringify(data, null, 2).split(/\r?\n/) }
}

function MemorySection(props: { context: Plugin.Context; store: ValimartStore }) {
  const theme = useTheme()
  const [scope, setScope] = createSignal<MemoryScope>("personal")
  const [lines, setLines] = createSignal<string[]>([])
  const [heading, setHeading] = createSignal("记忆概览")
  const [loading, setLoading] = createSignal(false)
  const [failure, setFailure] = createSignal<string>()
  const [statusRows, setStatusRows] = createSignal<Array<{ label: string; value: string }>>([])

  const loadStatus = async () => {
    try {
      const result = await props.store.rpc.memoryStatus({})
      if (result.ok) setStatusRows(memoryRows(result.data))
    } catch {
      // 自动记忆状态读取失败不影响手动记忆浏览。
    }
  }

  // 切换范围和重新检索可能交叠，只允许最近的请求更新当前区域。
  let querySequence = 0
  const load = async (query = "") => {
    const request = ++querySequence
    setLines([])
    setLoading(true)
    setFailure(undefined)
    const result = await props.store.run("读取工作记忆", () =>
      props.store.rpc.memory({ scope: scope(), ...(query ? { query } : {}) }),
    )
    if (request !== querySequence) return
    setLoading(false)
    if (!result) {
      setFailure(memoryFailure(props.store.error() ?? "无法读取工作记忆。"))
      return
    }
    if (!result.ok) {
      setFailure(memoryFailure(result.message ?? `网关返回 ${result.status}。`))
      return
    }
    const parsed = memoryLines(result.data)
    setHeading(parsed.title ?? "记忆概览")
    setLines(parsed.lines)
  }

  const search = async () => {
    const query = await props.context.ui.dialog.prompt({
      title: `检索${scopeLabel(scope())}`,
      placeholder: "输入要检索的问题或关键词",
    })
    if (query === undefined) return
    if (!query.trim()) {
      props.store.toast("请输入检索内容。", "warning", "检索工作记忆")
      return
    }
    await load(query.trim())
  }

  const writeNote = async () => {
    const text = await props.context.ui.dialog.prompt({
      title: `写入${scopeLabel(scope())}便笺`,
      placeholder: "1 至 500 个字符，写入前请确认内容",
    })
    if (text === undefined) return
    const trimmed = text.trim()
    if (!trimmed) {
      props.store.toast("便笺内容不能为空。", "warning", "写入记忆便笺")
      return
    }
    if ([...trimmed].length > 500) {
      props.store.toast("记忆便笺不能超过 500 个字符。", "warning", "写入记忆便笺")
      return
    }
    const result = await props.store.run(
      "写入记忆便笺",
      () => props.store.rpc.memoryNote({ scope: scope(), text: trimmed }),
      { success: "记忆便笺已写入。" },
    )
    if (result?.ok) await load()
    else if (result && !result.ok) props.store.toast(result.message ?? "写入失败。", "error", "写入记忆便笺")
  }

  const chooseScope = async () => {
    const next = await props.context.ui.dialog.select({
      title: "选择记忆范围",
      options: MEMORY_SCOPES.map((item) => ({
        title: item.label,
        value: item.value,
        description: item.description,
      })),
      current: scope(),
    })
    if (!next) return
    setScope(next)
    await load()
  }

  onMount(() => {
    void loadStatus()
    void load()
  })
  props.context.keymap.layer(() => ({
    commands: [
      { bind: "q", title: "检索工作记忆", run: () => void search() },
      { bind: "n", title: "写入记忆便笺", run: () => void writeNote() },
      { bind: "s", title: "切换记忆范围", run: () => void chooseScope() },
      { bind: "r", title: "刷新记忆概览", run: () => void load() },
    ],
  }))

  return (
    <box flexDirection="column" flexGrow={1} gap={1} padding={1}>
      <box flexDirection="row" justifyContent="space-between" flexShrink={0}>
        <SectionHeader title="KRouter 工作记忆" subtitle="个人、岗位与公司三级记忆；写入仅对拥有写权限的范围生效。" />
        <text fg={theme.text.muted}>范围：{scopeLabel(scope())}</text>
      </box>
      <Show when={statusRows().length > 0}>
        <box flexDirection="row" flexWrap="wrap" columnGap={2} flexShrink={0}>
          <For each={statusRows()}>
            {(row) => (
              <text fg={theme.text.muted} wrapMode="word">
                {row.label}：<span style={{ fg: theme.text.base }}>{row.value}</span>
              </text>
            )}
          </For>
        </box>
      </Show>
      <box flexDirection="row" flexWrap="wrap" columnGap={2} rowGap={0} flexShrink={0}>
        <KeyHint key="q" label="检索" />
        <KeyHint key="n" label="写便笺" />
        <KeyHint key="s" label="切换范围" />
        <KeyHint key="r" label="刷新概览" />
      </box>
      <Show when={loading()}>
        <Spinner color={theme.text.muted}>正在读取工作记忆…</Spinner>
      </Show>
      <Show when={failure()}>{(message) => <ErrorState message={message()} />}</Show>
      <Show when={!loading() && lines().length > 0}>
        <box
          flexGrow={1}
          border
          borderStyle="rounded"
          borderColor={theme.border.base}
          title={` ${heading()} `}
          titleColor={theme.text.muted}
          paddingLeft={2}
          paddingRight={2}
          paddingTop={1}
          paddingBottom={1}
        >
          <scrollbox flexGrow={1} contentOptions={{ minHeight: 0 }}>
            <box flexDirection="column">
              <For each={lines()}>
                {(line) => (
                  <text fg={theme.text.base} wrapMode="word">
                    {line || " "}
                  </text>
                )}
              </For>
            </box>
          </scrollbox>
        </box>
      </Show>
      <Show when={!loading() && lines().length === 0 && !failure()}>
        <EmptyState title="暂无记忆内容" hint="按 q 检索，或按 n 写入一条便笺。" />
      </Show>
    </box>
  )
}

type TaskListItem = { readonly id: number; readonly title: string; readonly status: string; readonly deadline: string }
type TaskListData =
  | {
      readonly kind: "list"
      readonly page: number
      readonly total: number
      readonly limit: number
      readonly hasNative: boolean
      readonly canBind: boolean
      readonly tasks: readonly TaskListItem[]
    }
  | { readonly kind: "disabled"; readonly connected: boolean }
  | { readonly kind: "binding"; readonly canBind: boolean; readonly message?: string }

type TaskField = {
  readonly name: string
  readonly label: string
  readonly type: string
  readonly value?: string | number
  readonly required?: boolean
  readonly options?: ReadonlyArray<{ readonly value: string | number; readonly label: string }>
  readonly maxLength?: number
  readonly min?: number
  readonly step?: number
  readonly rows?: number
}

type TaskForm = { readonly id: string; readonly label: string; readonly fields: readonly TaskField[] }
type TaskDetailData =
  | {
      readonly kind: "detail"
      readonly id: number
      readonly title: string
      readonly description: string
      readonly facts: ReadonlyArray<{ readonly label: string; readonly value: string }>
      readonly forms: readonly TaskForm[]
      readonly team: ReadonlyArray<{ readonly name: string; readonly consumed: string; readonly left: string }>
      readonly activity: ReadonlyArray<{ readonly action: string; readonly byline: string; readonly comment: string }>
      readonly hasNative: boolean
      readonly databaseMode?: boolean
    }
  | { readonly kind: "binding"; readonly canBind: boolean; readonly message?: string }

const fieldValue = (field: TaskField) => {
  const value = String(field.value ?? "")
  if (field.type !== "datetime-local" || !value) return value
  return value.replace("T", " ") + (value.length === 16 ? ":00" : "")
}

// 分段选择禅道服务器时间。仅用 UTC 计算当月天数，不把用户选中的时间转换为客户端时区。
async function pickTaskTime(context: Plugin.Context, field: TaskField, seed: string) {
  const units = ["年", "月", "日", "时", "分", "秒"]
  const parts = seed ? seed.split(/[- :]/).map(Number) : [new Date().getFullYear(), 1, 1, 0, 0, 0]
  for (const [index, unit] of units.entries()) {
    const start = index === 0 ? Math.min(2000, parts[0]) : index < 3 ? 1 : 0
    const end = [Math.max(2100, parts[0]), 12, new Date(Date.UTC(parts[0], parts[1], 0)).getUTCDate(), 23, 59, 59][
      index
    ]
    const next = await context.ui.dialog.select({
      title: field.label + " · " + unit,
      current: String(Math.min(parts[index], end)),
      options: Array.from({ length: end - start + 1 }, (_, i) => ({
        title: String(start + i).padStart(2, "0") + unit,
        value: String(start + i),
      })),
    })
    if (next === undefined) return
    parts[index] = Number(next)
  }
  const text = parts.map((n) => String(n).padStart(2, "0"))
  return text.slice(0, 3).join("-") + " " + text.slice(3).join(":")
}

function TaskFormDialog(props: {
  context: Plugin.Context
  store: ValimartStore
  taskID: number
  form: TaskForm
  onDone: (assignedTo?: string) => void
}) {
  const theme = useTheme()
  const [values, setValues] = createSignal<Record<string, string>>(
    Object.fromEntries(props.form.fields.map((field) => [field.name, fieldValue(field)])),
  )
  const [selected, setSelected] = createSignal(0)
  const [error, setError] = createSignal<string>()
  const [submitting, setSubmitting] = createSignal(false)
  const visible = () => props.form.fields.filter((field) => field.type !== "hidden")

  const edit = async (field: TaskField) => {
    if (field.type === "datetime-local") {
      const source = values()
      const next = await pickTaskTime(
        props.context,
        field,
        source[field.name] || source.finishedDate || source.realStarted || "",
      )
      if (next !== undefined) setValues((previous) => ({ ...previous, [field.name]: next }))
      return
    }
    if (field.type === "select" && field.options?.length) {
      const next = await props.context.ui.dialog.select({
        title: field.label || field.name,
        options: field.options.map((option) => ({ title: option.label, value: String(option.value) })),
        current: values()[field.name],
      })
      if (next !== undefined) setValues((previous) => ({ ...previous, [field.name]: next }))
      return
    }
    if (field.type === "checkbox") {
      const confirmed = await props.context.ui.dialog.confirm({
        title: field.label || field.name,
        message: field.label,
      })
      setValues((previous) => ({ ...previous, [field.name]: confirmed ? "1" : "" }))
      return
    }
    const next = await props.context.ui.dialog.prompt({
      title: field.label || field.name,
      placeholder: field.type === "number" ? "请输入数字" : field.label || field.name,
      value: values()[field.name] ?? "",
    })
    if (next === undefined) return
    setValues((previous) => ({ ...previous, [field.name]: next }))
  }

  const submit = async () => {
    if (submitting()) return
    const fields: Record<string, string | number> = {}
    for (const field of props.form.fields) {
      const raw = values()[field.name] ?? ""
      if (field.type === "hidden") {
        if (typeof field.value === "number") fields[field.name] = field.value
        else if (raw !== "") fields[field.name] = raw
        continue
      }
      if (field.type === "checkbox") {
        if (field.required && raw !== "1") {
          setError(`请先确认：${field.label}`)
          return
        }
        if (raw === "1") fields[field.name] = "1"
        continue
      }
      if (field.required && !raw.trim()) {
        setError(`请填写：${field.label || field.name}`)
        return
      }
      if (!raw.trim()) continue
      if (field.type === "number") {
        const numeric = Number(raw)
        if (!Number.isFinite(numeric)) {
          setError(`${field.label || field.name} 必须是数字。`)
          return
        }
        if (field.min !== undefined && numeric < field.min) {
          setError(`${field.label || field.name} 不能小于 ${field.min}。`)
          return
        }
        fields[field.name] = numeric
        continue
      }
      if (field.maxLength !== undefined && [...raw].length > field.maxLength) {
        setError(`${field.label || field.name} 不能超过 ${field.maxLength} 个字符。`)
        return
      }
      fields[field.name] = raw
    }
    setError(undefined)
    if (props.form.id === "finish" && values().realStarted > values().finishedDate) {
      setError("完成时间不能早于实际开始时间。")
      return
    }
    setSubmitting(true)
    const result = await props.store.run(props.form.label, () =>
      props.store.rpc.taskAction({ id: props.taskID, action: props.form.id, fields }),
    )
    setSubmitting(false)
    if (!result) {
      setError(props.store.error() ?? "操作失败。")
      return
    }
    if (!result.ok) {
      setError(result.message ?? `网关返回 ${result.status}。`)
      return
    }
    const receipt = result.data as { kind?: string; status?: string; assignedTo?: string } | undefined
    if (receipt?.kind !== "saved") {
      setError("未确认操作结果，请刷新核实，勿重复提交。")
      return
    }
    const assignedTo = props.form.id === "finish" && receipt.status === "done" ? receipt.assignedTo : undefined
    props.store.toast(
      assignedTo ? `任务已完成并指派给测试人员 ${assignedTo}。` : "禅道已确认操作。",
      "success",
      "禅道任务",
    )
    props.context.ui.dialog.clear()
    props.onDone(assignedTo)
  }

  props.context.keymap.layer(() => ({
    mode: "modal",
    commands: [
      {
        bind: "up",
        title: "上一个字段",
        run: () => setSelected((index) => Math.max(0, index - 1)),
      },
      {
        bind: "down",
        title: "下一个字段",
        run: () => setSelected((index) => Math.min(Math.max(0, visible().length - 1), index + 1)),
      },
      {
        bind: "e",
        title: "编辑字段",
        run: () => {
          const field = visible()[selected()]
          if (field) void edit(field)
        },
      },
      { bind: "escape", title: "取消", run: () => props.context.ui.dialog.clear() },
      { bind: "return", title: "提交", run: () => void submit() },
    ],
  }))

  return (
    <box
      flexDirection="column"
      width={72}
      maxWidth="100%"
      backgroundColor={theme.background.raised.base}
      border
      borderStyle="rounded"
      borderColor={theme.border.base}
      paddingLeft={2}
      paddingRight={2}
      paddingTop={1}
      paddingBottom={1}
      gap={1}
    >
      <text fg={theme.text.base} attributes={TextAttributes.BOLD}>
        {props.form.label}
      </text>
      <text fg={theme.text.muted} wrapMode="word">
        任务 #{props.taskID} · 使用上下键选择字段，按 e 编辑，按 Enter 提交，按 Esc 取消。
      </text>
      <box flexDirection="column" flexShrink={0}>
        <For each={visible()}>
          {(field, index) => (
            <box
              flexDirection="row"
              justifyContent="space-between"
              gap={2}
              paddingLeft={1}
              paddingRight={1}
              backgroundColor={
                selected() === index() ? theme.background.action.primary.focused : theme.background.raised.base
              }
              onMouseUp={() => {
                setSelected(index())
                void edit(field)
              }}
            >
              <text fg={selected() === index() ? theme.text.action.primary.focused : theme.text.base} wrapMode="none">
                {selected() === index() ? "› " : "  "}
                {field.label || field.name}
                {field.required ? " *" : ""}
              </text>
              <text fg={selected() === index() ? theme.text.action.primary.focused : theme.text.muted} wrapMode="none">
                {field.type === "checkbox"
                  ? values()[field.name] === "1"
                    ? "已确认"
                    : "未确认"
                  : values()[field.name] || "（未填写）"}
              </text>
            </box>
          )}
        </For>
      </box>
      <Show when={error()}>{(message) => <ErrorState message={message()} />}</Show>
      <Show when={submitting()}>
        <Spinner color={theme.text.muted}>正在提交到禅道…</Spinner>
      </Show>
      <box flexDirection="row" columnGap={2} flexShrink={0}>
        <KeyHint key="↑↓" label="选择字段" />
        <KeyHint key="e" label="编辑" />
        <KeyHint key="Enter" label="提交" />
        <KeyHint key="Esc" label="取消" />
      </box>
    </box>
  )
}

function TasksSection(props: { context: Plugin.Context; store: ValimartStore }) {
  const theme = useTheme()
  const [list, setList] = createSignal<TaskListData>()
  const [detail, setDetail] = createSignal<TaskDetailData>()
  const [selected, setSelected] = createSignal(0)
  const [loading, setLoading] = createSignal(false)
  const [failure, setFailure] = createSignal<string>()
  const [page, setPage] = createSignal(1)

  const tasks = () => {
    const current = list()
    return current?.kind === "list" ? current.tasks : []
  }

  const loadList = async (nextPage = page()) => {
    setLoading(true)
    setFailure(undefined)
    const result = await props.store.run("读取禅道任务", () => props.store.rpc.tasks({ page: nextPage }))
    setLoading(false)
    if (!result) {
      setFailure(props.store.error() ?? "无法读取禅道任务。")
      return
    }
    if (!result.ok) {
      setFailure(result.message ?? `网关返回 ${result.status}。`)
      return
    }
    const data = result.data as TaskListData | undefined
    if (!data || typeof data !== "object" || !("kind" in data)) {
      setFailure("网关返回了无法识别的任务列表。")
      return
    }
    setList(data)
    setPage(nextPage)
    setSelected(0)
  }

  const openDetail = async (id: number) => {
    setLoading(true)
    setFailure(undefined)
    const result = await props.store.run("读取禅道任务详情", () => props.store.rpc.task({ id }))
    setLoading(false)
    if (!result) {
      setFailure(props.store.error() ?? "无法读取任务详情。")
      return
    }
    if (!result.ok) {
      setFailure(result.message ?? `网关返回 ${result.status}。`)
      return
    }
    const data = result.data as TaskDetailData | undefined
    if (!data || typeof data !== "object" || !("kind" in data)) {
      setFailure("网关返回了无法识别的任务详情。")
      return
    }
    setDetail(data)
  }

  const chooseAction = async (current: Extract<TaskDetailData, { kind: "detail" }>) => {
    if (current.forms.length === 0) {
      props.store.toast("当前没有可用操作。", "info", "禅道任务")
      return
    }
    const action = await props.context.ui.dialog.select({
      title: `任务 #${current.id} · 选择操作`,
      options: current.forms.map((form) => ({ title: form.label, value: form.id })),
    })
    const form = current.forms.find((item) => item.id === action)
    if (!form) return
    props.context.ui.dialog.show(() => (
      <TaskFormDialog
        context={props.context}
        store={props.store}
        taskID={current.id}
        form={form}
        onDone={(assignedTo) => {
          if (!assignedTo) return void openDetail(current.id)
          setDetail(undefined)
          void loadList()
        }}
      />
    ))
  }

  const bindAccount = async () => {
    const account = await props.context.ui.dialog.prompt({ title: "绑定禅道账号", placeholder: "禅道账号" })
    if (account === undefined) return
    const password = await props.context.ui.dialog.prompt({
      title: "绑定禅道账号",
      placeholder: "禅道密码",
      secure: true,
    })
    if (password === undefined) return
    const result = await props.store.run(
      "绑定禅道账号",
      () => props.store.rpc.taskBind({ account: account.trim(), password: password }),
      { success: "禅道账号已绑定。" },
    )
    if (result?.ok) await loadList(1)
    else if (result && !result.ok) props.store.toast(result.message ?? "绑定失败。", "error", "绑定禅道账号")
  }

  const openNative = async (id?: number) => {
    const result = await props.store.run("获取禅道原页地址", () =>
      props.store.rpc.taskNative(id === undefined ? {} : { id }),
    )
    if (!result?.ok) {
      if (result) props.store.toast(result.message ?? "无法获取禅道原页地址。", "error", "禅道任务")
      return
    }
    const url = (result.data as { url?: unknown } | undefined)?.url
    if (typeof url !== "string") {
      props.store.toast("网关没有返回禅道原页地址。", "warning", "禅道任务")
      return
    }
    await props.context.ui.dialog.alert({ title: "禅道原页地址", message: url })
  }

  onMount(() => void loadList(1))
  props.context.keymap.layer(() => ({
    commands: detail()
      ? [
          { bind: "escape", title: "返回任务列表", run: () => setDetail(undefined) },
          {
            bind: "a",
            title: "执行任务操作",
            run: () => {
              const current = detail()
              if (current?.kind === "detail") void chooseAction(current)
            },
          },
          {
            bind: "r",
            title: "刷新任务详情",
            run: () => {
              const current = detail()
              if (current?.kind === "detail") void openDetail(current.id)
            },
          },
          {
            bind: "o",
            title: "打开禅道原页",
            run: () => {
              const current = detail()
              if (current?.kind === "detail") void openNative(current.id)
            },
          },
          { bind: "b", title: "绑定禅道账号", run: () => void bindAccount() },
        ]
      : [
          { bind: "up", title: "上一个任务", run: () => setSelected((index) => Math.max(0, index - 1)) },
          {
            bind: "down",
            title: "下一个任务",
            run: () => setSelected((index) => Math.min(Math.max(0, tasks().length - 1), index + 1)),
          },
          {
            bind: "return",
            title: "打开任务详情",
            run: () => {
              const task = tasks()[selected()]
              if (task) void openDetail(task.id)
            },
          },
          {
            bind: "n",
            title: "下一页任务",
            run: () => {
              const current = list()
              if (current?.kind === "list" && current.page * current.limit < current.total)
                void loadList(current.page + 1)
            },
          },
          {
            bind: "p",
            title: "上一页任务",
            run: () => {
              const current = list()
              if (current?.kind === "list" && current.page > 1) void loadList(current.page - 1)
            },
          },
          { bind: "r", title: "刷新任务列表", run: () => void loadList() },
          { bind: "b", title: "绑定禅道账号", run: () => void bindAccount() },
          { bind: "o", title: "打开禅道任务列表原页", run: () => void openNative() },
        ],
  }))

  return (
    <box flexDirection="column" flexGrow={1} gap={1} padding={1}>
      <SectionHeader title="禅道任务" subtitle="我的任务列表、详情与可执行操作；写操作由禅道确认且不会自动重试。" />
      <Show when={loading()}>
        <Spinner color={theme.text.muted}>正在读取禅道任务…</Spinner>
      </Show>
      <Show when={failure()}>{(message) => <ErrorState message={message()} />}</Show>
      <Show when={detail()}>
        {(current) => (
          <Switch>
            <Match when={current().kind === "binding" && current()}>
              {(binding) => (
                <box flexDirection="column" gap={1}>
                  <ErrorState
                    message={
                      (binding() as Extract<TaskDetailData, { kind: "binding" }>).message ?? "请先绑定禅道账号。"
                    }
                  />
                  <Show when={(binding() as Extract<TaskDetailData, { kind: "binding" }>).canBind}>
                    <KeyHint key="b" label="绑定禅道账号" />
                  </Show>
                  <KeyHint key="Esc" label="返回任务列表" />
                </box>
              )}
            </Match>
            <Match when={current().kind === "detail" && current()}>
              {(value) => {
                const task = () => value() as Extract<TaskDetailData, { kind: "detail" }>
                return (
                  <box flexDirection="column" flexGrow={1} gap={1}>
                    <box flexDirection="row" justifyContent="space-between" flexShrink={0}>
                      <text fg={theme.text.base} attributes={TextAttributes.BOLD} wrapMode="word">
                        #{task().id} {task().title}
                      </text>
                      <text fg={theme.text.muted}>Esc 返回列表</text>
                    </box>
                    <scrollbox flexGrow={1} contentOptions={{ minHeight: 0 }}>
                      <box flexDirection="column" gap={1}>
                        <box flexDirection="row" flexWrap="wrap" columnGap={3} rowGap={0}>
                          <For each={task().facts.filter((fact) => fact.value !== "—")}>
                            {(fact) => (
                              <text fg={theme.text.muted} wrapMode="none">
                                {fact.label}：<span style={{ fg: theme.text.base }}>{fact.value}</span>
                              </text>
                            )}
                          </For>
                        </box>
                        <Show when={task().description}>
                          <box
                            border
                            borderStyle="rounded"
                            borderColor={theme.border.base}
                            title=" 任务描述 "
                            titleColor={theme.text.muted}
                            paddingLeft={2}
                            paddingRight={2}
                            paddingTop={1}
                            paddingBottom={1}
                          >
                            <text fg={theme.text.base} wrapMode="word">
                              {task().description}
                            </text>
                          </box>
                        </Show>
                        <box flexDirection="row" flexWrap="wrap" columnGap={2} flexShrink={0}>
                          <KeyHint key="a" label="执行操作" />
                          <KeyHint key="r" label="刷新" />
                          <Show when={task().hasNative}>
                            <KeyHint key="o" label="禅道原页" />
                          </Show>
                          <KeyHint key="b" label="更换绑定" />
                        </box>
                        <Show when={task().forms.length > 0}>
                          <box flexDirection="column" gap={0}>
                            <text fg={theme.text.muted}>可用操作：</text>
                            <For each={task().forms}>
                              {(form) => (
                                <box onMouseUp={() => void chooseAction(task())} flexDirection="row" gap={1}>
                                  <text fg={theme.text.action.primary.base}>› {form.label}</text>
                                  <text fg={theme.text.faint}>
                                    {form.fields.filter((field) => field.type !== "hidden").length} 个字段
                                  </text>
                                </box>
                              )}
                            </For>
                          </box>
                        </Show>
                        <Show when={task().team.length > 0}>
                          <box flexDirection="column">
                            <text fg={theme.text.muted}>团队工时</text>
                            <For each={task().team}>
                              {(member) => (
                                <text fg={theme.text.base}>
                                  {member.name} · 已用 {member.consumed} 小时 · 剩余 {member.left} 小时
                                </text>
                              )}
                            </For>
                          </box>
                        </Show>
                        <Show when={task().activity.length > 0}>
                          <box flexDirection="column">
                            <text fg={theme.text.muted}>最近动态</text>
                            <For each={task().activity}>
                              {(item) => (
                                <box flexDirection="column">
                                  <text fg={theme.text.base}>
                                    {item.action}
                                    <span style={{ fg: theme.text.faint }}>　{item.byline}</span>
                                  </text>
                                  <Show when={item.comment}>
                                    <text fg={theme.text.muted} wrapMode="word">
                                      {item.comment}
                                    </text>
                                  </Show>
                                </box>
                              )}
                            </For>
                          </box>
                        </Show>
                      </box>
                    </scrollbox>
                  </box>
                )
              }}
            </Match>
          </Switch>
        )}
      </Show>
      <Show when={!detail() && !loading()}>
        <Switch>
          <Match when={list()?.kind === "disabled"}>
            {(_) => {
              const data = () => list() as Extract<TaskListData, { kind: "disabled" }>
              return (
                <EmptyState
                  title="禅道任务渠道当前未启用"
                  hint={
                    data().connected
                      ? "请联系管理员在公司盘「网关设置」中开启禅道渠道。"
                      : "请联系管理员在管理台配置禅道接入。"
                  }
                />
              )
            }}
          </Match>
          <Match when={list()?.kind === "binding"}>
            {(_) => {
              const data = () => list() as Extract<TaskListData, { kind: "binding" }>
              return (
                <box flexDirection="column" gap={1} flexShrink={0}>
                  <ErrorState message={data().message ?? "请先绑定禅道账号后再查看任务。"} />
                  <Show when={data().canBind}>
                    <KeyHint key="b" label="绑定禅道账号" />
                  </Show>
                </box>
              )
            }}
          </Match>
          <Match when={list()?.kind === "list"}>
            {(_) => {
              const data = () => list() as Extract<TaskListData, { kind: "list" }>
              return (
                <box flexDirection="column" flexGrow={1} gap={1}>
                  <box flexDirection="row" justifyContent="space-between" flexShrink={0}>
                    <text fg={theme.text.muted}>
                      第 {data().page} 页 · 共 {data().total} 项
                    </text>
                    <box flexDirection="row" columnGap={2}>
                      <KeyHint key="↑↓" label="选择" />
                      <KeyHint key="Enter" label="详情" />
                      <KeyHint key="n/p" label="翻页" />
                      <KeyHint key="r" label="刷新" />
                      <Show when={data().hasNative}>
                        <KeyHint key="o" label="原页" />
                      </Show>
                      <Show when={data().canBind}>
                        <KeyHint key="b" label="绑定" />
                      </Show>
                    </box>
                  </box>
                  <Show
                    when={data().tasks.length > 0}
                    fallback={<EmptyState title="本页没有任务" hint="按 r 刷新，或按 p 查看上一页。" />}
                  >
                    <scrollbox flexGrow={1} contentOptions={{ minHeight: 0 }}>
                      <box flexDirection="column" gap={0}>
                        <For each={data().tasks}>
                          {(task, index) => (
                            <box
                              flexDirection="row"
                              justifyContent="space-between"
                              gap={2}
                              paddingLeft={1}
                              paddingRight={1}
                              backgroundColor={
                                selected() === index() ? theme.background.action.primary.focused : theme.background.base
                              }
                              onMouseUp={() => {
                                setSelected(index())
                                void openDetail(task.id)
                              }}
                            >
                              <text
                                fg={selected() === index() ? theme.text.action.primary.focused : theme.text.base}
                                wrapMode="none"
                              >
                                {selected() === index() ? "› " : "  "}#{task.id} {task.title}
                              </text>
                              <text
                                fg={selected() === index() ? theme.text.action.primary.focused : theme.text.muted}
                                wrapMode="none"
                              >
                                {taskStatus(task.status)}
                                {task.deadline ? ` · 截止 ${task.deadline}` : ""}
                              </text>
                            </box>
                          )}
                        </For>
                      </box>
                    </scrollbox>
                  </Show>
                </box>
              )
            }}
          </Match>
        </Switch>
      </Show>
      <Show when={!detail() && !loading() && !list()}>
        <EmptyState title="尚未加载禅道任务" hint="按 r 刷新。" />
      </Show>
    </box>
  )
}

function NoticesSection(props: { context: Plugin.Context; store: ValimartStore }) {
  const theme = useTheme()
  const [items, setItems] = createSignal<readonly { id: number; taskId?: number; title?: string }[]>([])
  const [selected, setSelected] = createSignal(0)
  const [loading, setLoading] = createSignal(false)
  const [failure, setFailure] = createSignal<string>()

  const load = async () => {
    setLoading(true)
    setFailure(undefined)
    const result = await props.store.run("刷新指派提醒", () => props.store.rpc.notices({}))
    setLoading(false)
    if (!result) {
      setFailure(props.store.error() ?? "无法读取指派提醒。")
      return
    }
    if (!result.ok) {
      setFailure(result.message ?? `网关返回 ${result.status}。`)
      return
    }
    const data = result.data as { items?: readonly { id: number; taskId?: number; title?: string }[] } | undefined
    const next = Array.isArray(data?.items) ? data.items : []
    setItems(next)
    setSelected((index) => Math.min(index, Math.max(0, next.length - 1)))
  }

  const ack = async (id: number) => {
    const result = await props.store.run("确认指派提醒", () => props.store.rpc.noticeAck({ id }), {
      success: "已确认该指派提醒。",
    })
    if (result?.ok) await load()
    else if (result && !result.ok) props.store.toast(result.message ?? "确认失败。", "error", "指派提醒")
  }

  onMount(() => void load())
  props.context.keymap.layer(() => ({
    commands: [
      { bind: "up", title: "上一条提醒", run: () => setSelected((index) => Math.max(0, index - 1)) },
      {
        bind: "down",
        title: "下一条提醒",
        run: () => setSelected((index) => Math.min(Math.max(0, items().length - 1), index + 1)),
      },
      {
        bind: "a",
        title: "确认提醒",
        run: () => {
          const item = items()[selected()]
          if (item) void ack(item.id)
        },
      },
      { bind: "r", title: "刷新提醒", run: () => void load() },
    ],
  }))

  return (
    <box flexDirection="column" flexGrow={1} gap={1} padding={1}>
      <SectionHeader title="指派提醒" subtitle="禅道指派给当前员工的任务提醒；确认后不再重复出现。" />
      <box flexDirection="row" columnGap={2} flexShrink={0}>
        <KeyHint key="↑↓" label="选择" />
        <KeyHint key="a" label="确认提醒" />
        <KeyHint key="r" label="刷新" />
      </box>
      <Show when={loading()}>
        <Spinner color={theme.text.muted}>正在读取指派提醒…</Spinner>
      </Show>
      <Show when={failure()}>{(message) => <ErrorState message={message()} />}</Show>
      <Show when={!loading() && !failure()}>
        <Show
          when={items().length > 0}
          fallback={<EmptyState title="暂无指派提醒" hint="新的禅道指派会在这里出现。" />}
        >
          <scrollbox flexGrow={1} contentOptions={{ minHeight: 0 }}>
            <box flexDirection="column">
              <For each={items()}>
                {(item, index) => (
                  <box
                    flexDirection="row"
                    justifyContent="space-between"
                    gap={2}
                    paddingLeft={1}
                    paddingRight={1}
                    backgroundColor={
                      selected() === index() ? theme.background.action.primary.focused : theme.background.base
                    }
                    onMouseUp={() => setSelected(index())}
                  >
                    <text
                      fg={selected() === index() ? theme.text.action.primary.focused : theme.text.base}
                      wrapMode="word"
                    >
                      {selected() === index() ? "› " : "  "}
                      {item.title ?? `任务 #${item.taskId ?? item.id}`}
                    </text>
                    <text
                      fg={selected() === index() ? theme.text.action.primary.focused : theme.text.muted}
                      wrapMode="none"
                    >
                      {item.taskId ? `任务 #${item.taskId}` : `提醒 #${item.id}`}
                    </text>
                  </box>
                )}
              </For>
            </box>
          </scrollbox>
        </Show>
      </Show>
    </box>
  )
}

type ShareView = {
  readonly mcpServers?: ReadonlyArray<{ readonly name: string; readonly type: string; readonly url: string }>
  readonly skills?: ReadonlyArray<{ readonly name: string; readonly content: string }>
}

function ShareSection(props: { context: Plugin.Context; store: ValimartStore }) {
  const theme = useTheme()
  const [view, setView] = createSignal<ShareView>()
  const [selected, setSelected] = createSignal(0)
  const [loading, setLoading] = createSignal(false)
  const [failure, setFailure] = createSignal<string>()

  const load = async () => {
    setLoading(true)
    setFailure(undefined)
    const result = await props.store.run("读取共享配置", () => props.store.rpc.shareConfig({}))
    setLoading(false)
    if (!result) {
      setFailure(props.store.error() ?? "无法读取共享配置。")
      return
    }
    if (!result.ok) {
      setFailure(result.message ?? `网关返回 ${result.status}。`)
      return
    }
    const data = result.data as ShareView | undefined
    setView(data && typeof data === "object" ? data : { mcpServers: [], skills: [] })
    setSelected(0)
  }

  onMount(() => void load())
  props.context.keymap.layer(() => ({
    commands: [
      {
        bind: "up",
        title: "上一个共享技能",
        run: () => {
          setSelected((index) => Math.max(0, index - 1))
        },
      },
      {
        bind: "down",
        title: "下一个共享技能",
        run: () => {
          setSelected((index) => Math.min(Math.max(0, (view()?.skills?.length ?? 0) - 1), index + 1))
        },
      },
      { bind: "r", title: "刷新共享配置", run: () => void load() },
    ],
  }))

  const skills = () => view()?.skills ?? []
  const mcpServers = () => view()?.mcpServers ?? []

  return (
    <box flexDirection="column" flexGrow={1} gap={1} padding={1}>
      <SectionHeader
        title="公司共享配置"
        subtitle="网关下发的共享技能 与 MCP 会投影到当前 Valimart 会话。本地同名配置优先。"
      />
      <Show when={loading()}>
        <Spinner color={theme.text.muted}>正在读取共享配置…</Spinner>
      </Show>
      <Show when={failure()}>{(message) => <ErrorState message={message()} />}</Show>
      <Show when={!loading() && view()}>
        <box flexDirection="column" flexGrow={1} gap={1}>
          <box flexShrink={0} flexDirection="column" gap={0}>
            <text fg={theme.text.muted}>共享 MCP（{mcpServers().length}）</text>
            <Show when={mcpServers().length > 0} fallback={<text fg={theme.text.faint}>暂无共享 MCP 服务。</text>}>
              <For each={mcpServers()}>
                {(server) => (
                  <text fg={theme.text.base} wrapMode="word">
                    • {server.name}
                    <span style={{ fg: theme.text.muted }}>
                      　{server.type}　{server.url}
                    </span>
                  </text>
                )}
              </For>
            </Show>
          </box>
          <box flexShrink={0} flexDirection="row" columnGap={2}>
            <text fg={theme.text.muted}>共享技能（{skills().length}）</text>
            <KeyHint key="↑↓" label="选择" />
            <KeyHint key="r" label="刷新" />
          </box>
          <Show
            when={skills().length > 0}
            fallback={<EmptyState title="暂无共享技能" hint="管理员在网关管理台登记后会显示在这里。" />}
          >
            <box flexGrow={1} flexDirection="row" gap={1} minHeight={0}>
              <box
                width={24}
                flexShrink={0}
                border
                borderStyle="rounded"
                borderColor={theme.border.base}
                paddingLeft={1}
                paddingRight={1}
              >
                <scrollbox flexGrow={1} contentOptions={{ minHeight: 0 }}>
                  <box flexDirection="column">
                    <For each={skills()}>
                      {(skill, index) => (
                        <box
                          onMouseUp={() => setSelected(index())}
                          backgroundColor={selected() === index() ? theme.background.action.primary.focused : undefined}
                        >
                          <text
                            fg={selected() === index() ? theme.text.action.primary.focused : theme.text.base}
                            wrapMode="none"
                          >
                            {selected() === index() ? "› " : "  "}
                            {skill.name}
                          </text>
                        </box>
                      )}
                    </For>
                  </box>
                </scrollbox>
              </box>
              <box
                flexGrow={1}
                border
                borderStyle="rounded"
                borderColor={theme.border.base}
                title={` ${skills()[selected()]?.name ?? "预览"} `}
                titleColor={theme.text.muted}
                paddingLeft={2}
                paddingRight={2}
                paddingTop={1}
                paddingBottom={1}
              >
                <scrollbox flexGrow={1} contentOptions={{ minHeight: 0 }}>
                  <box flexDirection="column">
                    <For each={(skills()[selected()]?.content ?? "").split(/\r?\n/)}>
                      {(line) => (
                        <text fg={theme.text.base} wrapMode="word">
                          {line || " "}
                        </text>
                      )}
                    </For>
                  </box>
                </scrollbox>
              </box>
            </box>
          </Show>
        </box>
      </Show>
    </box>
  )
}

type UsageRange = "7d" | "30d" | "all"
const USAGE_RANGES: ReadonlyArray<{ value: UsageRange; label: string }> = [
  { value: "7d", label: "近 7 天" },
  { value: "30d", label: "近 30 天" },
  { value: "all", label: "全部历史" },
]

type UsageTotals = Record<string, unknown>
type UsageData =
  | {
      readonly state: "ready"
      readonly range: string
      readonly totals?: UsageTotals
      readonly byModel?: ReadonlyArray<UsageTotals>
      readonly allTime?: UsageTotals
    }
  | { readonly state: "unavailable"; readonly reason?: "unsupported" }

// 账本用零初始化计数，是否收到上游回执由对应的请求次数决定。
const usageValue = (totals: UsageTotals, key: string) => {
  if ((key === "inputTokens" || key === "outputTokens") && String(totals.usageRequestCount) === "0") return "—"
  if (key.startsWith("cache") && String(totals.cacheUsageRequestCount) === "0") return "—"
  return formatNumber(totals[key])
}

const usageRows = (totals: UsageTotals | undefined): Array<{ label: string; value: string }> => {
  if (!totals) return []
  const pick = (keys: readonly string[], label: string) => {
    const key = keys.find((name) => totals[name] !== undefined)
    return key ? { label, value: usageValue(totals, key) } : undefined
  }
  return [
    pick(["requestCount"], "请求次数"),
    pick(["successCount"], "成功"),
    pick(["failureCount"], "失败"),
    pick(["cancelledCount"], "取消"),
    pick(["usageRequestCount"], "Token 回执"),
    pick(["inputTokens"], "输入 Tokens"),
    pick(["outputTokens"], "输出 Tokens"),
    pick(["cacheReadInputTokens"], "缓存读取"),
    pick(["cacheCreationInputTokens"], "缓存写入"),
    pick(["durationMs"], "总耗时（毫秒）"),
  ].filter((row): row is { label: string; value: string } => row !== undefined)
}

function UsageSection(props: { context: Plugin.Context; store: ValimartStore }) {
  const theme = useTheme()
  const [range, setRange] = createSignal<UsageRange>("30d")
  const [data, setData] = createSignal<UsageData>()
  const [loading, setLoading] = createSignal(false)
  const [failure, setFailure] = createSignal<string>()

  let request = 0
  onCleanup(() => request++)
  const load = async (next = range()) => {
    const current = ++request
    setLoading(true)
    setData(undefined)
    setFailure(undefined)
    setRange(next)
    try {
      const result = await props.store.rpc.usage({ range: next })
      if (current !== request) return
      if (!result.ok) {
        setFailure(result.message ?? `网关返回 ${result.status}。`)
        return
      }
      const value = result.data as UsageData | undefined
      if (value?.state === "ready" && value.range !== next) {
        setFailure("网关返回的统计范围不匹配，请刷新。")
        return
      }
      setData(value ?? { state: "unavailable" })
    } catch (cause) {
      if (current === request) setFailure(cause instanceof Error ? cause.message : "无法读取模型用量。")
    } finally {
      if (current === request) setLoading(false)
    }
  }

  const cycle = () => {
    const index = USAGE_RANGES.findIndex((item) => item.value === range())
    const next = USAGE_RANGES[(index + 1) % USAGE_RANGES.length]
    void load(next.value)
  }

  onMount(() => void load())
  props.context.keymap.layer(() => ({
    commands: [
      { bind: "t", title: "切换用量时间范围", run: cycle },
      { bind: "r", title: "刷新用量", run: () => void load() },
    ],
  }))

  const ready = () => {
    const current = data()
    return current?.state === "ready" ? current : undefined
  }
  const unsupported = () => {
    const current = data()
    return current?.state === "unavailable" && current.reason === "unsupported"
  }

  return (
    <box flexDirection="column" flexGrow={1} gap={1} padding={1}>
      <box flexDirection="row" justifyContent="space-between" flexShrink={0}>
        <SectionHeader title="模型用量" subtitle="仅统计当前员工通过公司网关调用公司模型的用量。" />
        <box flexDirection="row" columnGap={2}>
          <text fg={theme.text.action.primary.base}>{USAGE_RANGES.find((item) => item.value === range())?.label}</text>
          <KeyHint key="t" label="切换范围" />
          <KeyHint key="r" label="刷新" />
        </box>
      </box>
      <Show when={loading()}>
        <Spinner color={theme.text.muted}>正在读取模型用量…</Spinner>
      </Show>
      <Show when={failure()}>{(message) => <ErrorState message={message()} />}</Show>
      <Show when={!loading() && !failure() && data()?.state === "unavailable"}>
        <Show
          when={unsupported()}
          fallback={<EmptyState title="用量统计暂不可用" hint="网关未启用模型用量账本，或账本当前无法读取。" />}
        >
          <EmptyState title="当前网关未提供员工用量接口" hint="请联系管理员升级网关或启用员工用量接口，完成后刷新。" />
        </Show>
      </Show>
      <Show when={!loading() && ready()}>
        {(current) => (
          <scrollbox flexGrow={1} contentOptions={{ minHeight: 0 }}>
            <box flexDirection="column" gap={1}>
              <box
                border
                borderStyle="rounded"
                borderColor={theme.border.base}
                title={` ${USAGE_RANGES.find((item) => item.value === range())?.label}汇总 `}
                titleColor={theme.text.muted}
                paddingLeft={2}
                paddingRight={2}
                paddingTop={1}
                paddingBottom={1}
              >
                <box flexDirection="row" flexWrap="wrap" columnGap={4} rowGap={0}>
                  <For each={usageRows(current().totals)}>
                    {(row) => (
                      <box flexDirection="column" minWidth={14}>
                        <text fg={theme.text.muted}>{row.label}</text>
                        <text fg={theme.text.base} attributes={TextAttributes.BOLD}>
                          {row.value}
                        </text>
                      </box>
                    )}
                  </For>
                </box>
              </box>
              <Show when={current().byModel && current().byModel!.length > 0}>
                <box
                  border
                  borderStyle="rounded"
                  borderColor={theme.border.base}
                  title=" 按模型 "
                  titleColor={theme.text.muted}
                  paddingLeft={2}
                  paddingRight={2}
                  paddingTop={1}
                  paddingBottom={1}
                  flexDirection="column"
                  gap={0}
                >
                  <For each={current().byModel}>
                    {(row) => (
                      <text fg={theme.text.base} wrapMode="word">
                        • {String(row.model ?? "未知模型")}
                        <span style={{ fg: theme.text.muted }}>
                          {"　"}
                          {protocolLabel(String(row.protocol ?? ""))}
                          {"　请求 "}
                          {formatNumber(row.requestCount)}
                          {"　输入 "}
                          {usageValue(row, "inputTokens")}
                          {"　输出 "}
                          {usageValue(row, "outputTokens")}
                        </span>
                      </text>
                    )}
                  </For>
                </box>
              </Show>
              <Show when={current().allTime && range() !== "all"}>
                <box
                  border
                  borderStyle="rounded"
                  borderColor={theme.border.base}
                  title=" 全部历史摘要 "
                  titleColor={theme.text.muted}
                  paddingLeft={2}
                  paddingRight={2}
                  paddingTop={1}
                  paddingBottom={1}
                >
                  <box flexDirection="row" flexWrap="wrap" columnGap={4} rowGap={0}>
                    <For each={usageRows(current().allTime)}>
                      {(row) => (
                        <text fg={theme.text.muted} wrapMode="none">
                          {row.label}：<span style={{ fg: theme.text.base }}>{row.value}</span>
                        </text>
                      )}
                    </For>
                  </box>
                </box>
              </Show>
            </box>
          </scrollbox>
        )}
      </Show>
    </box>
  )
}

function EndpointsSection(props: { context: Plugin.Context; store: ValimartStore }) {
  const theme = useTheme()
  const [items, setItems] = createSignal<readonly Valimart.Endpoint[]>([])
  const [failure, setFailure] = createSignal<string>()
  const [busy, setBusy] = createSignal(false)
  const dialog = props.context.ui.dialog
  const request = async (input: Valimart.EndpointRequest) => {
    if (busy()) return
    setBusy(true)
    setFailure(undefined)
    const result = await props.store.run("模型端点", () => props.store.rpc.endpoints(input))
    setBusy(false)
    if (result) setItems(result.items)
    if (!result?.ok) {
      setFailure(result?.message ?? "暂时无法连接端点设置，请刷新重试。")
      return
    }
    if (input.action !== "list")
      props.store.toast(input.action === "save" ? "已保存模型端点。" : "已删除模型端点。", "success")
  }
  const refresh = () => request({ action: "list" })
  const edit = async (item?: Valimart.Endpoint) => {
    if (busy()) return
    const name = await dialog.prompt({ title: "端点名称", value: item?.name, placeholder: "例如，本地推理服务" })
    if (name === undefined) return
    const protocol = await dialog.select<Valimart.EndpointConfig["protocol"]>({
      title: "请求协议",
      current: item?.protocol ?? "chat-completions",
      options: [
        { title: "OpenAI · Chat Completions", value: "chat-completions" },
        { title: "OpenAI · Responses", value: "responses" },
        { title: "Anthropic · Messages", value: "messages" },
      ],
    })
    if (!protocol) return
    const baseURL = await dialog.prompt({
      title: "API 基础地址",
      value: item?.baseURL,
      placeholder: "https://api.example.com/v1",
    })
    if (baseURL === undefined) return
    if (
      /^http:\/\//i.test(baseURL.trim()) &&
      !(await dialog.confirm({
        title: "使用 HTTP 连接？",
        message: "HTTP 不加密传输内容和密钥，建议使用 HTTPS。",
      }))
    )
      return
    const models = await dialog.prompt({
      title: "模型 ID，用逗号分隔",
      value: item?.models.join(", "),
      placeholder: "model-a, org/model-b",
    })
    if (models === undefined) return
    const modelIDs = models
      .split(/[,，]/)
      .map((id) => id.trim())
      .filter(Boolean)
    const images = await dialog.prompt({
      title: "支持识图的模型 ID（用逗号分隔，可留空）",
      description: `已选模型：${modelIDs.join(", ")}`,
      value: (item?.imageModels ?? []).filter((id) => modelIDs.includes(id)).join(", "),
      placeholder: "留空表示不支持图片输入",
    })
    if (images === undefined) return
    const mode = item?.hasKey
      ? await dialog.select({
          title: "API 密钥",
          options: [
            { title: "保留现有密钥", value: "keep" },
            { title: "替换密钥", value: "replace" },
            { title: "清除密钥", value: "clear" },
          ],
        })
      : "replace"
    if (!mode) return
    const apiKey =
      mode === "replace"
        ? await dialog.prompt({ title: "API 密钥", placeholder: "无密钥服务可留空", secure: true })
        : ""
    if (apiKey === undefined) return
    await request({
      action: "save",
      id: item?.id,
      name,
      baseURL,
      protocol,
      models: modelIDs,
      imageModels: images
        .split(/[,，]/)
        .map((id) => id.trim())
        .filter((id) => modelIDs.includes(id)),
      apiKey: apiKey.trim() || undefined,
      clearKey: mode === "clear",
    })
  }
  const manage = async (item: Valimart.Endpoint) => {
    const action = await dialog.select({
      title: item.name,
      options: [
        { title: "编辑端点", value: "edit" },
        { title: "删除端点", value: "delete" },
      ],
    })
    if (action === "edit") return edit(item)
    if (
      action !== "delete" ||
      !(await dialog.confirm({
        title: "删除「" + item.name + "」？",
        message: "移除端点、密钥和模型。历史会话将保留。",
      }))
    )
      return
    await request({ action: "delete", id: item.id })
  }
  const choose = async () => {
    if (!items().length) return
    const id = await dialog.select({
      title: "管理端点",
      options: items().map((item) => ({ title: item.name, value: item.id, description: item.baseURL })),
    })
    const item = items().find((entry) => entry.id === id)
    if (item) await manage(item)
  }
  onMount(() => void refresh())
  props.context.keymap.layer(() => ({
    commands: [
      { bind: "a", title: "添加端点", run: () => void edit() },
      { bind: "e", title: "管理端点", run: () => void choose() },
      { bind: "r", title: "刷新端点", run: () => void refresh() },
    ],
  }))
  return (
    <box flexGrow={1} padding={1} gap={1} minHeight={0}>
      <SectionHeader title="模型端点" subtitle="直连服务将收到会话、工具结果和已召回的记忆。请只添加可信端点。" />
      <box flexDirection="row" columnGap={2} flexWrap="wrap">
        <box onMouseUp={() => void edit()}>
          <KeyHint key="a" label="添加端点" />
        </box>
        <box onMouseUp={() => void choose()}>
          <KeyHint key="e" label="管理" />
        </box>
        <box onMouseUp={() => void refresh()}>
          <KeyHint key="r" label="刷新" />
        </box>
      </box>
      <Show when={failure()}>{(message) => <ErrorState message={message()} />}</Show>
      <Show when={!busy() && !failure() && !items().length}>
        <EmptyState title="尚未添加个人端点" hint="添加后可用 /models 选择模型。" />
      </Show>
      <Show when={items().length > 0}>
        <scrollbox flexGrow={1} contentOptions={{ gap: 1 }}>
          <For each={items()}>
            {(item) => (
              <box
                border
                borderStyle="rounded"
                borderColor={theme.border.base}
                paddingLeft={1}
                paddingRight={1}
                onMouseUp={() => void manage(item)}
              >
                <text fg={theme.text.base} attributes={TextAttributes.BOLD}>
                  {item.name}
                </text>
                <text fg={theme.text.muted} wrapMode="char">
                  {item.baseURL}
                </text>
                <text fg={theme.text.muted}>
                  {protocolLabel(item.protocol)} · {item.hasKey ? "已设密钥" : "无密钥"}
                </text>
                <text fg={theme.text.base} wrapMode="char">
                  {item.models.join(" · ")}
                </text>
                <Show when={item.imageModels?.length}>
                  <text fg={theme.text.muted} wrapMode="char">
                    识图：{item.imageModels?.join(" · ")}
                  </text>
                </Show>
              </box>
            )}
          </For>
        </scrollbox>
      </Show>
    </box>
  )
}

function SettingsSection(props: { context: Plugin.Context; store: ValimartStore }) {
  const theme = useTheme()
  const status = () => props.store.status()
  props.context.keymap.layer(() => ({
    commands: [
      ...(manualGateway(props.store)
        ? [{ bind: "g", title: "配置网关地址", run: () => void configureFlow(props.context, props.store) }]
        : []),
      { bind: "d", title: "重新发现公司网关", run: () => void discoverFlow(props.store) },
      { bind: "l", title: "登录公司网关", run: () => void loginFlow(props.context, props.store) },
      { bind: "o", title: "退出公司网关", run: () => void logoutFlow(props.context, props.store) },
      { bind: "r", title: "刷新状态", run: () => void props.store.refresh() },
    ],
  }))
  const row = (label: string, value: string) => (
    <box flexDirection="row" gap={2} flexShrink={0}>
      <text fg={theme.text.muted} minWidth={14}>
        {label}
      </text>
      <text fg={theme.text.base} wrapMode="word">
        {value}
      </text>
    </box>
  )
  return (
    <box flexDirection="column" flexGrow={1} gap={1} padding={1}>
      <SectionHeader title="公司网关设置" subtitle="查看连接状态、重试连接，或登录和退出员工账号。" />
      <Show when={status()?.lastError}>{(message) => <ErrorState message={message()} />}</Show>
      <Show
        when={status()}
        fallback={
          <Show when={!props.store.error()}>
            <Spinner color={theme.text.muted}>正在读取公司网关状态…</Spinner>
          </Show>
        }
      >
        {(current) => (
          <box
            flexDirection="column"
            gap={1}
            flexShrink={0}
            border
            borderStyle="rounded"
            borderColor={theme.border.base}
            paddingLeft={2}
            paddingRight={2}
            paddingTop={1}
            paddingBottom={1}
          >
            {row("当前状态", PHASE_LABEL[current().phase])}
            {row("网关地址", current().gatewayOrigin ?? "未配置")}
            {row("地址来源", ORIGIN_SOURCE_LABEL[current().originSource ?? ""] ?? "未确定")}
            {row("网关健康", HEALTH_LABEL[current().gatewayHealth ?? "unknown"])}
            {row(
              "登录员工",
              current().employee
                ? `${current().employee?.displayName ?? ""}（${current().employee?.employeeId ?? ""}）`
                : "未登录",
            )}
            {row("会话有效期", formatTime(current().expiresAt))}
            {row("管理台", current().gatewayOrigin ? `${current().gatewayOrigin}/admin/` : "—")}
            {row("公司盘", current().gatewayOrigin ? `${current().gatewayOrigin}/desk/` : "—")}
          </box>
        )}
      </Show>
      <GatewayActions context={props.context} store={props.store} />
      <Show when={props.store.busy()}>
        <Spinner color={theme.text.muted}>{props.store.busy()}</Spinner>
      </Show>
      <Show when={props.store.error()}>{(message) => <ErrorState message={message()} />}</Show>
    </box>
  )
}

export function ValimartPage(props: { context: Plugin.Context; store: ValimartStore; onClose: () => void }) {
  const theme = useTheme()
  const [tab, setTab] = createSignal<ValimartTab>("overview")
  const status = () => props.store.status()
  const currentIndex = () => TABS.findIndex((item) => item.id === tab())

  const move = (delta: number) => {
    const next = TABS[(currentIndex() + delta + TABS.length) % TABS.length]
    if (next) setTab(next.id)
  }

  props.context.keymap.layer(() => ({
    commands: [
      { bind: "escape", title: "返回会话", run: props.onClose },
      ...TABS.map((item, index) => ({
        bind: String(index + 1),
        title: `切换到${item.label}`,
        run: () => setTab(item.id),
      })),
      { bind: "left", title: "上一个标签", run: () => move(-1) },
      { bind: "right", title: "下一个标签", run: () => move(1) },
    ],
  }))

  return (
    <box width="100%" height="100%" backgroundColor={theme.background.base} flexDirection="column">
      <box
        flexDirection="row"
        justifyContent="space-between"
        alignItems="center"
        paddingLeft={2}
        paddingRight={2}
        paddingTop={1}
        paddingBottom={1}
        flexShrink={0}
        gap={2}
      >
        <box flexDirection="row" gap={1} alignItems="center">
          <text fg={theme.text.base} attributes={TextAttributes.BOLD}>
            Valimart Harness
          </text>
          <text fg={theme.text.muted}>公司工作台</text>
        </box>
        <box flexDirection="row" gap={2} alignItems="center">
          <Badge
            label={HEALTH_LABEL[status()?.gatewayHealth ?? "unknown"]}
            tone={healthTone(status()?.gatewayHealth)}
          />
          <text fg={theme.text.base} wrapMode="none">
            {status()?.employee?.displayName ??
              (!status() && props.store.error() ? "服务未连接" : PHASE_LABEL[status()?.phase ?? "discovering"])}
          </text>
          <Show when={(status()?.noticeCount ?? 0) > 0}>
            <Badge label={`${status()!.noticeCount} 条提醒`} tone="warning" />
          </Show>
          <KeyHint key="esc" label="返回" />
        </box>
      </box>

      <box flexDirection="row" flexGrow={1} gap={1} paddingLeft={2} paddingRight={2} paddingBottom={1} minHeight={0}>
        <box
          width={22}
          flexShrink={0}
          backgroundColor={theme.background.raised.base}
          border
          borderStyle="rounded"
          borderColor={theme.border.base}
          title=" 导航 "
          titleColor={theme.text.muted}
          paddingTop={1}
          paddingBottom={1}
          flexDirection="column"
        >
          <For each={TABS}>
            {(item, index) => (
              <box
                flexDirection="row"
                justifyContent="space-between"
                paddingLeft={1}
                paddingRight={1}
                backgroundColor={tab() === item.id ? theme.background.action.primary.focused : undefined}
                onMouseUp={() => setTab(item.id)}
              >
                <text
                  fg={tab() === item.id ? theme.text.action.primary.focused : theme.text.base}
                  attributes={tab() === item.id ? TextAttributes.BOLD : 0}
                  wrapMode="none"
                >
                  {tab() === item.id ? "› " : "  "}
                  {item.label}
                </text>
                <text fg={tab() === item.id ? theme.text.action.primary.focused : theme.text.faint} wrapMode="none">
                  {index() + 1}
                </text>
              </box>
            )}
          </For>
          <box flexGrow={1} />
          <box paddingLeft={1} paddingRight={1} flexDirection="column">
            <text fg={theme.text.faint} wrapMode="word">
              {TABS[currentIndex()]?.hint}
            </text>
          </box>
        </box>

        <box
          flexGrow={1}
          backgroundColor={theme.background.raised.base}
          border
          borderStyle="rounded"
          borderColor={theme.border.base}
          minWidth={0}
          minHeight={0}
        >
          <Switch>
            <Match when={tab() === "overview"}>
              <OverviewSection context={props.context} store={props.store} />
            </Match>
            <Match when={tab() === "models"}>
              <ModelsSection context={props.context} store={props.store} />
            </Match>
            <Match when={tab() === "memory"}>
              <MemorySection context={props.context} store={props.store} />
            </Match>
            <Match when={tab() === "tasks"}>
              <TasksSection context={props.context} store={props.store} />
            </Match>
            <Match when={tab() === "notices"}>
              <NoticesSection context={props.context} store={props.store} />
            </Match>
            <Match when={tab() === "share"}>
              <ShareSection context={props.context} store={props.store} />
            </Match>
            <Match when={tab() === "usage"}>
              <UsageSection context={props.context} store={props.store} />
            </Match>
            <Match when={tab() === "endpoints"}>
              <EndpointsSection context={props.context} store={props.store} />
            </Match>
            <Match when={tab() === "settings"}>
              <SettingsSection context={props.context} store={props.store} />
            </Match>
          </Switch>
        </box>
      </box>

      <box flexDirection="row" justifyContent="space-between" paddingLeft={2} paddingRight={2} flexShrink={0} gap={2}>
        <box flexDirection="row" columnGap={2} flexWrap="wrap">
          <KeyHint key="←→" label="切换标签" />
          <KeyHint key="1-9" label="直达" />
          <KeyHint key="r" label="刷新当前页" />
        </box>
        <Show when={props.store.busy()}>
          <Spinner color={theme.text.muted}>{props.store.busy()}</Spinner>
        </Show>
      </box>
    </box>
  )
}
