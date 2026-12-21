// 模型响应 usage 观察器：旁路解析上游 JSON / SSE 响应中的 token 回执，
// 不改变透传字节，也不因解析异常中断响应。规格见 specs/huilima/gateway-usage-statistics.md。
// 持久化与结算在 model-usage.mjs / model-api.mjs；本模块只负责解析与交付。
// 归一按已接入协议专属字段进行；未支持 usage 解析的协议只记请求，token 恒为未知。

const MAX_USAGE_JSON_BYTES = 8 * 1024 * 1024;
const MAX_USAGE_EVENT_CHARS = 2 * 1024 * 1024;

const validCount = (value) => Number.isSafeInteger(value) && value >= 0;
const ABSENT = { absent: true };

// 读取已知字段：缺失与无效分开表达。字段存在但不是安全非负整数时整份回执无效，
// 对应规格「必需字段无效、缺失或超限则视作该回执无效，不采纳其 token」。
function readField(source, path) {
  let current = source;
  for (const key of path) {
    if (!current || typeof current !== "object") return ABSENT;
    current = current[key];
  }
  if (current === undefined || current === null) return ABSENT;
  return validCount(current) ? { value: current } : { invalid: true };
}

function receipt(input, output, cacheRead, cacheCreation) {
  if (input.invalid || output.invalid || cacheRead.invalid || cacheCreation.invalid)
    return undefined;
  if (input.absent || output.absent) return undefined;
  return {
    inputTokens: input.value,
    outputTokens: output.value,
    cacheReadInputTokens: cacheRead.absent ? 0 : cacheRead.value,
    cacheCreationInputTokens: cacheCreation.absent ? 0 : cacheCreation.value,
    // 显式零也说明上游报告了缓存字段，应计入 cache_usage_request_count；
    // 字段完全缺失才是缓存未知。
    cacheUsageKnown: !cacheRead.absent || !cacheCreation.absent,
  };
}

// Anthropic messages 只认原生字段名，不接受 OpenAI 别名。原生 input_tokens 是
// 未缓存输入，归一输入 = 未缓存输入 + 读/建缓存，各计一次；缓存字段同时保留为
// 输入 breakdown，不重复相加。只采纳显式字段，不以 total 等推算。
function anthropicReceipt(usage) {
  const input = readField(usage, ["input_tokens"]);
  const output = readField(usage, ["output_tokens"]);
  const cacheRead = readField(usage, ["cache_read_input_tokens"]);
  const cacheCreation = readField(usage, ["cache_creation_input_tokens"]);
  const base = receipt(input, output, cacheRead, cacheCreation);
  if (!base) return undefined;
  return {
    ...base,
    inputTokens:
      base.inputTokens +
      (cacheRead.absent ? 0 : cacheRead.value) +
      (cacheCreation.absent ? 0 : cacheCreation.value),
  };
}

// OpenAI chat-completions：prompt_tokens 已含缓存命中，cached_tokens 只作 breakdown。
function chatCompletionsReceipt(usage) {
  return receipt(
    readField(usage, ["prompt_tokens"]),
    readField(usage, ["completion_tokens"]),
    readField(usage, ["prompt_tokens_details", "cached_tokens"]),
    ABSENT,
  );
}

// OpenAI responses：input_tokens 已含缓存命中，cached_tokens 只作 breakdown。
function responsesReceipt(usage) {
  return receipt(
    readField(usage, ["input_tokens"]),
    readField(usage, ["output_tokens"]),
    readField(usage, ["input_tokens_details", "cached_tokens"]),
    ABSENT,
  );
}

// Gemini usageMetadata：只采纳显式字段；缺少 candidatesTokenCount 时不以
// totalTokenCount 推算输出（规格：不推算、不估算）。cachedContentTokenCount
// 显式存在时记为输入 breakdown。
function geminiReceipt(metadata) {
  return receipt(
    readField(metadata, ["promptTokenCount"]),
    readField(metadata, ["candidatesTokenCount"]),
    readField(metadata, ["cachedContentTokenCount"]),
    ABSENT,
  );
}

