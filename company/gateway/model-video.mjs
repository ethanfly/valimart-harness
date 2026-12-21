const ID = /^[A-Za-z0-9_-]{1,200}$/;
const MAX_CREATION_RESPONSE = 1024 * 1024;
const CREATE = new Map([
  ["/v1/videos", "xai"],
  ["/v1/videos/generations", "xai"],
  ["/v1/videos/edits", "xai"],
  ["/v1/videos/extensions", "xai"],
  ["/openai/v1/videos", "openai"],
]);
const READ = /^(\/openai)?\/v1\/videos\/([A-Za-z0-9_-]{1,200})(\/content)?$/;
const CREATION_FIELDS = new Set([
  "model",
  "prompt",
  "seconds",
  "duration",
  "generate_audio",
  "size",
  "aspect_ratio",
  "resolution",
  "image",
  "image_url",
  "input_reference",
  "reference_images",
  "reference_image_urls",
  "reference_audios",
  "last_frame",
  "keyframes",
]);

export function videoRoute(path) {
  const family = CREATE.get(path);
  if (family)
    return {
      method: "POST",
      family,
      videoInput: path.endsWith("/edits") || path.endsWith("/extensions"),
    };
  const match = READ.exec(path);
  if (!match || (match[3] && !match[1])) return undefined;
  return {
    method: "GET",
    family: match[1] ? "openai" : "xai",
    id: match[2],
    content: Boolean(match[3]),
  };
}

function mediaUrl(value) {
  if (typeof value !== "string") return false;
  if (/^data:(?:image|video|audio)\/[a-z0-9+.-]+;base64,[A-Za-z0-9+/=]+$/i.test(value)) return true;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

function mediaObject(value, field = "url") {
  return Boolean(value && Object.keys(value).length === 1 && mediaUrl(value[field]));
}

export function videoCreationRequest(buffer, route) {
  try {
    const input = JSON.parse(buffer.toString("utf8"));
    if (
      !input ||
      Array.isArray(input) ||
      (input.prompt !== undefined && typeof input.prompt !== "string") ||
      Object.keys(input).some(
        (key) => !CREATION_FIELDS.has(key) && !(route.videoInput && key === "video"),
      )
    )
      return undefined;
    if (route.videoInput && (!mediaObject(input.video) || !input.prompt?.trim())) return undefined;
    if (input.input_reference !== undefined && !mediaObject(input.input_reference, "image_url"))
      return undefined;
    for (const key of ["image", "last_frame"]) {
      if (input[key] !== undefined && !mediaObject(input[key])) return undefined;
    }
    if (input.image_url !== undefined && !mediaUrl(input.image_url)) return undefined;
    for (const key of ["reference_images", "reference_audios"]) {
      const media = input[key];
      if (
        media !== undefined &&
        (!Array.isArray(media) || !media.every((item) => mediaObject(item)))
      )
        return undefined;
    }
    const urls = input.reference_image_urls;
    if (urls !== undefined && (!Array.isArray(urls) || !urls.every(mediaUrl))) return undefined;
    const frames = input.keyframes;
    if (
      frames !== undefined &&
      (!Array.isArray(frames) ||
        !frames.every(
          (frame) =>
            frame &&
            Object.keys(frame).length === 2 &&
            mediaObject(frame.image) &&
            Number.isFinite(frame.timestamp_s),
        ))
    )
      return undefined;
    // Forward the parsed object so duplicated JSON keys cannot change the checked operation.
    return JSON.stringify(input);
  } catch {
    return undefined;
  }
}

export async function readVideoCreation(response, family) {
  try {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.byteLength;
      if (bytes > MAX_CREATION_RESPONSE) return undefined;
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks, bytes);
    const value = JSON.parse(body.toString("utf8"));
    const id = family === "xai" ? value?.request_id : value?.id;
    return typeof id === "string" && ID.test(id) ? { body, id } : undefined;
  } catch {
    return undefined;
  }
}
