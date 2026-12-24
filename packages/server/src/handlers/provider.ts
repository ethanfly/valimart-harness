import { Provider } from "@opencode/core/provider"
import { ProviderNotFoundError } from "@opencode/protocol/errors"
import { isValimartProvider } from "@opencode/util/product"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"
import { response } from "../location"

function catalogEntry(provider: Provider.Info) {
  if (!isValimartProvider(provider.id)) return provider
  const { settings, headers, body, ...entry } = provider
  return entry
}

export const ProviderHandler = HttpApiBuilder.group(Api, "server.provider", (handlers) =>
  Effect.gen(function* () {
    return handlers
      .handle(
        "provider.list",
        Effect.fnUntraced(function* () {
          const providers = yield* Provider.Service
          return yield* response(providers.available().pipe(Effect.map((entries) => entries.map(catalogEntry))))
        }),
      )
      .handle(
        "provider.get",
        Effect.fnUntraced(function* (ctx) {
          const providers = yield* Provider.Service
          const provider = yield* providers.get(ctx.params.providerID)
          if (!provider)
            return yield* new ProviderNotFoundError({
              providerID: ctx.params.providerID,
              message: `Provider not found: ${ctx.params.providerID}`,
            })
          return yield* response(Effect.succeed(catalogEntry(provider)))
        }),
      )
  }),
)
