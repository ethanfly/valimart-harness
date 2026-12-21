import { zenTaoNativePage, zenTaoTasks } from "./zentao.mjs";
import { publicZenTaoDatabase, zenTaoDatabaseTasks } from "./zentao-database.mjs";

const VALID_WEB_REQUEST_TYPES = new Set(["PATH_INFO", "GET"]);

function normalizeBase(value) {
  if (typeof value !== "string" || !value.trim()) return "";
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error("Invalid ZenTao REST endpoint");
  }
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error("Invalid ZenTao REST endpoint");
  return url.href.replace(/\/+$/, "");
}

/**
 * 禅道服务接入的原子引用持有者（specs/huilima/embedded-memory-services.md）。
 * zenTaoTasks 实例无状态（每次调用重新校验员工并请求），可安全整体替换。
 * handler/notices 通过 current() 取用当前实例；配置变化时替换引用，
 * 进行中的读取自然结束，新请求用新配置。未配置返回 null。
 */
export function zentaoService({ home, env = {}, testers }) {
  const envBase = env.HUILIMA_ZENTAO_BASE?.trim();
  const envType = env.HUILIMA_ZENTAO_WEB_REQUEST_TYPE?.trim();
  const managedByEnv = Boolean(envBase);
  let config = managedByEnv
    ? {
        base: normalizeBase(envBase),
        webRequestType: VALID_WEB_REQUEST_TYPES.has(envType) ? envType : "PATH_INFO",
      }
    : null;
  function taskAdapter(next) {
    if (!next) return null;
    const { base, webRequestType, database } = next;
    if (!database) return zenTaoTasks({ base, home, webRequestType, testers });
    const nativePage = (id) => zenTaoNativePage(base, webRequestType, id);
    return zenTaoDatabaseTasks({ config: database, nativePage, testers });
  }
  let instance = taskAdapter(config);

  return {
    get managedByEnv() {
      return managedByEnv;
    },
    configured() {
      return config !== null;
    },
    /** 当前生效的配置（无则 null）。 */
    current() {
      if (!config) return null;
      const { base, webRequestType, database } = config;
      return { base, webRequestType, ...(database && { database: publicZenTaoDatabase(database) }) };
    },
    /** 当前实例（未接入返回 null）。调用方按次取用，不缓存引用。 */
    tasks() {
      return instance;
    },
    /** 委托到当前实例的代理：handler/notices 可长期持有，方法实时落到最新配置。
     * 未接入时按 zenTaoTasks 缺席处理——调用方原有 tasks undefined 检查。 */
    asTasks() {
      const service = this;
      const unavailable = () => {
        const error = new Error("禅道服务尚未接入。");
        error.status = 503;
        throw error;
      };
      return {
        list: (...args) => (service.tasks() ?? unavailable()).list(...args),
        get: (...args) => (service.tasks() ?? unavailable()).get(...args),
        act: (...args) => (service.tasks() ?? unavailable()).act(...args),
        nativeTaskUrl: (...args) => (service.tasks() ?? unavailable()).nativeTaskUrl(...args),
        noticeAccess: (...args) => (service.tasks() ?? unavailable()).noticeAccess(...args),
      };
    },
    /** 界面保存配置；返回是否变化。env 管理时抛错（只读）。 */
    configure(next, persist = () => {}) {
      if (managedByEnv) throw new Error("禅道接入由部署环境变量管理，界面只读。");
      const base = normalizeBase(next?.base);
      const webRequestType = VALID_WEB_REQUEST_TYPES.has(next?.webRequestType)
        ? next.webRequestType
        : "PATH_INFO";
      const database = next?.database;
      const candidate = base || database ? { base, webRequestType, database } : null;
      const replacement = taskAdapter(candidate);
      persist(candidate);
      config = candidate;
      instance = replacement;
    },
  };
}