// 协议专属归一：未接入或无明确 usage 形状的协议返回 undefined，只记请求。
function normalizeUsage(protocol, value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  if (protocol === "messages") return anthropicReceipt(value);
  if (protocol === "gemini") return geminiReceipt(value);
  if (protocol === "chat-completions") return chatCompletionsReceipt(value);
  if (protocol === "responses") return responsesReceipt(value);
  return undefined;
}

// 只扫描各协议已知的 usage 位置，不做深度遍历：响应中其他协议/字段不得被当作 usage。
const USAGE_LOCATIONS = {
  messages: (value) => [value.usage],
  "chat-completions": (value) => [value.usage],
  responses: (value) => [value.usage, value.response?.usage],
  gemini: (value) => [value.usageMetadata],
};

function extractUsage(protocol, value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const locations = USAGE_LOCATIONS[protocol];
  if (!locations) return undefined;
  for (const candidate of locations(value)) {
    const normalized = normalizeUsage(protocol, candidate);
    if (normalized) return normalized;
  }
  return undefined;
}

// 流内错误事件/包络才计为 failure；传输层错误由调用方的 pipeline 失败路径处理。
function reportsInBandError(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  if (payload.type === "error" || payload.type === "response.failed") return true;
  const error = payload.error;
  return Boolean(error && typeof error === "object" && !Array.isArray(error));
}

// OpenAI chat-completions 的完成块：专用 usage 块（choices 为空或缺失）或带
// finish_reason 的末块。中途块即使携带 usage 也不是协议完成事件，不采纳。
function isChatCompletionChunk(payload) {
  const choices = payload.choices;
  if (choices === undefined || choices === null) return true;
  if (!Array.isArray(choices)) return false;
  return (
    choices.length === 0 ||
    choices.some((choice) => choice && typeof choice === "object" && choice.finish_reason != null)
  );
}

// 按协议正常终态采纳 usage：messages 走 message_start/delta/stop 状态机（见调用处）；
// responses 只认 completed/incomplete 终态事件；chat-completions 只认完成块；
// gemini 采纳最后一个显式 usageMetadata；未支持协议不采纳。中断流不得把部分
// 回执当作完整 token。
function terminalUsage(protocol, payload, event) {
  if (protocol === "responses") {
    const type = payload.type ?? event;
    if (type !== "response.completed" && type !== "response.incomplete") return undefined;
    return responsesReceipt(payload.response?.usage);
  }
  if (protocol === "chat-completions") {
    if (!payload.usage || !isChatCompletionChunk(payload)) return undefined;
    return chatCompletionsReceipt(payload.usage);
  }
  if (protocol === "gemini") return geminiReceipt(payload.usageMetadata);
  return undefined;
}

