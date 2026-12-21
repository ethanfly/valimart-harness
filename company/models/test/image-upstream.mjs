import assert from "node:assert/strict";
import { waitFor } from "./runtime.mjs";

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN0sAAAAASUVORK5CYII=";

export function respondWithImage(req, res, body, upstreamKey, imageRequests) {
  const multipart = req.headers["content-type"]?.startsWith("multipart/form-data");
  const input = multipart ? undefined : JSON.parse(body);
  imageRequests.push({
    path: req.url,
    authorized: req.headers.authorization === `Bearer ${upstreamKey}`,
    hasEmployeeCookie: req.headers.cookie !== undefined,
    model: input?.model ?? /name="model"\r\n\r\n([^\r\n]+)/.exec(body)?.[1],
    ...(multipart && { hasImage: body.includes('filename="source.png"') }),
  });
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ created: 123, data: [{ b64_json: png }] }));
}

export async function verifyImages({
  gateway,
  cookie,
  page,
  submit,
  committed,
  upstreamPort,
  upstreamKey,
  employeeDirectory,
  origin,
  headers,
  relay,
  imageRequests,
}) {
  const imageSettings = await page();
  const imageProvider = {
    action: "add",
    etag: imageSettings.etag,
    name: "images-fixture",
    baseURL: `http://127.0.0.1:${upstreamPort}/image-compat/v1`,
    models:
      "actual-image-model | huilima-image | image\nstandalone-image | | image\nactual-chat-model | chat-alongside-image",
    key: upstreamKey,
  };
  for (const command of [
    { ...imageProvider, models: "actual-image-model | huilima-image | unknown" },
    { ...imageProvider, family: "claude" },
  ]) {
    const rejected = await submit(command);
    assert.equal(rejected.status, 400);
    await rejected.body.cancel();
  }
  await committed(imageProvider);
  await waitFor(
    async () => {
      const ids = (await employeeDirectory()).map(({ id }) => id);
      return ids.includes("huilima-image") && ids.includes("standalone-image");
    },
    "CPA image models did not sync to the employee directory",
    15_000,
  );
  const listChat = (cookie) =>
    fetch(`${gateway.origin}/desk/model-api/v1/models?view=chat`, {
      headers: { cookie },
      signal: AbortSignal.timeout(5_000),
    });
  const anonymousChat = await listChat("");
  assert.equal(anonymousChat.status, 401);
  await anonymousChat.body.cancel();
  const chat = await listChat(cookie);
  assert.equal(chat.status, 200);
  const { data: chatModels } = await chat.json();
  assert.ok(chatModels.some(({ id }) => id === "chat-alongside-image"));
  assert.ok(chatModels.every(({ id }) => id !== "huilima-image" && id !== "standalone-image"));
  const imagePage = await page();
  assert.equal(imagePage.doc.querySelector('textarea[name="models"]').value, imageProvider.models);
  const generated = await relay("images/generations", "huilima-image", {
    prompt: "a pixel",
    response_format: "b64_json",
  });
  assert.equal(
    generated.status,
    200,
    generated.status === 200 ? undefined : await generated.text(),
  );
  assert.equal((await generated.json()).data[0].b64_json, png);
  const upload = new FormData();
  upload.set("model", "huilima-image");
  upload.set("prompt", "edit a pixel");
  upload.set("image", new Blob([Buffer.from(png, "base64")], { type: "image/png" }), "source.png");
  const edited = await fetch(`${gateway.origin}/desk/model-api/v1/images/edits`, {
    method: "POST",
    headers: { cookie, origin: gateway.origin },
    body: upload,
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(edited.status, 200, edited.status === 200 ? undefined : await edited.text());
  assert.equal((await edited.json()).data[0].b64_json, png);
  const workTool = await fetch(`${gateway.origin}/desk/tool-api/v1/image`, {
    method: "POST",
    headers: { cookie, origin: gateway.origin, "content-type": "application/json" },
    body: JSON.stringify({ prompt: "generate a pixel in the company workspace" }),
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(workTool.status, 200, workTool.status === 200 ? undefined : await workTool.text());
  assert.equal(workTool.headers.get("content-type"), "image/png");
  assert.equal(Buffer.from(await workTool.arrayBuffer()).toString("base64"), png);
  assert.deepEqual(imageRequests, [
    {
      path: "/image-compat/v1/images/generations",
      authorized: true,
      hasEmployeeCookie: false,
      model: "actual-image-model",
    },
    {
      path: "/image-compat/v1/images/edits",
      authorized: true,
      hasEmployeeCookie: false,
      model: "actual-image-model",
      hasImage: true,
    },
    {
      path: "/image-compat/v1/images/generations",
      authorized: true,
      hasEmployeeCookie: false,
      model: "actual-image-model",
    },
  ]);
  await committed({
    action: "edit",
    index: "0",
    etag: imagePage.etag,
    models: "actual-image-model | huilima-image",
  });
  await waitFor(async () => {
    const response = await fetch(`${origin}/v1/images/generations`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ model: "huilima-image", prompt: "a pixel" }),
      signal: AbortSignal.timeout(1_000),
    });
    await response.body?.cancel();
    return response.status === 400;
  }, "CPA did not remove the image route after clearing the marker");
  await committed({ action: "remove", index: "0", etag: (await page()).etag });
}
