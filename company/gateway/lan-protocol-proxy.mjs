import { BlockList, createConnection, createServer, isIPv4 } from "node:net";

const PROBE_TIMEOUT_MS = 4_000;
const CONNECT_TIMEOUT_MS = 4_000;

function readConfig([bindHost, portText, tlsHost, httpHost, ...sources]) {
  const port = Number(portText);
  if (
    ![bindHost, tlsHost, httpHost].every((host) => typeof host === "string" && isIPv4(host)) ||
    new Set([bindHost, tlsHost, httpHost]).size !== 3 ||
    bindHost === "0.0.0.0" ||
    ![tlsHost, httpHost].every((host) => host.startsWith("127.")) ||
    !/^\d{1,5}$/.test(portText) ||
    port < 1 || port > 65_535 ||
    !sources.length
  ) {
    throw new Error("Expected distinct IPv4 addresses, two loopback targets, one TCP port and HTTP source rules");
  }

  const httpSources = new BlockList();
  for (const source of sources) {
    const [address, prefix, ...extra] = source.split("/");
    if (!isIPv4(address) || extra.length || (prefix !== undefined && !/^(?:[0-9]|[12][0-9]|3[0-2])$/.test(prefix))) {
      throw new Error("Expected an HTTP source as an IPv4 address or IPv4 CIDR");
    }
    if (prefix === undefined) httpSources.addAddress(address);
    else httpSources.addSubnet(address, Number(prefix));
  }
  return { bindHost, port, tlsHost, httpHost, httpSources };
}

function route(client, { port, tlsHost, httpHost, httpSources }) {
  let upstream;
  const probeTimer = setTimeout(() => client.destroy(), PROBE_TIMEOUT_MS);
  const abort = () => {
    client.destroy();
    upstream?.destroy();
  };
  client.once("error", abort);
  client.once("close", () => {
    clearTimeout(probeTimer);
    if (!client.readableEnded || !client.writableFinished) upstream?.destroy();
  });
  client.once("end", () => {
    if (!upstream) client.destroy();
  });

  client.once("data", (chunk) => {
    clearTimeout(probeTimer);
    client.pause();
    // TLS ClientHello 以握手记录开始，标准 HTTP 方法以大写 ASCII 字母开始。
    const first = chunk[0];
    const isTls = first === 0x16;
    if (!isTls && (first < 0x41 || first > 0x5a || !httpSources.check(client.remoteAddress))) {
      client.destroy();
      return;
    }

    // 只暂存用于探测的一个数据块，连接建立后按原顺序和流背压转发。
    client.unshift(chunk);
    upstream = createConnection({ host: isTls ? tlsHost : httpHost, port, allowHalfOpen: true });
    const connectTimer = setTimeout(abort, CONNECT_TIMEOUT_MS);
    upstream.once("error", abort);
    upstream.once("close", () => {
      clearTimeout(connectTimer);
      if (!upstream.readableEnded || !upstream.writableFinished) client.destroy();
    });
    upstream.once("connect", () => {
      clearTimeout(connectTimer);
      client.pipe(upstream);
      upstream.pipe(client);
    });
  });
}

let config;
try {
  config = readConfig(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  console.error("Usage: node lan-protocol-proxy.mjs <bindIPv4> <port> <tlsLoopbackIPv4> <httpLoopbackIPv4> <httpSourceIPv4OrCIDR> [...]");
  process.exitCode = 1;
}

if (config) {
  const server = createServer({ allowHalfOpen: true }, (client) => route(client, config));
  server.on("error", (error) => {
    console.error("LAN protocol proxy listener failed:", error.code ?? "UNKNOWN");
    process.exitCode = 1;
  });
  server.listen(config.port, config.bindHost, () => console.info("LAN protocol proxy listening"));
}
