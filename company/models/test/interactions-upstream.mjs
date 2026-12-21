import assert from "node:assert/strict";

export function respondWithInteraction(req, res, input, upstreamKey, requests) {
  requests.push({
    auth: req.headers["x-goog-api-key"] === upstreamKey,
    model: input.model,
    store: input.store,
    stream: input.stream === true,
    ...(input.previous_interaction_id && { previous: input.previous_interaction_id }),
  });
  const interaction = {
    id: input.store ? `interaction_stored_${requests.length}` : "interaction_fixture",
    object: "interaction",
    status: input.store && !input.previous_interaction_id ? "requires_action" : "completed",
  };
  if (input.stream) {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    return res.end(`event: interaction.completed\ndata: ${JSON.stringify({ interaction })}\n\n`);
  }
  res.writeHead(200, { "Content-Type": "application/json" });
  return res.end(JSON.stringify(interaction));
}

export async function verifyInteractions(relay, model, requests) {
  const single = await relay("v1beta/interactions", "huilima-interactions", { input: "hello" });
  assert.equal(single.status, 200, single.status === 200 ? undefined : await single.text());
  assert.equal((await single.json()).id, "interaction_fixture");
  const stream = await relay("v1beta/interactions?alt=sse", "huilima-interactions", {
    input: "hello",
    stream: true,
  });
  assert.equal(stream.status, 200, stream.status === 200 ? undefined : await stream.text());
  assert.match(stream.headers.get("content-type"), /^text\/event-stream\b/);
  assert.match(await stream.text(), /event: interaction\.completed/);
  assert.deepEqual(
    requests,
    [false, true].map((stream) => ({ auth: true, model, store: false, stream })),
  );
  const stored = await relay("v1beta/interactions", "huilima-interactions", {
    input: "hello",
    store: true,
  });
  assert.equal(stored.status, 200, stored.status === 200 ? undefined : await stored.text());
  const { id } = await stored.json();
  assert.match(id, /^interaction_stored_/);
  const continued = await relay("v1beta/interactions?alt=sse", "huilima-interactions", {
    input: "continue",
    stream: true,
    store: true,
    previous_interaction_id: id,
  });
  assert.equal(
    continued.status,
    200,
    continued.status === 200 ? undefined : await continued.text(),
  );
  assert.match(await continued.text(), /event: interaction\.completed/);
  assert.deepEqual(requests.slice(-2), [
    { auth: true, model, store: true, stream: false },
    { auth: true, model, store: true, stream: true, previous: id },
  ]);
}
