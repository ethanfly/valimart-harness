import assert from "node:assert/strict";
import test from "node:test";
import { observeModelResponse, usageFromModelJson } from "../model-usage-response.mjs";

const encode = (value) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value));

async function* chunkSource(chunks) {
  for (const chunk of chunks) yield chunk;
}

// 按固定字节切片模拟真实上游的分片，覆盖事件截断与多字节字符跨块。
function splitBytes(bytes, size) {
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += size)
    chunks.push(bytes.subarray(offset, offset + size));
  return chunks;
}

async function collect(iterable) {
  const chunks = [];
  for await (const chunk of iterable) chunks.push(chunk);
  return chunks;
}

// 消费完整个响应流后返回观察器与透传结果，模拟网关结算点读取时机的上游行为。
async function observe(chunks, protocol, contentType) {
  const observer = observeModelResponse(chunkSource(chunks), protocol, contentType);
  const passed = await collect(observer.body);
  return { observer, passed };
}

const CHAT_SSE = [
  'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"gpt-4o","choices":[{"index":0,"delta":{"role":"assistant","content":"你"},"finish_reason":null}]}\n\n',
  'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"gpt-4o","choices":[{"index":0,"delta":{"content":"好"},"finish_reason":"stop"}]}\n\n',
  'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"gpt-4o","choices":[],"usage":{"prompt_tokens":11,"completion_tokens":7,"total_tokens":18,"prompt_tokens_details":{"cached_tokens":0,"audio_tokens":0},"completion_tokens_details":{"reasoning_tokens":0}}}\n\n',
  "data: [DONE]\n\n",
].join("");

const RESPONSES_SSE = [
  'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_1","status":"in_progress"}}\n\n',
  'event: response.output_item.added\ndata: {"type":"response.output_item.added","output_index":0,"item":{"id":"msg_1","type":"message"}}\n\n',
  'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_1","status":"completed","usage":{"input_tokens":10,"output_tokens":5,"total_tokens":15,"input_tokens_details":{"cached_tokens":8}}}}\n\n',
].join("");

const MESSAGES_SSE = [
  'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","content":[],"model":"claude-x","usage":{"input_tokens":100,"cache_creation_input_tokens":50,"cache_read_input_tokens":20,"output_tokens":1}}}\n\n',
  'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"text":"模型输出"}}\n\n',
  'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":42}}\n\n',
  'event: message_stop\ndata: {"type":"message_stop"}\n\n',
].join("");

test("usageFromModelJson 解析 OpenAI chat JSON usage 与缓存明细", () => {
  const usage = usageFromModelJson(
    encode({
      id: "chatcmpl-1",
      choices: [{ index: 0, message: { role: "assistant", content: "好" }, finish_reason: "stop" }],
      usage: {
        prompt_tokens: 11,
        completion_tokens: 7,
        total_tokens: 18,
        prompt_tokens_details: { cached_tokens: 4, audio_tokens: 0 },
        completion_tokens_details: { reasoning_tokens: 2 },
      },
    }),
    "chat-completions",
  );
  assert.deepEqual(usage, {
    inputTokens: 11,
    outputTokens: 7,
    cacheReadInputTokens: 4,
    cacheCreationInputTokens: 0,
    cacheUsageKnown: true,
  });
});

test("usageFromModelJson 解析 Anthropic usage，显式零计入已知缓存", () => {
  const usage = usageFromModelJson(
    encode({
      id: "msg_1",
      type: "message",
      role: "assistant",
      usage: {
        input_tokens: 100,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
        output_tokens: 42,
      },
    }),
    "messages",
  );
  assert.deepEqual(usage, {
    inputTokens: 100,
    outputTokens: 42,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheUsageKnown: true,
  });
});

test("usageFromModelJson 解析 Responses 嵌套 usage 与 Gemini usageMetadata", () => {
  const responses = usageFromModelJson(
    encode({
      response: {
        id: "resp_1",
        usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 8 } },
      },
    }),
    "responses",
  );
  assert.deepEqual(responses, {
    inputTokens: 10,
    outputTokens: 5,
    cacheReadInputTokens: 8,
    cacheCreationInputTokens: 0,
    cacheUsageKnown: true,
  });
  const gemini = usageFromModelJson(
    encode({
      usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 8, totalTokenCount: 20 },
    }),
    "gemini",
  );
  assert.deepEqual(gemini, {
    inputTokens: 12,
    outputTokens: 8,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheUsageKnown: false,
  });
});

