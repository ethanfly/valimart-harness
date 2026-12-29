import type { Plugin } from "@opencode/plugin/tui"
import { Valimart } from "@opencode/schema/valimart"
import { createSignal } from "solid-js"
import { ValimartPage } from "../../valimart/page"
import type { ToastVariant, ValimartStore } from "../../valimart/store"
import type { Story } from "./index"

const DEMO_EMPLOYEE: Valimart.Employee = {
  employeeId: "E1001",
  displayName: "演示员工",
  roleId: "dev",
  writableScopes: ["personal", "role"],
}

const INITIAL_ORIGIN = "http://127.0.0.1:8790"

const MODELS = {
  models: [
    {
      id: "h-chat-pro",
      name: "公司与 Chat Pro",
      protocol: "chat-completions",
      protocols: ["chat-completions"],
      supportsImage: true,
      contextWindow: 200_000,
      maxOutputTokens: 32_000,
      reasoningLevels: ["low", "medium", "high"],
      defaultReasoningLevel: "medium",
    },
    {
      id: "o-reasoner",
      name: "Reasoner",
      protocol: "responses",
      protocols: ["responses", "chat-completions"],
      contextWindow: 128_000,
      maxOutputTokens: 16_000,
      reasoningLevels: ["default", "high"],
      defaultReasoningLevel: "high",
    },
    {
      id: "img-paint",
      name: "图片生成",
      protocol: "images",
      protocols: ["images"],
    },
  ],
  default: "h-chat-pro",
  health: "ready",
}

const MEMORY_OVERVIEW = [
  "个人记忆概览",
  "• 偏好：修改后先运行受影响包的检查",
  "• 约定：提交前执行 typecheck 与 lint",
].join("\n")

const TASKS = {
  kind: "list",
  page: 1,
  total: 3,
  limit: 20,
  hasNative: true,
  canBind: true,
  tasks: [
    { id: 42, title: "迁移公司网关健康检查", status: "进行中", deadline: "2026-12-31" },
    { id: 43, title: "核对公司模型目录协议", status: "待处理", deadline: "2026-12-28" },
    { id: 44, title: "整理共享技能说明", status: "已完成", deadline: "2026-12-18" },
  ],
}

const TASK_DETAIL = {
  kind: "detail",
  id: 42,
  title: "迁移公司网关健康检查",
  description: "确认员工登录、模型目录、自动记忆与禅道任务链路均可通过公司网关访问。",
  facts: [
    { label: "状态", value: "进行中" },
    { label: "截止", value: "2026-12-31" },
    { label: "负责人", value: "演示员工" },
  ],
  forms: [
    {
      id: "comment",
      label: "添加备注",
      fields: [
        { name: "comment", label: "备注内容", type: "textarea", required: true, maxLength: 500 },
        { name: "confirm", label: "确认提交到禅道", type: "checkbox", required: true },
      ],
    },
  ],
  team: [{ name: "演示员工", consumed: "6.5", left: "9.5" }],
  activity: [{ action: "开始任务", byline: "演示员工 · 今天 09:30", comment: "已开始排查网关鉴权。" }],
  hasNative: true,
}

const INITIAL_NOTICES: readonly Valimart.Notice[] = [
  { id: 1, taskId: 42, title: "任务 #42 已指派给你" },
  { id: 2, title: "请更新本周团队工时" },
]

const SHARE_CONFIG = {
  mcpServers: [
    { name: "company-search", type: "remote", url: "https://mcp.example.test/search" },
    { name: "fastsh", type: "remote", url: "https://mcp.example.test/fastsh" },
  ],
  skills: [
    {
      name: "release-check",
      content: "# Release check\n\n1. 运行 typecheck\n2. 运行 lint\n3. 推送当前分支",
    },
    {
      name: "gateway-smoke",
      content: "# Gateway smoke\n\n- 检查 GET /healthz\n- 登录员工并读取模型目录",
    },
  ],
}

