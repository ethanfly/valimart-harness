const ID = /^[A-Za-z0-9_=-]{1,256}$/;
const FIELDS = new Set([
  "model",
  "input",
  "stream",
  "store",
  "background",
  "system_instruction",
  "tools",
  "response_format",
  "response_modalities",
  "generation_config",
  "previous_interaction_id",
]);
const MAX_EVENT_CHARS = 2 * 1024 * 1024;
const MAX_RESULT_BYTES = 8 * 1024 * 1024;

export function interactionRequest(buffer) {
  try {
    const value = JSON.parse(buffer.toString("utf8"));
    if (
      !value ||
      typeof value.model !== "string" ||
      !value.model.trim() ||
      value.model.length > 512 ||
      Object.keys(value).some((field) => !FIELDS.has(field)) ||
      ("store" in value && typeof value.store !== "boolean") ||
      ("background" in value && value.background !== false)
    )
      return undefined;
    const { store = false, previous_interaction_id: previous } = value;
    if (previous !== undefined && (!store || typeof previous !== "string" || !ID.test(previous)))
      return undefined;
    const family = `interaction:${value.model.trim().replace(/^models\//, "")}`;
    return { body: JSON.stringify({ ...value, store }), store, previous, family };
  } catch {
    return undefined;
  }
}

export function completedInteractionId(value) {
  return value?.object === "interaction" &&
    ["completed", "requires_action"].includes(value.status) &&
    typeof value.id === "string" &&
    ID.test(value.id)
    ? value.id
    : undefined;
}

export function completedInteractionEventId(event, value) {
  if (event === "interaction.completed" || value?.event_type === "interaction.completed")
    return completedInteractionId(value.interaction);
}

export async function readOwnedModelResult(body, completedId) {
  const chunks = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.byteLength;
    if (size > MAX_RESULT_BYTES) return undefined;
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks, size);
  try {
    const id = completedId(JSON.parse(bytes.toString("utf8")));
    if (id) return { id, bytes };
  } catch {
    return undefined;
  }
}

function terminalEventId(record, selector) {
  const lines = record.split(/\r?\n/);
  const event = lines
    .find((line) => line.startsWith("event:"))
    ?.slice(6)
    .trimStart();
  const data = lines
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart());
  const payload = data.join("\n");
  if (!payload || payload === "[DONE]") return undefined;
  return selector(event, JSON.parse(payload));
}

// Observe the completed record before yielding the chunk that makes the ID available to clients.
export async function* observeOwnedModelResult(body, selector, register) {
  const decoder = new TextDecoder();
  let pending = "";
  let registered = false;
  for await (const chunk of body) {
    if (!registered) {
      pending += decoder.decode(chunk, { stream: true });
      const boundary = /\r?\n\r?\n/g;
      let end = 0;
      for (let delimiter; (delimiter = boundary.exec(pending)); ) {
        if (delimiter.index - end > MAX_EVENT_CHARS) throw new Error("Oversized model event");
        const id = terminalEventId(pending.slice(end, delimiter.index), selector);
        end = boundary.lastIndex;
        if (id) {
          if (!register(id)) throw new Error("Model result ownership could not be recorded");
          registered = true;
          break;
        }
      }
      pending = registered ? "" : pending.slice(end);
      if (pending.length > MAX_EVENT_CHARS) throw new Error("Oversized model event");
    }
    yield chunk;
  }
}
