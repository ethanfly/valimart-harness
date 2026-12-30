import { assignmentNotices } from "./notices.mjs";
import { createModelApi } from "./model-api.mjs";
import { openGatewayModelUsage } from "./model-usage.mjs";
import { createModelSockets } from "./model-websocket.mjs";
import { realtimeSecrets } from "./model-realtime-secrets.mjs";
import { modelResourceOwnership } from "./model-ownership.mjs";
import { createZenTaoAssignmentFeed } from "./zentao-feed/index.mjs";
import { zentaoService } from "./zentao-service.mjs";
import { modelRegistryCatalog } from "./catalog.mjs";
import { endpointRoot, modelRegistry } from "./models.mjs";
import { defaultModelStore } from "./default-model.mjs";
import { localGatewayHome, prepareFirstAdministrator } from "./local-setup.mjs";
import { cpaManagement } from "../models/management.mjs";
import { readFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { startGatewayDiscovery } from "./discovery.mjs";
import { employeeDirectory } from "./employees.mjs";
import { acquireGatewayOwnership } from "./ownership.mjs";
import { employeeSessionToken, hasExplicitEmployeeSession, portalHandler, publicOrigin } from "./handler.mjs";
import { bankFor, companyMemory } from "./memory/memory.mjs";
import { embeddedKRouter } from "./memory/embedded.mjs";
import { createAutomaticMemory } from "./memory/automatic.mjs";
import { createKRouterWorker } from "./memory/krouter-worker.mjs";
import { createMemoryDistiller, createMemoryTextModel } from "./memory/distiller.mjs";
import { createMemoryDecisions } from "./memory/decision.mjs";
import { createKRouterExtras } from "./memory/krouter-extras.mjs";

function capacity(value) {
  if (value === undefined) return undefined;
  return /^[1-9]\d{0,2}$/.test(value) ? Number(value) : NaN;
}

export async function startGateway(
  {
    home,
    tenantId,
    krouterOrigin,
    origin,
    httpOrigin,
    discoveryKeyFile,
    cpaOrigin,
    cpaKeyFile,
    cpaManagementKeyFile,
    modelKeyFiles = {},
    modelCapacity,
    zentaoBase,
    zentaoWebRequestType,
    settingsAdmin,
    zentaoDatabaseFile,
    port = 8790,
    standby = false,
  },
  {
    startDiscovery = startGatewayDiscovery,
    drainTimeoutMs = 5000,
    signal,
    onWaiting,
    noticePolling,
  } = {},
) {
  if (!home || !tenantId || !Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error("Invalid gateway configuration");
  if (typeof standby !== "boolean" || (standby && port === 0))
    throw new Error("Gateway standby requires a fixed port");
  const { serveModelApi, admit, reserveEndpoint, drainModelRequests } = createModelApi(modelCapacity);
  const configuredOrigin = origin == null ? undefined : publicOrigin(origin);
  const additionalOrigin = httpOrigin == null ? undefined : publicOrigin(httpOrigin);
  if (additionalOrigin && (configuredOrigin?.protocol !== "https:" || additionalOrigin.protocol !== "http:"))
    throw new Error("HUILIMA_HTTP_ORIGIN requires an HTTP address alongside the primary HTTPS origin");
  const sharedAuthority = additionalOrigin?.host === configuredOrigin?.host && additionalOrigin?.host;
  await mkdir(home, { recursive: true, mode: 0o700 });
  let releaseOwnership,
    catalog,
    directory,
    modelUsage,
    resourceOwners,
    notices,
    discovery,
    closePromise;
  const listeners = new Map();
  const listenerFor = (req) => {
    const host = req.headers.host;
    if (host && host === sharedAuthority) {
      // 仅同端口双协议部署读代理覆盖的协议头。网关监听器本身只可从回环访问。
      const [protocol, ...extra] = req.headersDistinct["x-forwarded-proto"] ?? [];
      if (extra.length || (protocol !== "http" && protocol !== "https")) return;
      return listeners.get(`${protocol}://${host}`);
    }
    return listeners.get(host);
  };
  const server = createServer(
    { requestTimeout: 20000, headersTimeout: 10000, maxHeaderSize: 16384 },
    (req, res) => {
      const listener = listenerFor(req);
      if (!listener) {
        res.writeHead(listeners.size ? 400 : 503);
        return res.end();
      }
      void listener.handler(req, res);
    },
  );
  let embedded, automaticMemory, memoryExtras;
  const close = () => {
    closePromise ??= (async () => {
      notices?.stopBackground();
      for (const listener of listeners.values()) listener.sockets.close();
      const drain = new Promise((done) => {
        const timer = setTimeout(() => server.closeAllConnections(), drainTimeoutMs);
        timer.unref();
        server.close(() => {
          clearTimeout(timer);
          done();
        });
      });
      try {
        await Promise.allSettled([discovery?.close(), drain]);
        // HTTP 连接先于模型处理器的 finally 退出；最后一笔取消记录落账后再关闭存储。
        await drainModelRequests();
      } finally {
        catalog?.close();
        try {
          await notices?.close();
        } finally {
          try {
            try {
              await automaticMemory?.close();
              // 先停止增强安装任务，避免其完成回调在引擎关闭后重新拉起 Python。
              await memoryExtras?.close().catch(() => {});
              await embedded?.close().catch(() => {});
              resourceOwners?.close();
            } finally {
              try {
                await modelUsage?.close();
              } finally {
                directory?.close();
              }
            }
          } finally {
            releaseOwnership?.();
          }
        }
      }
    })();
    return closePromise;
  };
  try {
    if (Boolean(cpaOrigin) !== Boolean(cpaKeyFile))
      throw new Error("Both CPA origin and key file are required");
    if (
      cpaManagementKeyFile &&
      (!cpaOrigin || !settingsAdmin || resolve(cpaManagementKeyFile) === resolve(cpaKeyFile))
    )
      throw new Error(
        "CPA management requires an administrator and a separate management key file",
      );
    releaseOwnership = await acquireGatewayOwnership(join(home, "gateway-owner.sqlite"), {
      standby,
      signal,
      onWaiting,
    });
    signal?.throwIfAborted();
    directory = employeeDirectory(join(home, "employees.sqlite"), tenantId);
    try {
      modelUsage = await openGatewayModelUsage(join(home, "model-usage.sqlite"), tenantId);
    } catch {
      console.warn("Gateway model usage statistics are unavailable");
    }
    const registry = modelRegistry(directory.db, tenantId);
    const defaults = defaultModelStore(directory.db, tenantId);
    const keyFiles = new Map(
      Object.entries(modelKeyFiles).map(([endpoint, keyFile]) => {
        if (typeof keyFile !== "string" || !keyFile.trim())
          throw new Error("Invalid model key file binding");
        return [endpointRoot(endpoint), keyFile];
      }),
    );
    if (cpaOrigin) {
      const endpoint = endpointRoot(cpaOrigin);
      registry.importCpaEndpoint(endpoint);
      keyFiles.set(endpoint, cpaKeyFile);
    }
    catalog = modelRegistryCatalog({
      registry,
      defaultModelStore: defaults,
      keyFiles,
      cpaOrigin,
      cpaKeyFile,
    });
    resourceOwners = modelResourceOwnership(join(home, "model-video.sqlite"), tenantId, cpaOrigin);
    const localSetup = await prepareFirstAdministrator(home, directory, settingsAdmin);
    const modelManagement = cpaManagementKeyFile
      ? cpaManagement({ origin: cpaOrigin, keyFile: cpaManagementKeyFile })
      : undefined;
    // 禅道接入（specs/huilima/embedded-memory-services.md）：环境变量优先，
    // 否则用界面保存在员工目录的配置；运行期通过界面保存后立即生效。
    if (
      zentaoBase &&
      zentaoWebRequestType !== undefined &&
      !["PATH_INFO", "GET"].includes(zentaoWebRequestType)
    )
      throw new Error("Invalid ZenTao web request type (expected PATH_INFO or GET)");
    const zentao = zentaoService({
      home,
      testers: () => directory.testers(),
      env: zentaoBase
        ? { HUILIMA_ZENTAO_BASE: zentaoBase, HUILIMA_ZENTAO_WEB_REQUEST_TYPE: zentaoWebRequestType }
        : process.env,
    });
    if (!zentao.managedByEnv) {
      const database = directory.zentaoDatabaseConfig();
      const saved = directory.zentaoConfig();
      if (database) zentao.configure(database);
      else if (saved) zentao.configure(saved);
    }
    if (zentaoDatabaseFile) {
      const restBase = zentao.current()?.database ? directory.zentaoConfig()?.base : zentao.current()?.base;
      let config;
      try {
        config = JSON.parse(await readFile(zentaoDatabaseFile, "utf8"));
      } catch {
        throw new Error("Could not read ZenTao notice settings");
      }
      const { source, mode = "snapshot", ...database } = config ?? {};
      if (!["snapshot", "events"].includes(mode)) throw new Error("Invalid ZenTao notice mode");
      if (typeof source !== "string" || !/^[a-zA-Z0-9_.-]{1,100}$/.test(source))
        throw new Error("ZenTao notice source identifier is required");
      notices = assignmentNotices({
        file: join(home, "assignment-notices.sqlite"),
        source: JSON.stringify([
          source,
          restBase ?? zentaoBase,
          database.database,
          database.port,
          ...(mode === "events" ? [mode] : []),
        ]),
        mode,
        tenantId,
        tasks: zentao.asTasks(),
        feed: createZenTaoAssignmentFeed(database),
        isEnabled: () => {
          const connection = zentao.current();
          return directory.taskChannel() === "zentao" && Boolean(restBase && connection?.base === restBase && !connection.database);
        },
        polling: noticePolling,
      });
    }
    // 记忆服务（specs/huilima/embedded-memory-services.md）：
    // 显式 HUILIMA_KROUTER_ORIGIN 优先用独立服务；否则内嵌 KRouter 子进程。
    // 内嵌引擎首次访问记忆时才拉起（首次配置前空目录不阻塞网关启动）。
    let memoryBackend;
    if (krouterOrigin) {
      memoryBackend = {
        origin: krouterOrigin,
        tokenFor: async (principal, signal) =>
          (
            await readFile(join(home, "tokens", `${bankFor(principal, "personal")}.token`), {
              encoding: "utf8",
              signal,
            })
          ).trim(),
      };
    } else {
      memoryExtras = createKRouterExtras({
        home,
        pythonBinary: process.env.HUILIMA_KROUTER_PYTHON,
        vaults: () => embedded.vaults(),
        onChanged: () => embedded?.restart?.(),
      });
      const decisions = createMemoryDecisions({
        model: createMemoryTextModel(catalog),
        settings: () => automaticMemory.settings(),
      });
      embedded = embeddedKRouter({
        home,
        decisions,
        pythonBinary: process.env.HUILIMA_KROUTER_PYTHON,
        extras: memoryExtras,
        readMembersSince: directory.memoryMembersSince,
      });
      await memoryExtras.load();
      // 引擎在同一串行队列内同步目录并启动，避免三路召回重复逐人查库、写入及启动。
      memoryBackend = {
        decisions,
        resolveOrigin: () => embedded.ensureStarted(),
        tokenFor: async (principal, signal) =>
          (
            await readFile(embedded.tokenFileFor(principal.employeeId), {
              encoding: "utf8",
              signal,
            })
          ).trim(),
      };
    }
    const memory = companyMemory(memoryBackend);
    automaticMemory = createAutomaticMemory({
      file: join(home, "automatic-memory.sqlite"),
      tenantId,
      memory,
      worker: embedded
        ? createKRouterWorker({
            pythonBinary: process.env.HUILIMA_KROUTER_PYTHON,
            model: createMemoryTextModel(catalog),
          })
        : undefined,
      vaultFor: embedded
        ? (principal) => embedded.vaultFor(bankFor(principal, "personal"))
        : undefined,
      principalFor: (employeeId) => directory.employee(employeeId),
      distill: createMemoryDistiller(catalog),
    });
    signal?.throwIfAborted();
    await new Promise((ok, fail) => {
      server.once("error", fail);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", fail);
        ok();
      });
    });
    const canonical = configuredOrigin?.origin ?? `http://127.0.0.1:${server.address().port}`;
    const secrets = realtimeSecrets();
    const portal = {
      clientReleaseHome: home,
      directory,
      modelUsage,
      memory,
      automaticMemory,
      memoryExtras,
      localSetup,
      modelRegistry: registry,
      defaultModel: defaults,
      catalog,
      modelManagement,
      serveModelApi,
      secrets,
      resourceOwners,
      zentao,
      settingsAdmin,
      notices,
    };
    for (const address of [new URL(canonical), additionalOrigin].filter(Boolean)) {
      const handler = portalHandler({ ...portal, origin: address.origin });
      const sockets = createModelSockets({
        origin: address.origin,
        catalog,
        admit,
        reserveEndpoint,
        modelUsage,
        hasExplicitEmployeeSession,
        resourceOwners,
        secrets,
        sessionToken: (req) => employeeSessionToken(req, address.origin),
        principal: (token) => directory.session(token),
      });
      listeners.set(address.host === sharedAuthority ? address.origin : address.host, { handler, sockets });
    }
    server.on("upgrade", (req, socket, head) => {
      const listener = listenerFor(req);
      if (!listener) return socket.destroy();
      void listener.sockets.upgrade(req, socket, head).catch(() => socket.destroy());
    });
    if (discoveryKeyFile && configuredOrigin?.protocol === "https:")
      discovery = await startDiscovery({ origin: canonical, keyFile: discoveryKeyFile });
    signal?.throwIfAborted();
    return { origin: canonical, port: server.address().port, close };
  } catch (error) {
    await close();
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length === 3 && process.argv[2] === "--version") {
    const manifest = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8"));
    process.stdout.write(manifest.version + "\n");
    process.exit(0);
  }
  const local = process.argv.length === 3 && process.argv[2] === "local";
  const home = local ? localGatewayHome() : process.env.HUILIMA_GATEWAY_HOME;
  const tenantId = local ? "local" : process.env.HUILIMA_TENANT_ID;
  if (!home || !tenantId) throw new Error("Set HUILIMA_GATEWAY_HOME and HUILIMA_TENANT_ID");
  if (process.argv[2] === "provision") {
    if (process.stdin.isTTY)
      throw new Error(
        "Provide the staff record via protected JSON stdin; do not put credentials on the command line",
      );
    await mkdir(home, { recursive: true, mode: 0o700 });
    const db = employeeDirectory(join(home, "employees.sqlite"), tenantId);
    try {
      let data = "";
      process.stdin.setEncoding("utf8");
      for await (const chunk of process.stdin) {
        data += chunk;
        if (data.length > 8192) throw new Error("Input too large");
      }
      let staff;
      try {
        staff = JSON.parse(data);
      } catch {
        throw new Error("Invalid JSON employee record");
      }
      await db.provision(staff);
      process.stdout.write(
        JSON.stringify(
          Object.fromEntries(
            ["company", "role", "personal"].map((s) => [s, bankFor({ ...staff, tenantId }, s)]),
          ),
        ) + "\n",
      );
    } finally {
      db.close();
    }
  } else if (local || process.argv.length === 2) {
    const standby = local ? "0" : (process.env.HUILIMA_GATEWAY_STANDBY ?? "0");
    if (!["0", "1"].includes(standby)) throw new Error("HUILIMA_GATEWAY_STANDBY must be 0 or 1");
    const startup = new AbortController();
    let gateway;
    const stop = () => {
      startup.abort();
      gateway?.close().catch(() => {
        console.error("Company gateway failed to close cleanly");
        process.exitCode = 1;
      });
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    try {
      gateway = await startGateway(
        {
          home,
          tenantId,
          krouterOrigin: process.env.HUILIMA_KROUTER_ORIGIN,
          cpaOrigin: process.env.HUILIMA_CPA_ORIGIN,
          cpaKeyFile: process.env.HUILIMA_CPA_KEY_FILE,
          cpaManagementKeyFile: process.env.HUILIMA_CPA_MANAGEMENT_KEY_FILE,
          modelKeyFiles: JSON.parse(process.env.HUILIMA_MODEL_KEY_FILES ?? "{}"),
          modelCapacity: {
            concurrent: capacity(process.env.HUILIMA_MODEL_MAX_CONCURRENT),
            perEmployee: capacity(process.env.HUILIMA_MODEL_MAX_CONCURRENT_PER_EMPLOYEE),
            // 同一端点上的模型共享配额，部署可按上游容量调整该上限。
            perEndpoint: capacity(process.env.HUILIMA_MODEL_MAX_CONCURRENT_PER_ENDPOINT),
          },
          zentaoBase: process.env.HUILIMA_ZENTAO_BASE,
          zentaoWebRequestType: process.env.HUILIMA_ZENTAO_WEB_REQUEST_TYPE,
          settingsAdmin: local ? "admin" : process.env.HUILIMA_SETTINGS_ADMIN,
          zentaoDatabaseFile: process.env.HUILIMA_ZENTAO_DATABASE_FILE,
          origin: local ? undefined : process.env.HUILIMA_PUBLIC_ORIGIN,
          httpOrigin: local ? undefined : process.env.HUILIMA_HTTP_ORIGIN || undefined,
          discoveryKeyFile: local ? undefined : process.env.HUILIMA_GATEWAY_DISCOVERY_KEY_FILE,
          port: local ? 8790 : Number(process.env.HUILIMA_PORT ?? 8790),
          standby: standby === "1",
        },
        {
          signal: startup.signal,
          onWaiting: () => console.info("Company gateway standby: waiting for owner"),
        },
      );
      console.info("Company gateway ready:", gateway.origin);
      if (!local && process.env.VALIMART_UPDATE_SYNC === "1") {
        const { scheduleSync } = await import("./managed-updates.mjs");
        scheduleSync(home, startup.signal);
      }
      if (local)
        console.info(
          "Gateway administration:",
          gateway.origin + "/admin/",
          "\nGateway data:",
          home,
        );
    } catch (error) {
      if (!startup.signal.aborted || error.name !== "AbortError") throw error;
    }
  } else throw new Error("Unknown command");
}
