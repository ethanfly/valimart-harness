# Per-model options for company model endpoints

## Ownership and data contract

The gateway registry owns `endpoint.modelOptions`: a JSON object keyed by **raw upstream model ID** (not public collision aliases). Each value accepts only:

```json
{
  "contextWindow": 131072,
  "maxOutputTokens": 8192,
  "reasoningLevels": ["default", "low", "medium", "high"],
  "defaultReasoningLevel": "medium",
  "supportsImage": true
}
```

- Token counts are positive safe integers when set; `0` or `undefined` removes the corresponding override during normalization. Negative/fractional/unsafe values and form strings are rejected. Output cannot exceed a configured context window when both overrides remain set.
- Chat Completions/Responses recognize model-dependent levels (including `max` in current official docs). Recognized levels: `default`, `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`. These are administrative declarations of actual endpoint support, not automatic capability detection.
- Missing/empty reasoning levels means only `default`. `default` always remains selectable and emits **no reasoning fields**. A non-default default must be among explicitly configured levels.
- Messages supports only `default`, `low`, `medium`, `high`, `xhigh`, `max` here. It maps effort, not legacy token-budget thinking. Unsupported levels for any configured protocol are rejected on registry write, never silently transmitted. Images-only endpoints cannot declare reasoning.
- `imageOnly` is optional and only accepts `true` when set. Its routing semantics are defined in [model-endpoints.md](model-endpoints.md).
- `supportsImage` is optional and accepts only a boolean. Administrators declare whether the model accepts image input on its advertised chat protocols. Missing or `false` means image input is off. The model row saves this setting in the same revision-checked update as its other options. A legacy form that omits the control preserves the setting. Keep the setting with the model if its chat protocols are temporarily unavailable or it is marked image-only.
- `parseModelOptions(text)` parses/validates the JSON textarea; empty string means `{}`. Unknown fields, invalid IDs, limits, levels, defaults or malformed JSON throw a fixed validation error without echoing input. Export constants for admin UI; `modelOptions` omitted in registry updates preserves previous metadata; explicit `{}` clears.
- For backward compatibility, registry read projections omit `modelOptions` when empty (consumers use `entry.modelOptions ?? {}`). Persist in `model_endpoints.model_options TEXT NOT NULL DEFAULT '{}'`; migrate existing tables transactionally and idempotently without losing keys/models/identities or tenant isolation.

## Catalog and client

`/v1/models` publishes effective `contextWindow`, `maxOutputTokens`, configured `reasoningLevels` and `defaultReasoningLevel`, never endpoint keys or private config. Chat entries also publish `supportsImage` as an explicit boolean, including for public aliases and discovered models. Images-only entries omit this field. Effective capacities are resolved independently per field: per-model override → enterprise `defaultModelStore.getLimits()` → upstream `context_window`/`max_output_tokens`. Effective max output is capped at a known effective context window; missing metadata stays unspecified for the existing client fallback. Existing store test doubles without `getLimits` remain compatible. Explicit registered model IDs retain matching upstream metadata; absent explicit IDs still publish configured overrides. An explicit endpoint `models: []` publishes no models; `null` retains legacy automatic discovery. Probe failure retains fail-closed readiness/no models. Admin-only `catalog.entries("admin")` additionally projects `endpoint` and `rawId` for per-model forms; plain/chat views keep these private.

Directory refresh → provider source snapshot → existing ModelConfig options → existing adapter request mapper. The client validates metadata defensively, exposes reasoning options through the existing model selector, and uses configured default in gateway defaultSelection. The configured default is ordered last because the existing active model-selection completion selects the last option. Existing saved valid selections remain user-owned. Missing token metadata retains existing desktop fallbacks (32,768 context / 4,096 max output).

The employee model source maps a literal `supportsImage: true` to `ModelConfig.properties.inputFormat.supportsImage`. Missing or malformed values from the directory map to `false`. The existing media projection retains supported attachments and uses the existing text placeholder for unsupported images, including images in earlier turns. Text-to-image continues to use the separate configured image generation tool and the client's PNG preview.

```mermaid
sequenceDiagram
    participant Admin as Admin model row
    participant Gateway as Gateway registry and catalog
    participant Host as Employee Host and Agent
    participant Upstream as Registered chat endpoint
    Admin->>Gateway: Save model options with the endpoint revision
    Gateway->>Gateway: Persist options and invalidate the catalog
    Host->>Gateway: Read the current authenticated catalog
    Gateway-->>Host: Public model ID, protocol and supportsImage
    Host->>Host: Refresh ModelConfig and project the turn's media
    Host->>Gateway: Submit conversation through the employee relay
    Gateway->>Upstream: Forward the protocol request
```

