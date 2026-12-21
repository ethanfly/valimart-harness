import assert from "node:assert/strict";

export async function verifyNativeModelMetadata({ request, send, cookie, seen, initialDirectory }) {
  const api = "/desk/model-api";
  const listPath = `${api}/v1/models`;
  const get = (path) => request(path, { headers: { cookie } });
  const nativeModels = (suffix, headers) =>
    request(listPath + suffix, { headers: { cookie, ...headers } });
  for (const [suffix, headers, format] of [
    ["", { "anthropic-version": "2023-06-01" }, "anthropic"],
    ["/fixture-model", { "user-agent": "claude-cli/2.0.0" }, "anthropic"],
    ["", { "user-agent": "Grok-Shell/1.0 env-details" }, "grok"],
    ["?client_version=0.133.0", {}, "codex"],
    [
      "?client_version=0.133.0",
      { "user-agent": "grok-shell/1.0", "anthropic-version": "2023-06-01" },
      "grok",
    ],
  ]) {
    const response = await nativeModels(suffix, {
      ...headers,
      authorization: "Bearer ignored",
      "x-api-key": "ignore",
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { format });
    assert.equal(response.headers.get("set-cookie"), null);
    assert.equal(seen.at(-1).headers.cookie, undefined);
    assert.equal(seen.at(-1).headers["x-api-key"], undefined);
    assert.equal(seen.at(-1).headers.authorization, "Bearer fixture-service-key");
  }
  const beforeRejections = seen.length;
  for (const suffix of [
    "?client_version=",
    "?client_version=0.133.0&key=ignored",
    "?client_version=1&client_version=2",
  ]) {
    assert.equal((await nativeModels(suffix)).status, 404);
  }
  assert.equal((await nativeModels("", { "anthropic-version": "too long" })).status, 400);
  assert.equal(seen.length, beforeRejections);
  assert.deepEqual(await (await get(listPath)).json(), initialDirectory);
  assert.equal(seen.length, beforeRejections);
  const beforeMetadata = seen.length;
  for (const path of [
    "/v1/models/fixture-model",
    "/v1beta/models",
    "/v1beta/models/fixture-model",
  ]) {
    const result = await get(api + path);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("set-cookie"), null);
    assert.deepEqual(await result.json(), {
      name: path,
      supportedGenerationMethods: ["generateContent"],
    });
    assert.equal(seen.at(-1).body, "");
    assert.equal(seen.at(-1).headers.cookie, undefined);
  }
  assert.equal((await get(`${api}/v1beta/models/fixture-model?key=untrusted`)).status, 404);
  assert.equal((await send(`${api}/v1/models/fixture-model`)).status, 405);
  assert.equal(seen.length, beforeMetadata + 3);
}
