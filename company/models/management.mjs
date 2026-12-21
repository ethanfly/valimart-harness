import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const path = "/v8/management/config";
const oauthPath = "/v8/management/oauth";
const credentialsPath = "/v8/management/credentials";
const inventoryLimit = 200;
const accountRef = /^[a-f0-9]{64}$/;
const authIndex = /^[a-f0-9]{16}$/;
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

export const subscriptionProviders = new Map([
  ["codex", "Codex"],
  ["claude", "Claude"],
  ["antigravity", "Antigravity"],
  ["kimi", "Kimi"],
  ["kimi-ai", "Kimi.ai"],
  ["xai", "xAI"],
  ["copilot", "GitHub Copilot"],
  ["devin", "Devin"],
  ["meta", "Meta"],
]);
const compatibility = "openai-compatibility";
export const endpointFamilies = Object.freeze({
  [compatibility]: "OpenAI 兼容",
  claude: "Claude Messages",
  gemini: "Gemini",
  interactions: "Gemini Interactions",
  vertex: "Vertex AI 兼容",
  codex: "Codex Responses",
  xai: "xAI",
  meta: "Meta",
});
const etagPattern = /^"[0-9a-f]{64}"$/;
const loopback = new Set(["127.0.0.1", "[::1]"]);
const maxResponse = 2 * 1024 * 1024;

export class ModelManagementFault extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const invalid = () => new ModelManagementFault(400, "请检查供应商、端点地址或模型映射。");
const conflict = () =>
  new ModelManagementFault(409, "模型配置已变更，请返回模型管理刷新后再提交。");
const unavailable = () => new ModelManagementFault(503, "模型管理服务暂不可用。");

const accountConflict = () =>
  new ModelManagementFault(409, "订阅账号或状态已变化，请刷新订阅授权页后再操作。");
const invalidAccount = () => new ModelManagementFault(400, "无效的订阅账号操作。");

function fileOAuth(row) {
  return (
    row?.account_type === "oauth" &&
    row.source === "file" &&
    row.runtime_only === false &&
    row.provider !== "vertex" &&
    typeof row.provider === "string" &&
    typeof row.disabled === "boolean" &&
    typeof row.id === "string" &&
    row.id.length > 0 &&
    typeof row.path === "string" &&
    row.path.length > 0 &&
    typeof row.auth_index === "string" &&
    authIndex.test(row.auth_index)
  );
}

const sourceKey = (path) => path.replaceAll("\\", "/").toLowerCase();
const basename = (path) => path.split(/[\\/]/).at(-1);

function nativeCredential(row, sources) {
  // CPA v8.1.4 types.go: file auths use type:absolute-json-path; plugin-expanded
  // auths override the seed. Absence of a sibling alone cannot prove independence.
  return (
    subscriptionProviders.has(row.provider) &&
    sources.get(sourceKey(row.path)) === 1 &&
    row.id === row.id.trim() &&
    !/\p{Cc}/u.test(row.id) &&
    row.name === basename(row.id) &&
    row.name === basename(row.path) &&
    /\.json$/i.test(row.path) &&
    row.auth_index === sha256(`${row.provider}:${row.path}`).slice(0, 16)
  );
}

function endpoint(value) {
  try {
    const url = new URL(value);
    if (
      ["https:", "http:"].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    )
      return url;
  } catch {
    // Invalid input is handled by the caller without echoing it.
  }
}

function mappings(raw, family, previous = []) {
  const parsed = raw
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => line.split("|").map((s) => s.trim()));
  if (
    !parsed.length ||
    parsed.length > 100 ||
    parsed.some((parts) => {
      const [name, alias, mode] = parts;
      if (parts.length > 3 || !name || (parts.length === 2 && !alias)) return true;
      if (parts.length === 3 && (family !== compatibility || mode !== "image")) return true;
      return parts.some((value) => value.length > 512 || /[\p{Cc}]/u.test(value));
    })
  )
    throw invalid();
  return parsed.map(([name, alias = "", mode]) => {
    const existing = previous.find((item) => item.name === name && (item.alias || "") === alias);
    const mapping = { ...(existing ?? { name, ...(alias && { alias }) }) };
    if (family === compatibility) {
      if (mode === "image") mapping.image = true;
      else delete mapping.image;
    }
    return mapping;
  });
}

function keyEntries(provider) {
  return provider.keys ?? [];
}