test("usageFromModelJson 采纳 Gemini 显式 cachedContentTokenCount 为缓存 breakdown", () => {
  const gemini = usageFromModelJson(
    encode({
      usageMetadata: {
        promptTokenCount: 12,
        candidatesTokenCount: 8,
        cachedContentTokenCount: 6,
        totalTokenCount: 20,
      },
    }),
    "gemini",
  );
  assert.deepEqual(gemini, {
    inputTokens: 12,
    outputTokens: 8,
    cacheReadInputTokens: 6,
    cacheCreationInputTokens: 0,
    cacheUsageKnown: true,
  });
});

test("usageFromModelJson 缺少 candidatesTokenCount 时不以 totalTokenCount 推算输出", () => {
  // 规格：只采纳显式字段，不推算。缺少候选计数即输出未知，整份回执无效。
  const gemini = usageFromModelJson(
    encode({ usageMetadata: { promptTokenCount: 12, totalTokenCount: 20 } }),
    "gemini",
  );
  assert.equal(gemini, undefined);
});

test("usageFromModelJson 按协议专属字段归一，不跨协议混用", () => {
  // chat-completions 只认 prompt_tokens/completion_tokens，Anthropic 字段不得混入。
  assert.equal(
    usageFromModelJson(
      encode({ usage: { input_tokens: 1, output_tokens: 2 } }),
      "chat-completions",
    ),
    undefined,
  );
  // responses 只认 input_tokens/output_tokens，OpenAI chat 字段不得混入。
  assert.equal(
    usageFromModelJson(encode({ usage: { prompt_tokens: 1, completion_tokens: 2 } }), "responses"),
    undefined,
  );
  // Gemini 字段只在 gemini 协议下采纳，chat-completions 协议不解析。
  assert.equal(
    usageFromModelJson(
      encode({ usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 2 } }),
      "chat-completions",
    ),
    undefined,
  );
});

test("usageFromModelJson 未支持协议只记请求，不解析任何 usage", () => {
  for (const protocol of ["images", "interactions", "video", "audio", "muse"]) {
    assert.equal(
      usageFromModelJson(encode({ usage: { prompt_tokens: 9, completion_tokens: 9 } }), protocol),
      undefined,
      protocol,
    );
    assert.equal(
      usageFromModelJson(
        encode({ usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 9 } }),
        protocol,
      ),
      undefined,
      protocol,
    );
  }
});

test("usageFromModelJson 拒绝无效字段与缺失的必需字段", () => {
  const invalid = [
    { usage: { prompt_tokens: 10, completion_tokens: "7" } },
    { usage: { prompt_tokens: -1, completion_tokens: 7 } },
    { usage: { prompt_tokens: 10.5, completion_tokens: 7 } },
    {
      usage: {
        prompt_tokens: 10,
        completion_tokens: 7,
        prompt_tokens_details: { cached_tokens: -2 },
      },
    },
    { usage: { prompt_tokens: 10 } },
    { usage: { completion_tokens: 7 } },
    { usage: {} },
    { usage: null },
    { usage: [1, 2] },
    {},
    { error: { message: "bad", type: "server_error" } },
  ];
  for (const value of invalid)
    assert.equal(
      usageFromModelJson(encode(value), "chat-completions"),
      undefined,
      JSON.stringify(value),
    );
  // messages 协议只认 Anthropic 字段名，OpenAI 字段不得混入。
  assert.equal(
    usageFromModelJson(encode({ usage: { prompt_tokens: 1, completion_tokens: 2 } }), "messages"),
    undefined,
  );
});

test("usageFromModelJson 不把任意嵌套字段当作 usage", () => {
  assert.equal(
    usageFromModelJson(
      encode({ meta: { usage: { prompt_tokens: 9, completion_tokens: 9 } } }),
      "chat-completions",
    ),
    undefined,
  );
  assert.equal(
    usageFromModelJson(
      encode({ data: [{ usage: { prompt_tokens: 9, completion_tokens: 9 } }] }),
      "images",
    ),
    undefined,
  );
  assert.equal(
    usageFromModelJson(
      encode({ choices: [{ usage: { prompt_tokens: 9, completion_tokens: 9 } }] }),
      "chat-completions",
    ),
    undefined,
  );
});

