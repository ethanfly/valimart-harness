// Per-model metadata is keyed by the raw upstream ID, before public alias assignment.
export const MODEL_REASONING_LEVELS = Object.freeze([
  "default",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);
export const MODEL_REASONING_LEVELS_BY_PROTOCOL = Object.freeze({
  "chat-completions": MODEL_REASONING_LEVELS,
  responses: MODEL_REASONING_LEVELS,
  messages: Object.freeze(["default", "low", "medium", "high", "xhigh", "max"]),
  images: Object.freeze(["default"]),
});
export const MODEL_OPTION_FIELDS = Object.freeze([
  "contextWindow",
  "maxOutputTokens",
  "reasoningLevels",
  "defaultReasoningLevel",
  "imageOnly",
  "supportsImage",
]);
const INVALID = "模型选项无效。请检查模型 ID、容量限制、思考等级及图片输入设置。";
const MAX_OPTIONS_BYTES = 1024 * 1024;
const positiveInt = (value) => Number.isSafeInteger(value) && value > 0;
const record = (value) => value && typeof value === "object" && !Array.isArray(value);
const validId = (value) =>
  value.length > 0 && value.length <= 512 && value === value.trim() && !/\p{Cc}/u.test(value);

/** Shared capacity contract: zero/undefined removes an override; no form-string coercion. */
export function normalizeModelCapacityDefaults(value) {
  if (
    !record(value) ||
    Object.keys(value).some((field) => !["contextWindow", "maxOutputTokens"].includes(field))
  )
    throw new Error(INVALID);
  const result = {};
  for (const field of ["contextWindow", "maxOutputTokens"]) {
    const count = value[field];
    if (count === undefined || count === 0) continue;
    if (!positiveInt(count)) throw new Error(INVALID);
    result[field] = count;
  }
  if (result.contextWindow !== undefined && result.maxOutputTokens > result.contextWindow)
    throw new Error(INVALID);
  return result;
}

/** Validate and copy JSON-compatible metadata. Omitted options are handled by the registry. */
export function normalizeModelOptions(value, protocols) {
  if (!record(value) || Object.keys(value).length > 4096) throw new Error(INVALID);
  const result = Object.fromEntries(
    Object.entries(value).map(([id, options]) => {
      if (
        !validId(id) ||
        !record(options) ||
        Object.keys(options).some((field) => !MODEL_OPTION_FIELDS.includes(field))
      )
        throw new Error(INVALID);
      const {
        contextWindow, maxOutputTokens, reasoningLevels, defaultReasoningLevel, imageOnly, supportsImage,
      } = options;
      if (imageOnly !== undefined && imageOnly !== true) throw new Error(INVALID);
      if (supportsImage !== undefined && typeof supportsImage !== "boolean") throw new Error(INVALID);
      const capacity = normalizeModelCapacityDefaults({ contextWindow, maxOutputTokens });
      if (
        reasoningLevels !== undefined &&
        (!Array.isArray(reasoningLevels) ||
          reasoningLevels.length > MODEL_REASONING_LEVELS.length ||
          reasoningLevels.some((level) => !MODEL_REASONING_LEVELS.includes(level)))
      )
        throw new Error(INVALID);
      const levels = [...new Set(["default", ...(reasoningLevels ?? [])])];
      if (defaultReasoningLevel !== undefined && !levels.includes(defaultReasoningLevel))
        throw new Error(INVALID);
      // A multi-protocol model must accept its declared levels through every offered chat protocol.
      const chatProtocols = protocols?.filter((protocol) => protocol !== "images");
      if (
        chatProtocols &&
        levels.some((level) =>
          (chatProtocols.length ? chatProtocols : ["images"]).some(
            (protocol) => !MODEL_REASONING_LEVELS_BY_PROTOCOL[protocol]?.includes(level),
          ),
        )
      )
        throw new Error(INVALID);
      return [
        id,
        {
          ...capacity,
          ...(reasoningLevels === undefined ? {} : { reasoningLevels: levels }),
          ...(defaultReasoningLevel === undefined ? {} : { defaultReasoningLevel }),
          ...(imageOnly ? { imageOnly } : {}),
          ...(supportsImage === undefined ? {} : { supportsImage }),
        },
      ];
    }),
  );
  if (Buffer.byteLength(JSON.stringify(result)) > MAX_OPTIONS_BYTES) throw new Error(INVALID);
  return result;
}

/** Empty form text explicitly clears all overrides. Missing form input must not call this. */
export function parseModelOptions(text) {
  if (typeof text !== "string" || Buffer.byteLength(text) > MAX_OPTIONS_BYTES)
    throw new Error(INVALID);
  try {
    return normalizeModelOptions(text.trim() ? JSON.parse(text) : {});
  } catch {
    throw new Error(INVALID);
  }
}
