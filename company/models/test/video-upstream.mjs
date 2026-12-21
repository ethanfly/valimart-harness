import assert from "node:assert/strict";

export function respondWithVideos(req, res, requests, upstreamKey) {
  const auth = req.headers.authorization === `Bearer ${upstreamKey}`;
  if (req.url === "/fixture.mp4") {
    res.writeHead(200, { "Content-Type": "video/mp4" });
    return res.end(Buffer.from([1, 2, 3]));
  }
  requests.push({ method: req.method, path: req.url, auth });
  res.writeHead(200, { "Content-Type": "application/json" });
  if (req.method === "POST") {
    const id = requests.filter(({ method }) => method === "POST").length;
    return res.end(JSON.stringify({ request_id: `job_${id}` }));
  }
  return res.end(
    JSON.stringify({ status: "done", video: { url: `http://${req.headers.host}/fixture.mp4` } }),
  );
}

export async function verifyVideos(gateway, cookie, requests, listModels, waitFor) {
  await waitFor(
    async () => (await listModels()).some(({ id }) => id === "grok-imagine-video"),
    "CPA did not register the xAI video model",
  );
  const send = (path, body) =>
    fetch(`${gateway.origin}/desk/model-api${path}`, {
      method: body ? "POST" : "GET",
      headers: { cookie, origin: gateway.origin, "content-type": "application/json" },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
  const native = await send("/v1/videos/generations", {
    model: "grok-imagine-video",
    prompt: "clouds",
  });
  assert.equal(native.status, 200, native.status === 200 ? undefined : await native.text());
  assert.equal((await native.json()).request_id, "job_1");
  const nativeStatus = await send("/v1/videos/job_1");
  assert.equal(nativeStatus.status, 200);
  assert.equal((await nativeStatus.json()).status, "done");
  const compatible = await send("/openai/v1/videos", { model: "sora-2", prompt: "rain" });
  assert.ok(compatible.ok, compatible.ok ? undefined : await compatible.text());
  assert.equal((await compatible.json()).id, "job_2");
  const status = await send("/openai/v1/videos/job_2");
  assert.equal(status.status, 200);
  assert.equal((await status.json()).status, "completed");
  const content = await send("/openai/v1/videos/job_2/content");
  assert.equal(content.status, 200, content.status === 200 ? undefined : await content.text());
  assert.equal(content.headers.get("content-type"), "video/mp4");
  assert.deepEqual(new Uint8Array(await content.arrayBuffer()), Uint8Array.of(1, 2, 3));
  for (const [action, id] of [
    ["edits", "job_3"],
    ["extensions", "job_4"],
  ]) {
    const result = await send(`/v1/videos/${action}`, {
      model: "grok-imagine-video",
      prompt: "camera moves forward",
      video: { url: "https://media.example.test/input.mp4" },
    });
    assert.equal(result.status, 200, result.status === 200 ? undefined : await result.text());
    assert.equal((await result.json()).request_id, id);
    assert.ok(requests.at(-1).path.endsWith(`/videos/${action}`));
  }
  assert.deepEqual(
    requests.map(({ method }) => method),
    ["POST", "GET", "POST", "GET", "GET", "POST", "POST"],
  );
  assert.ok(requests.every(({ auth }) => auth));
}
