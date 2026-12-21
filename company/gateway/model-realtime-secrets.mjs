import { randomBytes } from "node:crypto";

const HANDLE = /^desk_rt_[A-Za-z0-9_-]{43}$/;
const SECRET = /^ek_[A-Za-z0-9_-]{16,128}$/;
const MAX_RESPONSE = 64 * 1024;
const LIFETIME = 10 * 60;

export function realtimeSecrets(clock = Date.now) {
  const entries = new Map();
  return {
    async issue(response, session, legacy, admitted) {
      if (!session || !response.body) return undefined;
      const chunks = [];
      let bytes = 0;
      for await (const chunk of response.body) {
        bytes += chunk.byteLength;
        if (bytes > MAX_RESPONSE) return undefined;
        chunks.push(chunk);
      }
      const value = JSON.parse(Buffer.concat(chunks, bytes).toString("utf8"));
      const payload = legacy ? value?.client_secret : value;
      const now = Math.floor(clock() / 1000);
      if (
        !admitted() ||
        typeof payload?.value !== "string" ||
        !SECRET.test(payload.value) ||
        !Number.isSafeInteger(payload.expires_at) ||
        payload.expires_at <= now
      )
        return undefined;
      let issued = 0;
      for (const [handle, entry] of entries) {
        if (entry.expires <= now) entries.delete(handle);
        else if (entry.session === session) issued++;
      }
      if (entries.size >= 512 || issued >= 8) return undefined;
      const handle = `desk_rt_${randomBytes(32).toString("base64url")}`;
      const expires = Math.min(payload.expires_at, now + LIFETIME);
      entries.set(handle, { session, expires, authorization: `Bearer ${payload.value}` });
      const credential = { value: handle, expires_at: expires };
      return legacy
        ? { ...value, expires_at: expires, client_secret: credential }
        : { ...value, ...credential };
    },
    authorization(handle, session) {
      if (!HANDLE.test(handle) || !session) return undefined;
      const entry = entries.get(handle);
      if (entry?.session === session && entry.expires > Math.floor(clock() / 1000))
        return entry.authorization;
    },
  };
}
