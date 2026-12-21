const ID = /^[A-Za-z0-9_=-]{1,256}$/;

export function responsesRequest(value, allowStore) {
  if (
    !value ||
    Array.isArray(value) ||
    typeof value !== "object" ||
    (value.store != null && typeof value.store !== "boolean") ||
    value.conversation != null ||
    (Array.isArray(value.input) && value.input.some((item) => item?.type === "item_reference"))
  )
    return undefined;
  const model = typeof value.model === "string" ? value.model.trim() : "";
  const previous = value.previous_response_id ?? undefined;
  const store = allowStore && value.store === true;
  if ((store || previous !== undefined) && (!model || model.length > 512)) return undefined;
  if (previous !== undefined && (typeof previous !== "string" || !ID.test(previous)))
    return undefined;
  return { store, previous };
}

export function completedResponseId(value) {
  if (
    value?.object === "response" &&
    value.status === "completed" &&
    typeof value.id === "string" &&
    ID.test(value.id)
  )
    return value.id;
}

export function completedResponseEventId(event, value) {
  if (event === "response.completed" || value?.type === "response.completed")
    return completedResponseId(value.response);
}
