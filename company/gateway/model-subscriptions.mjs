import { createHash, randomUUID } from "node:crypto";
import { ModelManagementFault, subscriptionProviders } from "../models/management.mjs";

const providerId = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const cpaState = /^[a-zA-Z0-9_.-]{1,128}$/;
const maxTtl = 30 * 60_000;
const siwcRedirect = "http://127.0.0.1:1455/auth/callback";
const siwcRegistrationClient = "dynamic_agent_client";
const fail = (status, message) => {
  throw new ModelManagementFault(status, message);
};
const missing = () => fail(404, "此登录会话没有对应的授权操作，请返回订阅授权页。");
const busy = () => fail(409, "授权正在处理，请返回订阅授权页查看状态。");
const invalid = () => fail(400, "无效的订阅授权请求。");
const unavailable = () => fail(503, "CPA 授权服务暂不可用，请查询状态后再操作。");
const sessionId = (token) => createHash("sha256").update(token).digest("hex");

function urlOf(value) {
  if (typeof value !== "string" || value.length > 8192 || /\p{Cc}/u.test(value)) return;
  try {
    const url = new URL(value);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) return url;
  } catch {
    // No upstream URL or input is included in diagnostic responses.
  }
}

function callbackInput(value, flow) {
  const target = urlOf(value);
  const redirect = flow.redirect;
  if (
    !target ||
    !redirect ||
    target.origin !== redirect.origin ||
    target.pathname !== redirect.pathname ||
    target.hash ||
    [...redirect.searchParams.keys()].some(
      (key) => target.searchParams.get(key) !== redirect.searchParams.get(key),
    )
  )
    invalid();
  const fields = target.searchParams;
  if (
    ["state", "code", "error", "error_description"].some((key) => fields.getAll(key).length > 1) ||
    fields.get("state") !== flow.state
  )
    invalid();
  const code = fields.get("code");
  const denied = Boolean(fields.get("error") || fields.get("error_description"));
  if (Boolean(code) === denied || (code && (code.length > 4096 || /\p{Cc}/u.test(code)))) invalid();
  const clientId = flow.siwc ? fields.get("client_id") : undefined;
  if (
    flow.siwc &&
    (fields.getAll("client_id").length > 1 ||
      (code &&
        (!clientId || clientId === siwcRegistrationClient || !/^[!-~]{1,512}$/.test(clientId))))
  )
    invalid();
  return {
    state: flow.state,
    ...(code
      ? { code, ...(clientId && { client_id: clientId }) }
      : { error: "authorization_denied" }),
  };
}

const display = (flow) => ({
  id: flow.id,
  label: flow.label,
  phase: flow.phase,
  canOpen: flow.phase === "wait" && !flow.submitted,
  canPaste: flow.phase === "wait" && !flow.submitted && Boolean(flow.redirect),
  code: flow.phase === "wait" ? flow.deviceCode : undefined,
});