const USAGE_BY_RANGE: Record<string, unknown> = {
  "7d": {
    state: "ready",
    range: "7d",
    totals: {
      requestCount: 6,
      successCount: 6,
      failureCount: 0,
      inputTokens: "38400",
      outputTokens: "9100",
      durationMs: 21400,
    },
    byModel: [
      {
        model: "h-chat-pro",
        protocol: "chat-completions",
        requestCount: 4,
        inputTokens: "25600",
        outputTokens: "6100",
      },
      {
        model: "o-reasoner",
        protocol: "responses",
        requestCount: 2,
        inputTokens: "12800",
        outputTokens: "3000",
      },
    ],
    allTime: { requestCount: 120, inputTokens: "840000", outputTokens: "212000" },
  },
  "30d": {
    state: "ready",
    range: "30d",
    totals: {
      requestCount: 18,
      successCount: 17,
      failureCount: 1,
      inputTokens: "128400",
      outputTokens: "32600",
      durationMs: 92300,
    },
    byModel: [
      {
        model: "h-chat-pro",
        protocol: "chat-completions",
        requestCount: 12,
        inputTokens: "91400",
        outputTokens: "22100",
      },
      {
        model: "o-reasoner",
        protocol: "responses",
        requestCount: 6,
        inputTokens: "37000",
        outputTokens: "10500",
      },
    ],
    allTime: { requestCount: 120, inputTokens: "840000", outputTokens: "212000" },
  },
  all: {
    state: "ready",
    range: "all",
    totals: {
      requestCount: 120,
      successCount: 117,
      failureCount: 3,
      inputTokens: "840000",
      outputTokens: "212000",
      durationMs: 615000,
    },
    byModel: [
      {
        model: "h-chat-pro",
        protocol: "chat-completions",
        requestCount: 82,
        inputTokens: "592000",
        outputTokens: "148000",
      },
      {
        model: "o-reasoner",
        protocol: "responses",
        requestCount: 38,
        inputTokens: "248000",
        outputTokens: "64000",
      },
    ],
    allTime: { requestCount: 120, inputTokens: "840000", outputTokens: "212000" },
  },
}

const wait = (ms = 120) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const ok = (data: unknown, status = 200): Valimart.GatewayResult => ({ ok: true, status, data })
const failed = (status: number, message: string): Valimart.GatewayResult => ({ ok: false, status, message })

