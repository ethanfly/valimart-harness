export * as Gateway from "./gateway.js"

import type { Valimart } from "@opencode/schema/valimart"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { Context, Effect, Layer, Semaphore } from "effect"
import { Credential } from "../../credential.js"
import { makeEndpoints } from "./endpoints.js"
import type { GatewayEmployee, ModelCatalog, ShareConfig } from "./client.js"

type Notice = { readonly id: number; readonly taskId?: number; readonly title?: string }
export type SessionMode = "token" | "cookie"

interface State {
  phase: Valimart.Phase
  origin?: string
  originSource?: Valimart.Status["originSource"]
  token?: string
  authMode?: SessionMode
  cookieName?: string
  employee?: GatewayEmployee
  expiresAt?: number
  gatewayHealth: "ready" | "degraded" | "unknown"
  gatewayReachable?: boolean
  models: readonly ModelCatalog["data"][number][]
  defaultModel?: string
  notices: readonly Notice[]
  shareConfig?: ShareConfig
  lastError?: string
}

// 登录属于应用服务，插件却按项目实例化。共享会话和刷新任务，各项目只保留自己的投影订阅。
type Projection = "changed" | "notices" | "models" | "share" | "session"
type Listener = (event: Projection) => Effect.Effect<void, unknown>

const make = Effect.gen(function* () {
  const scope = yield* Effect.scope
  const connection = yield* Semaphore.make(1)
  const state: State = { phase: "discovering", gatewayHealth: "unknown", models: [], notices: [] }
  const listeners = new Set<Listener>()
  const publish = (event: Projection) =>
    Effect.forEach(
      listeners,
      (listener) =>
        listener(event).pipe(
          Effect.catchCause(() => Effect.logWarning("Valimart project projection failed", { event })),
        ),
      { discard: true },
    )
  const endpoints = yield* makeEndpoints(() => publish("models"))
  let started = false
  return {
    state,
    endpoints,
    connection,
    publish,
    subscribe: (listener: Listener) =>
      Effect.acquireRelease(
        Effect.sync(() => listeners.add(listener)),
        () => Effect.sync(() => listeners.delete(listener)),
      ).pipe(Effect.asVoid),
    start: (worker: Effect.Effect<void>) =>
      Effect.suspend(() => {
        if (started) return Effect.void
        started = true
        return worker.pipe(Effect.forkIn(scope), Effect.asVoid)
      }),
  }
})

export class Service extends Context.Service<Service, Effect.Success<typeof make>>()("@valimart/Gateway") {}

export const node = makeGlobalNode({ service: Service, layer: Layer.effect(Service, make), deps: [Credential.node] })