async function readJson(response) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw unavailable();
  }
  let size = 0;
  const chunks = [];
  for await (const data of response.body) {
    size += data.byteLength;
    if (size > maxResponse) throw unavailable();
    chunks.push(data);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function cpaManagement({ origin, keyFile }) {
  const base = new URL(origin);
  if (
    !["http:", "https:"].includes(base.protocol) ||
    !loopback.has(base.hostname) ||
    base.href !== `${base.origin}/` ||
    !keyFile
  )
    throw new Error("CPA management requires a dedicated loopback origin and key file");

  async function request(route, { method = "GET", body, etag, signal, admit, timeout = 5000 }) {
    const deadline = AbortSignal.any([AbortSignal.timeout(timeout), signal]);
    const multipart = body instanceof FormData;
    let key;
    try {
      key = (await readFile(keyFile, { encoding: "utf8", signal: deadline })).trim();
      if (!key) throw unavailable();
    } catch {
      throw unavailable();
    }
    // Recheck access after local IO, immediately before dispatching to CPA.
    admit();
    try {
      return await fetch(new URL(route, base), {
        method,
        headers: {
          authorization: `Bearer ${key}`,
          accept: "application/json",
          ...(etag && { "if-match": etag }),
          ...(body !== undefined && !multipart && { "content-type": "application/json" }),
        },
        ...(body !== undefined && { body: multipart ? body : JSON.stringify(body) }),
        redirect: "error",
        signal: deadline,
      });
    } catch {
      throw unavailable();
    }
  }

  async function snapshot(context) {
    const response = await request(path, context);
    try {
      const etag = response.headers.get("etag");
      const config = await readJson(response);
      if (!etagPattern.test(etag)) throw unavailable();
      const families = new Map();
      for (const family of Object.keys(endpointFamilies)) {
        const providers = config["api-keys"]?.[family] ?? [];
        if (
          !Array.isArray(providers) ||
          providers.some(
            (item) =>
              typeof item?.name !== "string" ||
              (item["base-url"] != null && typeof item["base-url"] !== "string") ||
              (item.keys != null && !Array.isArray(item.keys)) ||
              (item.models != null && !Array.isArray(item.models)),
          )
        )
          throw unavailable();
        families.set(family, providers);
      }
      return { etag, families };
    } catch {
      throw unavailable();
    }
  }

  async function managementJson(route, options) {
    const response = await request(route, options);
    try {
      const value = await readJson(response);
      if (!value || typeof value !== "object") throw unavailable();
      return value;
    } catch {
      throw unavailable();
    }
  }

  async function subscriptionSnapshot(context) {
    const route = `${credentialsPath}?page=1&page_size=${inventoryLimit + 1}`;
    const { files, has_more, total } = await managementJson(route, context);
    if (
      !Array.isArray(files) ||
      has_more !== false ||
      total !== files.length ||
      total > inventoryLimit
    )
      throw unavailable();
    const sources = new Map();
    for (const row of files) {
      if (typeof row?.path !== "string" || !row.path) continue;
      const key = sourceKey(row.path);
      sources.set(key, (sources.get(key) ?? 0) + 1);
    }
    return files.filter(fileOAuth).map((row) => {
      const identity = [row.provider, row.id, row.auth_index];
      const fingerprint = sha256(JSON.stringify(identity)).slice(0, 10);
      const manageable = nativeCredential(row, sources);
      const ref = manageable
        ? sha256(JSON.stringify([...identity, row.created_at ?? null, row.disabled]))
        : undefined;
      return {
        row,
        summary: {
          fingerprint,
          ref,
          ...(manageable &&
            row.provider === "codex" &&
            row.siwc_bind_supported === true && {
              canBindSiwc: true,
            }),
          disabled: row.disabled,
          label: subscriptionProviders.get(row.provider) ?? "其他供应商",
        },
      };
    });
  }

  async function accountByRef(ref, context) {
    if (!accountRef.test(ref)) throw invalidAccount();
    const matches = (await subscriptionSnapshot(context)).filter(
      ({ summary }) => summary.ref === ref,
    );
    if (matches.length !== 1) throw accountConflict();
    return matches[0];
  }

  const byState = (route, state) => `${oauthPath}/${route}?${new URLSearchParams({ state })}`;

  return {
    oauth: {
      plugins: (context) => managementJson("/v8/management/plugins", context),
      start: (provider, context) =>
        managementJson(`${oauthPath}/auth-url`, {
          ...context,
          method: "POST",
          body: { provider, is_webui: false },
          timeout: 12000,
        }),
      async startForAccount(action, ref, context) {
        if (action !== "recover" && action !== "bind-siwc") throw invalidAccount();
        const { row, summary } = await accountByRef(ref, context);
        const bind = action === "bind-siwc";
        if (bind && !summary.canBindSiwc) throw accountConflict();
        const route = bind ? "siwc/bind" : "auth-url";
        const body = bind ? { name: row.id } : { auth_index: row.auth_index, is_webui: false };
        const response = await request(`${oauthPath}/${route}`, {
          ...context,
          method: "POST",
          body,
          timeout: 12000,
        });
        if ([400, 404, 409].includes(response.status)) {
          await response.body?.cancel();
          throw accountConflict();
        }
        const result = await readJson(response).catch(() => {
          throw unavailable();
        });
        if (bind ? result?.flow !== "siwc_bind" : result?.target_auth_id !== row.id)
          throw unavailable();
        return { provider: row.provider, fingerprint: summary.fingerprint, result };
      },
      status: (state, context) => managementJson(byState("status", state), context),
      cancel: (state, context) =>
        managementJson(byState("session", state), { ...context, method: "DELETE" }),
      callback: (body, context) =>
        managementJson(`${oauthPath}/callback`, { ...context, method: "POST", body }),
      callbackUrl: new URL(`${oauthPath}/callback`, base).href,
    },
    subscriptions: {
      async importVertex({ account, location }, context) {
        const body = new FormData();
        body.set(
          "file",
          new Blob([JSON.stringify(account)], { type: "application/json" }),
          "service-account.json",
        );
        if (location) body.set("location", location);
        const response = await request(`${oauthPath}/import?provider=vertex`, {
          ...context,
          method: "POST",
          body,
        });
        if ([400, 422].includes(response.status)) {
          await response.body?.cancel();
          throw new ModelManagementFault(422, "CPA 未接受此 Vertex 服务账号文件。");
        }
        const result = await readJson(response).catch(() => {
          throw unavailable();
        });
        if (response.status !== 200 || result?.status !== "ok") throw unavailable();
      },
      async list(context) {
        return (await subscriptionSnapshot(context)).map(({ summary }) => summary);
      },
      async setDisabled(form, context) {
        const ref = form.get("account");
        const desired = form.get("disabled");
        if (form.size !== 3 || !accountRef.test(ref) || !["true", "false"].includes(desired))
          throw invalidAccount();
        const disabled = desired === "true";
        const { row } = await accountByRef(ref, context);
        if (row.disabled === disabled) throw accountConflict();
        const response = await request(`${credentialsPath}/status`, {
          ...context,
          method: "PATCH",
          body: { name: row.id, auth_index: row.auth_index, disabled },
        });
        if ([404, 409].includes(response.status)) {
          await response.body?.cancel();
          throw accountConflict();
        }
        const result = await readJson(response).catch(() => {
          throw unavailable();
        });
        if (result?.status !== "ok" || result.disabled !== disabled || result.via)
          throw unavailable();
      },
    },
    async list(context) {
      const { etag, families } = await snapshot(context);
      return {
        etag,
        providers: [...families].flatMap(([family, providers]) =>
          providers.map((item, index) => ({
            index,
            family,
            name: item.name,
            origin: endpoint(item["base-url"])?.origin,
            models: (item.models ?? [])
              .map(({ name, alias, image }) => {
                if (family === compatibility && image === true)
                  return alias ? `${name} | ${alias} | image` : `${name} | | image`;
                return alias ? `${name} | ${alias}` : name;
              })
              .join("\n"),
            keyCount: keyEntries(item).filter((entry) => entry?.["api-key"]).length,
            keyEditable: keyEntries(item).length <= 1,
            disabled: item.disabled === true,
          })),
        ),
      };
    },
    async change(command, context) {
      const { action, index, etag, name, baseURL, models, key } = command;
      const family = command.family || compatibility;
      if (!etagPattern.test(etag) || !Object.hasOwn(endpointFamilies, family)) throw invalid();
      const requiresKey = family !== compatibility;
      const current = await snapshot(context);
      if (etag !== current.etag) throw conflict();
      const providers = current.families.get(family);
      if (action === "add") {
        const url = endpoint(baseURL);
        if (
          !url ||
          (requiresKey && !key) ||
          !/^[\p{L}\p{N}._-]{1,80}$/u.test(name) ||
          providers.some((item) => item.name.toLowerCase() === name.toLowerCase())
        )
          throw invalid();
        providers.push({
          name,
          "base-url": url.href,
          models: mappings(models, family),
          keys: key ? [{ "api-key": key }] : [],
        });
      } else {
        if (!/^(0|[1-9]\d{0,5})$/.test(index) || !providers[index]) throw invalid();
        if (action === "remove") providers.splice(Number(index), 1);
        else if (action === "edit") {
          const item = providers[index];
          const keys = keyEntries(item);
          const url = baseURL ? endpoint(baseURL) : undefined;
          if (baseURL && !url) throw invalid();
          const addressChanged = url && url.href !== endpoint(item["base-url"])?.href;
          if (
            (addressChanged && requiresKey && !key) ||
            (!addressChanged && key && keys.length > 1)
          )
            throw invalid();
          const updated = { ...item, models: mappings(models, family, item.models) };
          if (addressChanged) {
            // 凭据和自定义请求头只适用于原地址，包括同源的原路径。
            updated["base-url"] = url.href;
            updated.headers = {};
            delete updated["proxy-url"];
            updated.keys = key ? [{ "api-key": key }] : [];
          } else if (key) {
            updated.keys = [{ ...keys[0], "api-key": key }];
          }
          providers[index] = updated;
        } else throw invalid();
      }
      const response = await request(`${path}/api-keys/${family}`, {
        ...context,
        method: "PUT",
        etag,
        body: providers,
      });
      await response.body?.cancel();
      if ([409, 412].includes(response.status)) throw conflict();
      if (response.status === 400 || response.status === 422)
        throw new ModelManagementFault(422, "CPA 拒绝了模型配置，请核对后重试。");
      if (!response.ok) throw unavailable();
    },
  };
}
