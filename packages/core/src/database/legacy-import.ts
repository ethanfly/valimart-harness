export * as LegacyImport from "./legacy-import.js"

import type { Valimart } from "@opencode/schema/valimart"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { Context, Effect, Layer, Semaphore } from "effect"

type Request = (input: Valimart.LegacyRequest) => Effect.Effect<Valimart.LegacyResult>

// 项目插件按实例加载。只有桌面数据库完成迁移后才提供读写入口，所有实例与自动迁移串行。
const make = Effect.gen(function* () {
  const lock = yield* Semaphore.make(1)
  let handler: Request = () => Effect.succeed({ phase: "error", issue: "unavailable" })
  return {
    start: (request: Request, automatic: Effect.Effect<void>) =>
      lock.withPermit(
        Effect.suspend(() => {
          handler = request
          return automatic
        }),
      ),
    request: (input: Valimart.LegacyRequest) => lock.withPermit(Effect.suspend(() => handler(input))),
  }
})

export class Service extends Context.Service<Service, Effect.Success<typeof make>>()("@valimart/LegacyImport") {}
export const node = makeGlobalNode({ service: Service, layer: Layer.effect(Service, make), deps: [] })