test("usageFromModelJson 忽略超限、畸形与空正文", () => {
  assert.equal(
    usageFromModelJson(
      encode({
        padding: "x".repeat(8 * 1024 * 1024),
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      }),
      "chat-completions",
    ),
    undefined,
  );
  assert.equal(usageFromModelJson(encode("{not json"), "chat-completions"), undefined);
  assert.equal(usageFromModelJson(new Uint8Array(0), "chat-completions"), undefined);
  assert.equal(usageFromModelJson(undefined, "chat-completions"), undefined);
});

test("observeModelResponse 解析真实 chat 流：裸最终 usage 块与 [DONE]", async () => {
  const raw = encode(CHAT_SSE);
  const { observer, passed } = await observe(
    splitBytes(raw, 64),
    "chat-completions",
    "text/event-stream",
  );
  assert.equal(Buffer.concat(passed).equals(raw), true);
  assert.deepEqual(observer.getUsage(), {
    inputTokens: 11,
    outputTokens: 7,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheUsageKnown: true,
  });
  assert.equal(observer.getOutcome(), undefined);
});

test("observeModelResponse 原样透传分块并保持对象标识", async () => {
  const chunks = [
    Buffer.from('data: {"choices":[{"delta":{"content":"你"}}]}\n\n'),
    Buffer.from(
      'data: {"choices":[],"usage":{"prompt_tokens":2,"completion_tokens":1,"total_tokens":3}}\n\ndata: [DONE]\n\n',
    ),
  ];
  const observer = observeModelResponse(
    chunkSource(chunks),
    "chat-completions",
    "text/event-stream",
  );
  const passed = await collect(observer.body);
  assert.strictEqual(passed.length, chunks.length);
  assert.strictEqual(passed[0], chunks[0]);
  assert.strictEqual(passed[1], chunks[1]);
  assert.deepEqual(observer.getUsage(), {
    inputTokens: 2,
    outputTokens: 1,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheUsageKnown: false,
  });
});

test("observeModelResponse 支持 CRLF 分隔与未以空行收尾的完整事件", async () => {
  const crlf =
    'data: {"choices":[{"delta":{"content":"a"}}]}\r\n\r\ndata: {"choices":[],"usage":{"prompt_tokens":8,"completion_tokens":4,"total_tokens":12}}\r\n\r\ndata: [DONE]\r\n\r\n';
  const viaCrlf = await observe([encode(crlf)], "chat-completions", "text/event-stream");
  assert.deepEqual(viaCrlf.observer.getUsage(), {
    inputTokens: 8,
    outputTokens: 4,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheUsageKnown: false,
  });
  // 真实上游可能在最后一个事件后直接关闭连接，不再补空行。
  const unterminated =
    'data: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":2,"total_tokens":7}}\n';
  const viaEof = await observe([encode(unterminated)], "chat-completions", "text/event-stream");
  assert.deepEqual(viaEof.observer.getUsage(), {
    inputTokens: 5,
    outputTokens: 2,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheUsageKnown: false,
  });
});

test("observeModelResponse 解析 Responses completed 事件并识别 response.failed", async () => {
  const { observer, passed } = await observe(
    splitBytes(encode(RESPONSES_SSE), 48),
    "responses",
    "text/event-stream",
  );
  assert.equal(Buffer.concat(passed).equals(encode(RESPONSES_SSE)), true);
  assert.deepEqual(observer.getUsage(), {
    inputTokens: 10,
    outputTokens: 5,
    cacheReadInputTokens: 8,
    cacheCreationInputTokens: 0,
    cacheUsageKnown: true,
  });
  assert.equal(observer.getOutcome(), undefined);

  const failed = await observe(
    [
      encode(
        'event: response.failed\ndata: {"type":"response.failed","response":{"id":"resp_1","error":{"code":"server_error","message":"boom"}}}\n\n',
      ),
    ],
    "responses",
    "text/event-stream",
  );
  assert.equal(failed.observer.getOutcome(), "failure");
  assert.equal(failed.observer.getUsage(), undefined);

  const errorEvent = await observe(
    [encode('event: error\ndata: {"type":"error","error":{"message":"boom"}}\n\n')],
    "responses",
    "text/event-stream",
  );
  assert.equal(errorEvent.observer.getOutcome(), "failure");
});