export function createModelSubscriptions(oauth, clock = Date.now) {
  const flows = new Map();
  const inFlight = new Set();

  function prune() {
    const now = clock();
    for (const [key, flow] of flows) {
      if (!inFlight.has(key) && flow.until <= now) flows.delete(key);
    }
  }

  async function providers(context) {
    const result = new Map(subscriptionProviders);
    let value;
    try {
      value = await oauth.plugins(context);
    } catch {
      context.admit();
      return result;
    }
    if (!value.plugins_enabled || !Array.isArray(value.plugins)) return result;
    for (const plugin of value.plugins) {
      if (!plugin?.registered || !plugin.effective_enabled || !plugin.supports_oauth) continue;
      const choices = [
        ...(Array.isArray(plugin.oauth_provider_entries) ? plugin.oauth_provider_entries : []),
        ...(Array.isArray(plugin.oauth_providers)
          ? plugin.oauth_providers.map((identifier) => ({ identifier }))
          : []),
        { identifier: plugin.oauth_provider },
      ];
      for (const choice of choices) {
        if (result.size >= 73) return result;
        const id = choice?.identifier;
        if (typeof id !== "string" || !providerId.test(id) || result.has(id)) continue;
        result.set(
          id,
          typeof choice.name === "string" && choice.name ? choice.name.slice(0, 120) : id,
        );
      }
    }
    return result;
  }

  async function phase(flow, context) {
    const value = await oauth.status(flow.state, context);
    if (!["ok", "wait", "error"].includes(value.status)) unavailable();
    flow.phase = value.status;
  }

  function locate(key, id) {
    const flow = flows.get(key);
    if (!flow || flow.id !== id || flow.until <= clock()) missing();
    return flow;
  }

  return {
    async view(token, context) {
      prune();
      const current = flows.get(sessionId(token));
      return {
        current: current && display(current),
        providers: current?.phase === "wait" ? [] : [...(await providers(context))],
      };
    },
    open(token, id) {
      prune();
      const flow = locate(sessionId(token), id);
      if (flow.phase !== "wait" || flow.submitted) missing();
      return flow.url;
    },
    async act(token, params, context) {
      prune();
      const action = params.get("action");
      const fields = {
        start: ["provider"],
        recover: ["account"],
        "bind-siwc": ["account"],
        status: ["id"],
        cancel: ["id"],
        callback: ["id", "callback"],
      };
      const expected = Object.hasOwn(fields, action) ? fields[action] : undefined;
      if (
        !expected ||
        params.size !== expected.length + 1 ||
        params.getAll("action").length !== 1 ||
        expected.some((name) => params.getAll(name).length !== 1)
      )
        invalid();
      const key = sessionId(token);
      if (inFlight.has(key)) busy();
      const starting = action === "start" || action === "recover" || action === "bind-siwc";
      if (starting && !flows.has(key) && new Set([...flows.keys(), ...inFlight]).size >= 16)
        fail(429, "当前授权会话过多，请稍后再试。");
      inFlight.add(key);
      try {
        if (starting) {
          if (flows.get(key)?.phase === "wait") busy();
          const siwc = action === "bind-siwc";
          let provider, label, result;
          if (action === "start") {
            provider = params.get("provider");
            label =
              subscriptionProviders.get(provider) ??
              (providerId.test(provider) ? (await providers(context)).get(provider) : undefined);
            if (!label) invalid();
            result = await oauth.start(provider, context);
          } else {
            const target = await oauth.startForAccount(action, params.get("account"), context);
            provider = target.provider;
            result = target.result;
            const operation = siwc ? "绑定 Sign in with ChatGPT" : "重新授权";
            label = `${subscriptionProviders.get(provider)} ${target.fingerprint} · ${operation}`;
          }
          const url = urlOf(result.url);
          const state = result.state;
          if (
            result.status !== "ok" ||
            url?.protocol !== "https:" ||
            typeof state !== "string" ||
            !cpaState.test(state) ||
            state.includes("..") ||
            (result.flow === "siwc_bind") !== siwc
          )
            unavailable();
          const device = result.flow === "device";
          const redirect = device
            ? undefined
            : urlOf(
                url.searchParams.get("redirect_uri") ??
                  (subscriptionProviders.has(provider) ? undefined : oauth.callbackUrl),
              );
          if (siwc && redirect?.href !== siwcRedirect) unavailable();
          const ttl =
            Number.isSafeInteger(result.expires_in) && result.expires_in > 0
              ? Math.min(result.expires_in * 1000, maxTtl)
              : maxTtl;
          flows.set(key, {
            id: randomUUID(),
            label,
            state,
            url: url.href,
            redirect,
            siwc,
            deviceCode:
              device &&
              typeof result.user_code === "string" &&
              /^[\x20-\x7e]{1,128}$/.test(result.user_code)
                ? result.user_code
                : undefined,
            phase: "wait",
            until: clock() + ttl,
          });
          return;
        }
        const flow = locate(key, params.get("id"));
        if (flow.phase !== "wait") return;
        if (action === "callback") {
          const body = callbackInput(params.get("callback"), flow);
          if (flow.submitted) busy();
          // Once dispatched, only CPA status can resolve a lost response; do not replay a code.
          flow.submitted = true;
          const result = await oauth.callback(body, context);
          if (result.status !== "ok") unavailable();
        } else if (action === "cancel") {
          const result = await oauth.cancel(flow.state, context);
          if (result.status !== "ok") unavailable();
          if (result.cancelled === true) {
            flow.phase = "cancelled";
            return;
          }
        }
        await phase(flow, context);
      } finally {
        inFlight.delete(key);
      }
    },
  };
}
