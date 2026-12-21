const CREATE_PATHS = new Set(["/v1/realtime/calls", "/v1/realtime", "/v1/live"]);
const CONTROL = /^\/v1\/realtime\/calls\/([A-Za-z0-9_-]{1,128})\/(hangup|accept|reject|refer)$/;
const CAPABILITIES = new Set([
  "/v1/realtime/translations",
  "/v1/realtime/translations/client_secrets",
  "/v1/realtime/transcription_sessions",
]);
const SIDEBAND = /^\/desk\/model-api\/(?:v1\/realtime\/calls|v1\/live)\/([A-Za-z0-9_-]{1,128})$/;
const CALL_QUERY = /^\/desk\/model-api\/v1\/realtime\?call_id=([A-Za-z0-9_-]{1,128})$/;
const ID = /^[A-Za-z0-9_-]{1,128}$/;

export function realtimePost(path) {
  if (CREATE_PATHS.has(path)) return { create: true };
  if (path === "/v1/realtime/client_secrets" || path === "/v1/realtime/sessions")
    return { issue: true, legacy: path.endsWith("/sessions") };
  const match = CONTROL.exec(path);
  if (match) return { id: match[1], hangup: match[2] === "hangup" };
  if (CAPABILITIES.has(path)) return { capability: true };
}

export function realtimeSideband(raw) {
  const match = SIDEBAND.exec(raw) ?? CALL_QUERY.exec(raw);
  if (!match) return undefined;
  const id = match[1];
  return { kind: "sideband", id, path: raw.slice("/desk/model-api".length) };
}

export function callIdFromLocation(location) {
  if (!location) return undefined;
  if (ID.test(location)) return location;
  try {
    const url = new URL(location, "https://location.invalid");
    const query = url.searchParams.getAll("call_id");
    if (query.length === 1 && ID.test(query[0])) return query[0];
    return /\/(?:calls|live)\/([A-Za-z0-9_-]{1,128})$/.exec(url.pathname)?.[1];
  } catch {
    return undefined;
  }
}