test("observeModelResponse 归一 Anthropic message_start+delta+stop：输入=未缓存输入+读/建缓存各一次", async () => {
  const raw = encode(MESSAGES_SSE);
  const { observer, passed } = await observe(splitBytes(raw, 7), "messages", "text/event-stream");
  assert.equal(Buffer.concat(passed).equals(raw), true);
  // 归一输入 = 未缓存输入 100 + 读缓存 20 + 建缓存 50，各计一次；
  // output_tokens 取 message_delta 的最终累计值 42，而不是与 message_start 的 1 相加。
  assert.deepEqual(observer.getUsage(), {
    inputTokens: 170,
    outputTokens: 42,
    cacheReadInputTokens: 20,
    cacheCreationInputTokens: 50,
    cacheUsageKnown: true,
  });
  assert.equal(observer.getOutcome(), undefined);
});

test("observeModelResponse 对 Anthropic 流内错误报告 failure 且不交付残缺 usage", async () => {
  const raw = [
    'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":100,"cache_creation_input_tokens":0,"cache_read_input_tokens":0,"output_tokens":1}}}\n\n',
    'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n',
  ].join("");
  const { observer } = await observe([encode(raw)], "messages", "text/event-stream");
  assert.equal(observer.getOutcome(), "failure");
  assert.equal(observer.getUsage(), undefined);
});

test("observeModelResponse 在 message_delta 后缺少 message_stop 时仍交付 usage", async () => {
  const raw = [
    'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":7,"cache_creation_input_tokens":0,"cache_read_input_tokens":3,"output_tokens":1}}}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":9}}\n\n',
  ].join("");
  const { observer } = await observe([encode(raw)], "messages", "text/event-stream");
  // 归一输入 = 未缓存输入 7 + 读缓存 3 + 建缓存 0，各计一次。
  assert.deepEqual(observer.getUsage(), {
    inputTokens: 10,
    outputTokens: 9,
    cacheReadInputTokens: 3,
    cacheCreationInputTokens: 0,
    cacheUsageKnown: true,
  });
});

test("observeModelResponse 对只有 message_start 的中断流不交付 usage", async () => {
  const raw =
    'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":7,"cache_creation_input_tokens":0,"cache_read_input_tokens":0,"output_tokens":1}}}\n\n';
  const { observer, passed } = await observe([encode(raw)], "messages", "text/event-stream");
  assert.equal(Buffer.concat(passed).equals(encode(raw)), true);
  assert.equal(observer.getUsage(), undefined);
  assert.equal(observer.getOutcome(), undefined);
});

test("observeModelResponse 解析分块 JSON 正文并识别错误包络", async () => {
  const body = encode({
    id: "chatcmpl-1",
    choices: [],
    usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
  });
  const { observer, passed } = await observe(
    [body.subarray(0, 10), body.subarray(10)],
    "chat-completions",
    "application/json",
  );
  assert.equal(Buffer.concat(passed).equals(body), true);
  assert.deepEqual(observer.getUsage(), {
    inputTokens: 3,
    outputTokens: 2,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheUsageKnown: false,
  });
  assert.equal(observer.getOutcome(), undefined);

  const failed = await observe(
    [encode({ error: { message: "bad", type: "invalid_request_error" } })],
    "chat-completions",
    "application/json",
  );
  assert.equal(failed.observer.getOutcome(), "failure");
  assert.equal(failed.observer.getUsage(), undefined);
});

test("observeModelResponse 对超限 JSON 正文只透传不解析", async () => {
  const body = encode({
    padding: "x".repeat(8 * 1024 * 1024),
    usage: { prompt_tokens: 1, completion_tokens: 1 },
  });
  const { observer, passed } = await observe(
    splitBytes(body, 64 * 1024),
    "chat-completions",
    "application/json",
  );
  assert.equal(Buffer.concat(passed).equals(body), true);
  assert.equal(observer.getUsage(), undefined);
});