function createFixtureStore(context: Plugin.Context): ValimartStore {
  const [signedIn, setSignedIn] = createSignal(false)
  const [origin, setOrigin] = createSignal(INITIAL_ORIGIN)
  const [status, setStatus] = createSignal<Valimart.Status>({
    phase: "signed-out",
    gatewayOrigin: INITIAL_ORIGIN,
    originSource: "local",
    gatewayHealth: "ready",
    modelCount: 0,
    noticeCount: 0,
  })
  const [notices, setNotices] = createSignal<readonly Valimart.Notice[]>(INITIAL_NOTICES)
  const [note, setNote] = createSignal("")
  const [busy, setBusy] = createSignal<string>()
  const [error, setError] = createSignal<string>()

  const current = (): Valimart.Status =>
    signedIn()
      ? {
          phase: "ready",
          gatewayOrigin: origin(),
          originSource: "local",
          employee: DEMO_EMPLOYEE,
          expiresAt: Date.now() + 8 * 3_600_000,
          gatewayHealth: "ready",
          modelCount: MODELS.models.length,
          defaultModel: MODELS.default,
          noticeCount: notices().length,
        }
      : {
          phase: "signed-out",
          gatewayOrigin: origin(),
          originSource: "local",
          gatewayHealth: "ready",
          modelCount: 0,
          noticeCount: notices().length,
        }

  const signedOutWithError = (lastError: string): Valimart.Status => ({
    phase: "signed-out",
    gatewayOrigin: origin(),
    originSource: "local",
    gatewayHealth: "ready",
    modelCount: 0,
    noticeCount: notices().length,
    lastError,
  })

  const toast = (message: string, variant: ToastVariant = "info", title?: string) => {
    context.ui.toast.show({ ...(title ? { title } : {}), message, variant, duration: 3600 })
  }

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
      const message = cause instanceof Error ? cause.message : String(cause)
      setError(message)
      toast(message, "error", label)
      return undefined
    } finally {
      setBusy(undefined)
    }
  }

  const endpoints = new Map<string, Valimart.Endpoint>()
  const rpc = {
    endpoints: async (input: Valimart.EndpointRequest) => {
      if (input.action === "delete") endpoints.delete(input.id)
      if (input.action === "save") {
        const id = input.id ?? "valimart-custom-" + crypto.randomUUID().replaceAll("-", "").slice(0, 26)
        endpoints.set(id, {
          id,
          name: input.name,
          protocol: input.protocol,
          baseURL: input.baseURL,
          models: input.models,
          imageModels: input.imageModels,
          hasKey: !input.clearKey && Boolean(input.apiKey || endpoints.get(id)?.hasKey),
        })
      }
      return { ok: true, items: Array.from(endpoints.values()) }
    },
    status: async () => {
      await wait(50)
      return current()
    },
    configure: async (input: { origin: string }) => {
      await wait(140)
      const trimmed = input.origin.trim()
      let valid = false
      try {
        const next = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`)
        valid =
          ["http:", "https:"].includes(next.protocol) && !next.username && !next.password && !next.search && !next.hash
      } catch {
        valid = false
      }
      if (!valid) return signedOutWithError("网关地址只允许 http/https 主机和端口，不能包含账号、路径或查询参数。")
      setOrigin(trimmed.replace(/\/$/, ""))
      if (signedIn()) setSignedIn(false)
      return current()
    },
    discover: async () => {
      await wait(180)
      return current()
    },
    login: async (input: { account: string; password: string }) => {
      await wait(220)
      if (!input.account.trim() || !input.password.trim() || input.password === "wrong") {
        setSignedIn(false)
        return signedOutWithError("账号或密码不正确。")
      }
      setSignedIn(true)
      return current()
    },
    logout: async () => {
      await wait(140)
      setSignedIn(false)
      return current()
    },
    models: async () => {
      await wait(120)
      return signedIn() ? ok(MODELS) : failed(401, "请先登录公司网关。")
    },
    memory: async (input: { scope: "personal" | "role" | "company"; query?: string }) => {
      await wait(120)
      if (!signedIn()) return failed(401, "请先登录公司网关。")
      const query = input.query?.trim()
      if (query) {
        return ok({
          scope: input.scope,
          refused: false,
          page: `与「${query}」相关的记忆`,
          how: "按发布流程执行，并保留可回滚记录。",
          confidence: "high",
        })
      }
      const extra = note() ? `\n• 新便笺：${note()}` : ""
      return ok({ overview: `${MEMORY_OVERVIEW}${extra}` })
    },
    memoryNote: async (input: { scope: "personal" | "role" | "company"; text: string }) => {
      await wait(160)
      if (!signedIn()) return failed(401, "请先登录公司网关。")
      if (!input.text.trim() || [...input.text].length > 500) return failed(400, "记忆便笺须包含 1 至 500 个字符。")
      setNote(input.text.trim())
      return ok({ scope: input.scope, run: { id: "run-demo" } })
    },
    memoryStatus: async () => {
      await wait(80)
      if (!signedIn()) return failed(401, "请先登录公司网关。")
      return ok({
        enabled: true,
        collecting: true,
        pendingTurns: 2,
        lastRun: "2026-12-20 15:40",
        extraction: { state: "idle", failedBlocks: 0, skippedBlocks: 0 },
      })
    },
    tasks: async (input: { page?: number }) => {
      await wait(120)
      if (!signedIn()) return failed(401, "请先登录公司网关。")
      return ok({ ...TASKS, page: input.page ?? 1 })
    },
    task: async (input: { id: number }) => {
      await wait(100)
      if (!signedIn()) return failed(401, "请先登录公司网关。")
      if (input.id !== TASK_DETAIL.id) return failed(404, "未找到该禅道任务。")
      return ok(TASK_DETAIL)
    },
    taskAction: async (input: { id: number; action: string; fields: Record<string, string | number> }) => {
      await wait(180)
      if (!signedIn()) return failed(401, "请先登录公司网关。")
      if (input.action !== "comment") return failed(400, "当前任务不支持该操作。")
      if (String(input.fields.comment ?? "").trim() === "") return failed(400, "请填写备注内容。")
      return ok({ kind: "saved" })
    },
    taskNative: async (input: { id?: number }) => {
      await wait(80)
      if (!signedIn()) return failed(401, "请先登录公司网关。")
      return ok({ url: `https://zentao.example.test/task-view-${input.id ?? 42}.html` })
    },
    taskBinding: async () => {
      await wait(80)
      if (!signedIn()) return failed(401, "请先登录公司网关。")
      return ok({ kind: "binding", canBind: true })
    },
    taskBind: async (input: { account: string; password: string }) => {
      await wait(160)
      if (!signedIn()) return failed(401, "请先登录公司网关。")
      if (!input.account.trim() || !input.password.trim()) return failed(400, "请输入禅道账号和密码。")
      return ok({ kind: "saved" })
    },
    notices: async () => {
      await wait(80)
      if (!signedIn()) return failed(401, "请先登录公司网关。")
      return ok({ items: notices() })
    },
    noticeAck: async (input: { id: number }) => {
      await wait(100)
      if (!signedIn()) return failed(401, "请先登录公司网关。")
      setNotices((items) => items.filter((item) => item.id !== input.id))
      const next = current()
      setStatus(next)
      return ok(undefined, 204)
    },
    shareConfig: async () => {
      await wait(100)
      return signedIn() ? ok(SHARE_CONFIG) : failed(401, "请先登录公司网关。")
    },
    usage: async (input: { range?: "7d" | "30d" | "all" }) => {
      await wait(120)
      if (!signedIn()) return failed(401, "请先登录公司网关。")
      return ok(USAGE_BY_RANGE[input.range ?? "30d"])
    },
  } as unknown as ValimartStore["rpc"]

  return {
    rpc,
    status,
    notices,
    busy,
    error,
    refresh: async () => {
      await wait(60)
      setStatus(current())
    },
    run,
    toast,
    setStatus,
  }
}

function ValimartStory(props: { context: Plugin.Context }) {
  const store = createFixtureStore(props.context)
  return (
    <ValimartPage
      context={props.context}
      store={store}
      onClose={() => props.context.ui.router.navigate({ type: "plugin", name: "storybook" })}
    />
  )
}

export const valimartStory: Story = {
  id: "valimart",
  title: "Valimart 公司工作台",
  render: (context) => <ValimartStory context={context} />,
}
