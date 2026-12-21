import assert from "node:assert/strict";
import { once } from "node:events";
import WebSocket from "ws";

export async function verifyResponsesWebsocket(gateway, cookie) {
  const client = new WebSocket(
    gateway.origin.replace("http:", "ws:") + "/desk/model-api/v1/responses",
    { headers: { cookie }, origin: gateway.origin, handshakeTimeout: 5000 },
  );
  const signal = AbortSignal.timeout(10_000);
  try {
    await once(client, "open", { signal });
    const received = [];
    const completed = new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      client.on("message", (message) => {
        const event = JSON.parse(message.toString());
        received.push(event.type);
        if (event.type === "error") reject(new Error(JSON.stringify(event.error)));
        if (event.type === "response.completed") resolve(event.response);
      });
    });
    client.send(
      JSON.stringify({
        type: "response.create",
        model: "huilima-chat",
        input: [{ role: "user", content: [{ type: "input_text", text: "hello" }] }],
      }),
    );
    const response = await completed;
    assert.ok(received.includes("response.output_text.delta"));
    const output = response.output.find((item) => item.type === "message").content[0].text;
    assert.equal(output, "company-fixture-answer");
  } finally {
    client.terminate();
  }
}

export async function verifyRealtimeSecret(gateway, cookie) {
  for (const [path, body] of [
    ["client_secrets", { session: { type: "realtime", model: "gpt-realtime" } }],
    ["sessions", { model: "gpt-realtime" }],
  ]) {
    const result = await fetch(`${gateway.origin}/desk/model-api/v1/realtime/${path}`, {
      method: "POST",
      headers: { cookie, origin: gateway.origin, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(result.status, 200, result.status === 200 ? undefined : await result.text());
    const response = await result.json();
    const token = path === "sessions" ? response.client_secret : response;
    assert.match(token.value, /^desk_rt_[A-Za-z0-9_-]{43}$/);
    assert.doesNotMatch(JSON.stringify(response), /"ek_/);
  }
}