test("observeModelResponse 对畸形与截断事件保持透传且不产出 usage", async () => {
  const raw = [
    ": ping comment\n\n",
    'event: message_start\ndata: {"type":"message_start","message":{"usage":\n\n',
    'data: {"type":"message_delta","usage":{"output_tokens":',
  ].join("");
  const { observer, passed } = await observe(
    splitBytes(encode(raw), 5),
    "messages",
    "text/event-stream",
  );
  assert.equal(Buffer.concat(passed).equals(encode(raw)), true);
  assert.equal(observer.getUsage(), undefined);
  assert.equal(observer.getOutcome(), undefined);
});

test("named stream errors need no duplicate type in the payload", async () => {
  for (const event of ["error", "response.failed"]) {
    const { observer } = await observe(
      [encode(`event: ${event}\ndata: {"message":"unavailable"}\n\n`)],
      "responses",
      "text/event-stream",
    );
    assert.equal(observer.getOutcome(), "failure");
  }
});

test("a split oversized event cannot report usage through its trailing lines", async () => {
  const chunks = [
    encode(":" + "x".repeat(2 * 1024 * 1024 + 4)),
    encode('\ndata: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":2}}\r\n\r'),
    encode("\ndata: [DONE]\n\n"),
  ];
  const { observer, passed } = await observe(chunks, "chat-completions", "text/event-stream");
  assert.deepEqual(Buffer.concat(passed), Buffer.concat(chunks));
  assert.equal(observer.getUsage(), undefined);
});

test("observeModelResponse 忽略超大事件并在丢弃后继续解析后续事件", async () => {
  const huge = `data: {"choices":[{"delta":{"content":"${"x".repeat(2 * 1024 * 1024)}"}}]}\n\n`;
  const final =
    'data: {"choices":[],"usage":{"prompt_tokens":4,"completion_tokens":2,"total_tokens":6}}\n\ndata: [DONE]\n\n';
  const raw = encode(huge + final);
  const { observer, passed } = await observe(
    splitBytes(raw, 4096),
    "chat-completions",
    "text/event-stream",
  );
  assert.equal(Buffer.concat(passed).equals(raw), true);
  assert.deepEqual(observer.getUsage(), {
    inputTokens: 4,
    outputTokens: 2,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheUsageKnown: false,
  });
});

test("observeModelResponse 在流结束前不交付 usage，提前结束会关闭上游迭代", async () => {
  let closed = false;
  async function* upstream() {
    try {
      yield encode('data: {"choices":[{"delta":{"content":"a"}}]}\n\n');
      yield encode(
        'data: {"choices":[],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}\n\ndata: [DONE]\n\n',
      );
    } finally {
      closed = true;
    }
  }
  const observer = observeModelResponse(upstream(), "chat-completions", "text/event-stream");
  assert.equal(observer.getUsage(), undefined);
  assert.equal(observer.getOutcome(), undefined);
  for await (const chunk of observer.body) {
    assert.ok(chunk);
    break;
  }
  assert.equal(closed, true);
  assert.equal(observer.getUsage(), undefined);
});

test("observeModelResponse 让上游流错误原样传播", async () => {
  async function* upstream() {
    yield encode("data: hi\n\n");
    throw new Error("upstream reset");
  }
  const observer = observeModelResponse(upstream(), "chat-completions", "text/event-stream");
  await assert.rejects(collect(observer.body), /upstream reset/);
});

test("observeModelResponse 对非文本响应只透传，未支持协议只记请求不解析 usage", async () => {
  const chunks = [Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.from([1, 2, 3])];
  const observer = observeModelResponse(chunkSource(chunks), "images", "image/png");
  const passed = await collect(observer.body);
  assert.strictEqual(passed.length, chunks.length);
  assert.equal(observer.getUsage(), undefined);
  assert.equal(observer.getOutcome(), undefined);

  // images/interactions/video/audio 等未支持协议：请求照常透传，但 token 恒为未知。
  const raw =
    'data: {"choices":[],"usage":{"prompt_tokens":6,"completion_tokens":3,"total_tokens":9}}\n\ndata: [DONE]\n\n';
  for (const protocol of ["images", "interactions", "video", "audio", "muse"]) {
    const unsupported = await observe([encode(raw)], protocol, "text/event-stream");
    assert.equal(unsupported.observer.getUsage(), undefined, protocol);
    assert.equal(unsupported.observer.getOutcome(), undefined, protocol);
    assert.equal(Buffer.concat(unsupported.passed).equals(encode(raw)), true, protocol);
  }
});