// 解析单条 SSE 记录：按字段语义提取 event 与 data，支持多行 data、注释与 CRLF。
function parseSseRecord(record) {
  let event;
  const dataLines = [];
  for (const line of record.split(/\r?\n/)) {
    if (!line || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    else if (field === "data") dataLines.push(value);
  }
  const data = dataLines.join("\n");
  if (!data || data === "[DONE]") return { event, payload: undefined };
  try {
    return { event, payload: JSON.parse(data) };
  } catch {
    return { event, payload: undefined };
  }
}

// 非流式 JSON 响应体：只接受有界限的字节，超限或畸形一律返回 undefined。
export function usageFromModelJson(bytes, protocol) {
  if (!bytes?.byteLength || bytes.byteLength > MAX_USAGE_JSON_BYTES) return undefined;
  let value;
  try {
    value = JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch {
    return undefined;
  }
  return extractUsage(protocol, value);
}

// 包装上游响应流：逐块透传原始 chunk（保持对象标识与背压），同时旁路解析 usage。
// getUsage()/getOutcome() 在流自然结束（或提前关闭）后交付；失败只报告上游明确
// 声明的流内错误，解析故障一律 fail-open 为「未知」。
export function observeModelResponse(source, protocol, contentType) {
  const media = String(contentType ?? "")
    .split(";", 1)[0]
    .trim()
    .toLowerCase();
  const sse = media === "text/event-stream";
  const json = media === "application/json";
  let usage;
  let outcome;
  const markFailure = () => {
    outcome ??= "failure";
  };
  // messages 的输入与缓存字段来自 message_start，最终 output_tokens 来自 message_delta；
  // 合并后只归一一次，避免把两者的 output_tokens 相加，也避免读/建缓存重复计入。
  const state = {
    messageStart: undefined,
    messageDelta: undefined,
    deltaSeen: false,
    stopSeen: false,
    latest: undefined,
  };

  const inspectPayload = (payload, event) => {
    // 上游可只在 SSE 的 event 字段报告失败，data 中无需重复 type。
    if (event === "error" || event === "response.failed") markFailure();
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;
    if (reportsInBandError(payload)) markFailure();
    if (protocol === "messages") {
      const type = payload.type ?? event;
      if (type === "message_start" && payload.message?.usage)
        state.messageStart = payload.message.usage;
      else if (type === "message_delta" && payload.usage) {
        state.messageDelta = payload.usage;
        state.deltaSeen = true;
      } else if (type === "message_stop") state.stopSeen = true;
      return;
    }
    const normalized = terminalUsage(protocol, payload, event);
    if (normalized) state.latest = normalized;
  };

  async function* body() {
    if (!sse && !json) {
      // 音频、图像等二进制响应没有可解析回执，只透传。
      for await (const chunk of source ?? []) yield chunk;
      return;
    }
    const decoder = new TextDecoder();
    let pending = "";
    let discardingEvent = false;
    // 最长的空行分隔符是 CRLF CRLF，跨块时最多需保留前三个字符。
    const boundary = /\r?\n\r?\n/g;
    const boundaryOverlap = 3;
    let jsonBytes = 0;
    const jsonChunks = [];
    try {
      for await (const chunk of source ?? []) {
        if (sse) {
          try {
            boundary.lastIndex = Math.max(0, pending.length - boundaryOverlap);
            pending += decoder.decode(chunk, { stream: true });
            let start = 0;
            let match;
            while ((match = boundary.exec(pending))) {
              if (!discardingEvent && match.index - start <= MAX_USAGE_EVENT_CHARS) {
                const { event, payload } = parseSseRecord(pending.slice(start, match.index));
                inspectPayload(payload, event);
              }
              start = boundary.lastIndex;
              discardingEvent = false;
            }
            pending = pending.slice(start);
            // 超限后一直跳过同一事件的尾部，直到识别出完整空行。
            if (pending.length > MAX_USAGE_EVENT_CHARS + boundaryOverlap) discardingEvent = true;
            if (discardingEvent) pending = pending.slice(-boundaryOverlap);
          } catch {
            // 观察器内部异常不得中断透传。
          }
        } else if (jsonBytes <= MAX_USAGE_JSON_BYTES) {
          jsonBytes += typeof chunk?.byteLength === "number" ? chunk.byteLength : 0;
          if (jsonBytes <= MAX_USAGE_JSON_BYTES) jsonChunks.push(chunk);
          // 超过上限后不再保留正文，避免观察器持有整个响应体。
          else jsonChunks.length = 0;
        }
        yield chunk;
      }
    } finally {
      try {
        if (sse) {
          // 流结束后补齐解码，并检查最后一条可能没有空行收尾的记录。
          pending += decoder.decode();
          if (!discardingEvent && pending.length <= MAX_USAGE_EVENT_CHARS && pending.trim()) {
            const { event, payload } = parseSseRecord(pending);
            inspectPayload(payload, event);
          }
          pending = "";
          if (protocol === "messages") {
            // 只有 message_delta 或 message_stop 到达才算回执完整；仅有
            // message_start 的中断流按规格记为 token 未知。
            if (state.deltaSeen || state.stopSeen)
              usage = anthropicReceipt({ ...state.messageStart, ...state.messageDelta });
          } else if (state.latest) usage = state.latest;
        } else if (jsonChunks.length > 0) {
          const value = JSON.parse(Buffer.concat(jsonChunks, jsonBytes).toString("utf8"));
          if (reportsInBandError(value)) markFailure();
          usage = extractUsage(protocol, value);
        }
        // 结算后释放正文引用。
        jsonChunks.length = 0;
      } catch {
        // 畸形或不完整的最后事件只会造成 token 未知。
      }
    }
  }

  return { body: body(), getUsage: () => usage, getOutcome: () => outcome };
}