Desktop and phone remote control use the same target Host's model selection and directory. An accepted turn continues with its captured model configuration. The next provider refresh picks up saved changes without changing the public model ID, conversation history, or existing stream and replay boundaries.

Wire mapping:

- Chat Completions: `reasoning_effort: level`.
- Responses: `reasoning: {effort: level}`.
- Messages: `output_config: {effort: level}` only. No inferred `thinking.type`, budget_tokens, or model-name heuristics. Admin must declare actual upstream effort support; older Messages models without effort keep `default` only.
- `default`: no reasoning field for all protocols, not a literal upstream effort value. Non-default default is chosen only for initial gateway defaultSelection; deliberately choosing `default` still leaves upstream alone.

## Enterprise capacity defaults

`defaultModelStore(db, tenantId)` also owns `getLimits() → {contextWindow?, maxOutputTokens?}` and `setLimits({contextWindow?, maxOutputTokens?})`. The setter replaces both fields, with `0`/`undefined` meaning removal; `{}` clears both. `normalizeModelCapacityDefaults(value)` from `model-options.mjs` exports the same strict numeric/schema validation for administrator handlers (form strings must first be parsed by that handler). If both limits are set, output must not exceed context. Validation completes before any write.

Persist limits independently in tenant-scoped `model_capacity_defaults(tenant, context_window, max_output_tokens)`. Initializing the store adds this table without changing legacy `model_defaults` rows or the `get()/set(modelId|null)` contract; clearing/changing the default model ID does not clear/change capacities, and vice versa. New tables can be initialized repeatedly and limits survive database close/reopen. After writing limits the owning administrator handler invalidates the catalog, as for other model configuration changes.

## Context accounting (current behavior, not a new tokenizer)

Model contextWindow is capacity, not consumed tokens. Agent compaction subtracts an output reserve and safety buffer from that capacity; actual provider usage plus estimated increments is preferred where available, otherwise text/messages are estimated. UI usage follows the existing accounting; this feature changes capacity metadata and output bounds, not tokenization or usage billing. The runtime does not discover arbitrary models' true limits from their names. Overrides must match the actual service.

With model context `C` and max output `M`, the existing `core/compact/policy.ts` reserve is `min(M, max(21000, floor(C * 0.08)))`, capped at `C` by the effective context calculation. The default safety buffer is 13000; compaction threshold is `max(0, C - reserve - 13000)` when enabled and enough history exists. For the legacy company fallback C=32768/M=4096 this is 15672 tokens, **not** 32K of user text.

The committed provider usage baseline is `contextUsageTokens ?? inputTokens`; estimated tokens of messages after that baseline are added (`runtime/methods/compact.ts`). The compaction fallback estimator sums per-message `ceil((content chars + tool-call name/input JSON chars) / 3)`, retaining reasoning text in content. Section construction's separate `context/utils.ts` estimator additionally weights Chinese characters twice; do not mistake it for the compaction estimator or billing tokens.

## Acceptance

1. Parse valid/empty JSON; reject unknown fields, unsupported protocol levels, invalid IDs/counts/defaults with no input echo.
2. Fresh registry and legacy schema migration preserve credentials/models/IDs, store/reload options, isolate tenants; omitted metadata stays intact and `{}` clears it.
3. Catalog preserves upstream limits for explicit IDs, applies per-model overrides including aliased collisions, publishes configured defaults without secrets.
4. Real provider directory → ModelConfig → outgoing request regression for all three protocols; `default` omits fields, configured levels/defaults and token bounds visible; malformed metadata fails safe.
5. The model row saves both image-input states, then reads them back after refresh. A stale form cannot overwrite a newer edit. Untouched models and older registries default to off. Each public model receives its own boolean, and image-only models stay out of the chat selector.
6. In desktop chat, paste a PNG with the flag on and off. Capture the upstream model ID and assert that on sends image content and off uses the existing text placeholder. In CLI regression, check that missing or malformed flags leave image input off and turning the option off for the same model ID refreshes its runtime capability. Exercise separate text-to-image routing with the existing company tool case.
7. Targeted gateway and client acceptance, typecheck, lint and architecture checks.

## Primary semantics references

Verified 2026-11-30: OpenAI official reasoning guide (`developers.openai.com/api/docs/guides/reasoning`) documents Responses `reasoning.effort` and Chat `reasoning_effort`, with model-dependent accepted values. Anthropic official effort guide (`platform.claude.com/docs/en/build-with-claude/effort`) documents `output_config.effort`, separate from thinking configuration. No model-name-based support claim is made.