test("observeModelResponse 只在 Responses 终态事件采纳 usage，中断流不交付部分回执", async () => {
  // response.created/in_progress 即使携带 usage 也不是终态，中断流按规格记 token 未知。
  const partial = [
    'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_1","status":"in_progress","usage":{"input_tokens":3,"output_tokens":0}}}\n\n',
    'event: response.in_progress\ndata: {"type":"response.in_progress","response":{"id":"resp_1","usage":{"input_tokens":4,"output_tokens":2}}}\n\n',
  ].join("");
  const interrupted = await observe([encode(partial)], "responses", "text/event-stream");
  assert.equal(interrupted.observer.getUsage(), undefined);
  assert.equal(interrupted.observer.getOutcome(), undefined);

  // response.completed 是正常终态，采纳其 usage。
  const completed = await observe(
    [
      encode(
        'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_1","status":"completed","usage":{"input_tokens":6,"output_tokens":3}}}\n\n',
      ),
    ],
    "responses",
    "text/event-stream",
  );
  assert.deepEqual(completed.observer.getUsage(), {
    inputTokens: 6,
    outputTokens: 3,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheUsageKnown: false,
  });
  assert.equal(completed.observer.getOutcome(), undefined);

  // response.incomplete 同为终态事件，采纳已消费 token。
  const incomplete = await observe(
    [
      encode(
        'event: response.incomplete\ndata: {"type":"response.incomplete","response":{"id":"resp_1","status":"incomplete","usage":{"input_tokens":6,"output_tokens":3}}}\n\n',
      ),
    ],
    "responses",
    "text/event-stream",
  );
  assert.deepEqual(incomplete.observer.getUsage(), {
    inputTokens: 6,
    outputTokens: 3,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheUsageKnown: false,
  });
});

test("observeModelResponse 只从 chat-completions 完成块采纳 usage", async () => {
  // 中途块即使携带 usage 也不是协议完成事件；完成块为专用 usage 块或带 finish_reason 的末块。
  const raw = [
    'data: {"choices":[{"index":0,"delta":{"content":"a"}}],"usage":{"prompt_tokens":1,"completion_tokens":1}}\n\n',
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":9,"completion_tokens":4}}\n\n',
    "data: [DONE]\n\n",
  ].join("");
  const { observer, passed } = await observe(
    [encode(raw)],
    "chat-completions",
    "text/event-stream",
  );
  assert.equal(Buffer.concat(passed).equals(encode(raw)), true);
  assert.deepEqual(observer.getUsage(), {
    inputTokens: 9,
    outputTokens: 4,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheUsageKnown: false,
  });

  // 中断流：usage 只出现在中途块、未到完成块时 token 未知。
  const cut =
    'data: {"choices":[{"index":0,"delta":{"content":"a"}}],"usage":{"prompt_tokens":1,"completion_tokens":1}}\n\n';
  const interrupted = await observe([encode(cut)], "chat-completions", "text/event-stream");
  assert.equal(interrupted.observer.getUsage(), undefined);
  assert.equal(interrupted.observer.getOutcome(), undefined);
});

test("observeModelResponse 超大事件整段丢弃至完整边界，同块内的后续事件仍被解析", async () => {
  const huge = `data: {"choices":[{"delta":{"content":"${"x".repeat(2 * 1024 * 1024)}"}}]}\n\n`;
  const final =
    'data: {"choices":[],"usage":{"prompt_tokens":4,"completion_tokens":2,"total_tokens":6}}\n\ndata: [DONE]\n\n';
  // 超大事件与其后的完整事件在同一缓冲区内：丢弃超大事件后必须在边界处重新同步。
  const { observer, passed } = await observe(
    [encode(huge + final)],
    "chat-completions",
    "text/event-stream",
  );
  assert.equal(Buffer.concat(passed).equals(encode(huge + final)), true);
  assert.deepEqual(observer.getUsage(), {
    inputTokens: 4,
    outputTokens: 2,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheUsageKnown: false,
  });
});
