import { expect } from "bun:test"
import { readFileSync } from "node:fs"
import { Credential } from "@opencode/core/credential"
import { Integration } from "@opencode/core/integration"
import { Plugin } from "@opencode/core/plugin"
import { PluginHost } from "@opencode/core/plugin/host"
import { ValimartPlugin } from "@opencode/core/plugin/valimart/index"
import { Provider } from "@opencode/core/provider"
import { Rpc } from "@opencode/core/rpc"
import { Valimart } from "@opencode/schema/valimart"
import { Effect } from "effect"
import { withEnv } from "../fixture/env"
import { testEffect } from "../lib/effect"
import { eventually } from "../lib/eventually"
import { PluginTestLayer } from "./fixture"

const it = testEffect(PluginTestLayer)
const integrationID = Integration.ID.make("valimart.harness")

const origin = process.env.VALIMART_LIVE_GATEWAY?.trim()
const account = process.env.VALIMART_LIVE_ACCOUNT?.trim()
const credentialFile = process.env.VALIMART_LIVE_CREDENTIAL_FILE?.trim()
// 测试 preload 会清除凭据类环境变量；真实回归凭据从 0600 文件读取，避免出现在环境变量或进程列表中。
const password = credentialFile
  ? (() => {
      try {
        return readFileSync(credentialFile, "utf8").trim() || undefined
      } catch {
        return undefined
      }
    })()
  : undefined
const enabled = Boolean(origin && account && password)
const chatModel = process.env.VALIMART_LIVE_CHAT_MODEL?.trim()

// 真实网关回归默认跳过；只有显式提供网关地址和测试员工凭据时才连接已部署服务。
const live = enabled ? it.live : it.live.skip

live("runs the Valimart RPC flow against a deployed gateway", () =>
  Effect.gen(function* () {
    if (!origin || !account || !password) return
    yield* withEnv(
      {
        VALIMART_GATEWAY_ORIGIN: origin,
        HUILIMA_GATEWAY_ORIGIN: undefined,
        VALIMART_FASTSH_PATH: undefined,
      },
      () =>
        Effect.gen(function* () {
          const plugins = yield* Plugin.Service
          const host = yield* PluginHost.make(plugins, "test")
          yield* ValimartPlugin.Plugin.effect(host)
          const rpc = yield* Rpc.Service
          const client = rpc.client(Valimart.Definition)
          const credentials = yield* Credential.Service
          const outputs: unknown[] = []

          const initial = yield* eventually(client.status({}), (status) => status.phase === "signed-out")
          outputs.push(initial)
          expect(initial.gatewayOrigin).toBe(origin)
          expect(initial.gatewayHealth).not.toBe("degraded")
          expect(initial.lastError).toBeUndefined()

          const rejected = yield* client.login({ account, password: `wrong-${password}` })
          outputs.push(rejected)
          expect(rejected.phase).toBe("signed-out")
          expect(rejected.lastError).toBeTruthy()
          expect(yield* credentials.list(integrationID)).toEqual([])

          const signedIn = yield* client.login({ account, password })
          outputs.push(signedIn)
          expect(signedIn.lastError).toBeUndefined()
          expect(signedIn.phase).toBe("ready")
          expect(signedIn.employee?.employeeId).toBeTruthy()
          expect(signedIn.modelCount).toBeGreaterThanOrEqual(0)

          const stored = yield* credentials.list(integrationID)
          expect(stored).toHaveLength(1)
          const value = stored[0]?.value
          const token = value?.type === "key" ? value.key : undefined
          expect(token).toBeTruthy()
          expect(value?.type === "key" ? value.metadata?.origin : undefined).toBe(origin)
          expect(value?.type === "key" ? value.metadata?.authMode : undefined).toBe("cookie")
          expect(JSON.stringify(signedIn)).not.toContain(token ?? "")

          const models = yield* client.models({})
          outputs.push(models)
          expect(models.ok).toBe(true)
          const provider = yield* (yield* Provider.Service).get(Provider.ID.make("valimart"))
          expect(provider?.headers?.Cookie).toBeTruthy()
          expect(provider?.headers?.Origin).toBe(origin)
          const catalog = models.data as { models?: Array<{ id: string }> } | undefined
          if (chatModel && catalog?.models?.some((model) => model.id === chatModel)) {
            const chat = yield* Effect.promise(async () => {
              const response = await fetch(`${origin}/desk/model-api/v1/chat/completions`, {
                method: "POST",
                headers: { ...provider?.headers, "content-type": "application/json" },
                body: JSON.stringify({
                  model: chatModel,
                  messages: [{ role: "user", content: "只回复 OK 两个字母" }],
                  max_tokens: 8,
                  stream: false,
                }),
              })
              return { status: response.status, body: await response.text() }
            })
            expect(chat.status).toBe(200)
            expect(chat.body).toContain("OK")
          }

          const memory = yield* client.memory({ scope: "personal" })
          outputs.push(memory)
          expect(memory.ok).toBe(true)

          const note = yield* client.memoryNote({ scope: "personal", text: "Harness 5.0 真实网关回归便笺" })
          outputs.push(note)
          expect(note.ok).toBe(true)

          const memoryStatus = yield* client.memoryStatus({})
          outputs.push(memoryStatus)
          expect(memoryStatus.ok).toBe(true)

          const tasks = yield* client.tasks({ page: 1 })
          outputs.push(tasks)
          // 新员工未绑定禅道时，部署网关返回结构化的 403 binding 结果，属于合法的任务状态。
          const taskData = tasks.data as { kind?: string } | undefined
          expect(tasks.ok || tasks.status === 403).toBe(true)
          expect(taskData?.kind === "list" || taskData?.kind === "disabled" || taskData?.kind === "binding").toBe(true)

          const binding = yield* client.taskBinding({})
          outputs.push(binding)
          const bindingData = binding.data as { kind?: string } | undefined
          expect(binding.ok || binding.status === 403).toBe(true)
          expect(bindingData?.kind === "binding" || bindingData?.kind === "disabled").toBe(true)

          const notices = yield* client.notices({})
          outputs.push(notices)
          expect(notices.ok).toBe(true)

          const share = yield* client.shareConfig({})
          outputs.push(share)
          expect(share.ok).toBe(true)

          const usage = yield* client.usage({ range: "30d" })
          outputs.push(usage)
          expect(usage.ok).toBe(true)

          expect(JSON.stringify(outputs)).not.toContain(token ?? "")

          const signedOut = yield* client.logout({})
          expect(signedOut.phase).toBe("signed-out")
          expect(yield* credentials.list(integrationID)).toEqual([])

          const afterLogout = yield* client.models({})
          expect(afterLogout.ok).toBe(false)
          expect(afterLogout.status).toBe(401)
        }),
    )
  }),
)
