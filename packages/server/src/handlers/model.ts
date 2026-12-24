import { Model } from "@opencode/core/model"
import { isValimartProvider } from "@opencode/util/product"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"
import { response } from "../location"

function catalogEntry(model: Model.Info) {
  if (!isValimartProvider(model.providerID)) return model
  const { settings, headers, body, ...entry } = model
  return entry
}

export const ModelHandler = HttpApiBuilder.group(Api, "server.model", (handlers) =>
  Effect.gen(function* () {
    return handlers
      .handle(
        "model.list",
        Effect.fnUntraced(function* (ctx) {
          const models = yield* Model.Service
          return yield* response(
            models.available(ctx.query.types).pipe(Effect.map((entries) => entries.map(catalogEntry))),
          )
        }),
      )
      .handle(
        "model.default",
        Effect.fnUntraced(function* () {
          const models = yield* Model.Service
          return yield* response(models.default().pipe(Effect.map((model) => model && catalogEntry(model))))
        }),
      )
  }),
)
