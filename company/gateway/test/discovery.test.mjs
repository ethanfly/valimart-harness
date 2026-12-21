import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, verify } from "node:crypto";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { createServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { startGatewayDiscovery } from "../discovery.mjs";
import { employeeDirectory } from "../employees.mjs";
import { startGateway } from "../server.mjs";

const protocol = "huilima-gateway-v1";
const nonce = () => randomBytes(24).toString("base64url");
const packet = (challenge) => JSON.stringify([protocol, challenge]);
const loopback = { bindAddress: "127.0.0.1", port: 0, multicastAddress: null };

async function checkDualOrigin(t, sharedHost) {
  const home = await mkdtemp(join(tmpdir(), "huilima-dual-origin-"));
  let gateway;
  t.after(async () => {
    await gateway?.close();
    await rm(home, { recursive: true, force: true });
  });
  const account = "dual-origin-test";
  const config = { home, tenantId: "dual-origin", settingsAdmin: account, port: 0 };
  const secret = randomBytes(24).toString("hex");
  const directory = employeeDirectory(join(config.home, "employees.sqlite"), config.tenantId);
  await directory.provision({ employeeId: account, roleId: "test", displayName: account, password: secret });
  directory.setSetupStep("complete");
  directory.close();
  const secureOrigin = "https://gateway.example.invalid:8443";
  const httpOrigin = `http://gateway.example.invalid:${sharedHost ? 8443 : 8081}`;
  gateway = await startGateway({ ...config, origin: secureOrigin, httpOrigin });

  function send(address, path, { origin, cookie, body, forwardedProto, websocket } = {}) {
    const { host, protocol } = new URL(address);
    const headers = { Host: host };
    if (origin) headers.Origin = origin;
    if (cookie) headers.Cookie = cookie;
    if (body) headers["Content-Type"] = "application/x-www-form-urlencoded";
    const proxyProtocol =
      forwardedProto === undefined && sharedHost ? protocol.slice(0, -1) : forwardedProto;
    if (proxyProtocol != null) headers["X-Forwarded-Proto"] = proxyProtocol;
    if (websocket) {
      headers.Connection = "Upgrade";
      headers.Upgrade = "websocket";
      headers["Sec-WebSocket-Version"] = "13";
      headers["Sec-WebSocket-Key"] = randomBytes(16).toString("base64");
    }
    return new Promise((resolve, reject) => {
      const req = request(
        { hostname: "127.0.0.1", port: gateway.port, path, headers, method: body ? "POST" : "GET" },
        (res) => {
          res.resume();
          res.on("end", () => resolve(res));
        },
      );
      req.on("upgrade", (_res, socket) => {
        socket.destroy();
        reject(new Error("Gateway upgraded a socket without a configured upstream"));
      });
      req.on("error", reject);
      req.end(body);
    });
  }
  const loginBody = new URLSearchParams({ account, password: secret }).toString();
  for (const [origin, other, cookieName] of [[httpOrigin, secureOrigin, "huilima_local"], [secureOrigin, httpOrigin, "__Host-huilima"]]) {
    assert.equal((await send(origin, "/desk/")).statusCode, 200);
    assert.equal((await send(origin, "/desk/login", { origin: other, body: loginBody })).statusCode, 403);
    const response = await send(origin, "/desk/login", { origin, body: loginBody });
    assert.equal(response.statusCode, 303);
    const [cookie] = response.headers["set-cookie"];
    assert.ok(cookie.startsWith(`${cookieName}=`));
    assert.equal(cookie.includes("; Secure"), origin === secureOrigin);
    const session = cookie.split(";", 1)[0];
    assert.equal((await send(origin, "/desk/session", { cookie: session })).statusCode, 204);
    assert.equal((await send(other, "/desk/session", { cookie: session })).statusCode, 401);
    if (sharedHost) {
      const path = "/desk/model-api/v1/responses";
      assert.equal(
        (await send(origin, path, { origin: other, cookie: session, websocket: true })).statusCode,
        403,
      );
      assert.equal(
        (await send(other, path, { origin: other, cookie: session, websocket: true })).statusCode,
        401,
      );
      assert.equal(
        (await send(origin, path, { origin, cookie: session, websocket: true })).statusCode,
        503,
      );
    }
  }
  assert.equal((await send("http://wrong.example.invalid", "/desk/")).statusCode, 400);
  if (sharedHost) {
    for (const forwardedProto of [null, "ftp", ["http", "https"], ["https", "https"]]) {
      // 同一 Host 同时配置了两个协议，只允许可信代理转发单个已知协议。
      assert.equal((await send(httpOrigin, "/desk/", { forwardedProto })).statusCode, 400);
    }
  }
  const adminLogin = await send(secureOrigin, "/admin/login", { origin: secureOrigin, body: loginBody });
  assert.equal(adminLogin.statusCode, 303);
  const [adminCookie] = adminLogin.headers["set-cookie"];
  const imageEndpoint = new URLSearchParams({
    mode: "model", action: "save-endpoint", endpoint: "http://images.example.invalid:8080/v1/images/generations",
    "protocol-images": "on", models: "fixture-image",
  }).toString();
  const saved = await send(secureOrigin, "/admin/settings/endpoints", {
    origin: secureOrigin, cookie: adminCookie.split(";", 1)[0], body: imageEndpoint,
  });
  assert.equal(saved.statusCode, 303);
}

test("configured HTTP and HTTPS origins on different ports keep separate cookies and Origin checks", (t) =>
  checkDualOrigin(t, false),
);

test("HTTP and HTTPS origins on one port require an unambiguous forwarded protocol", (t) =>
  checkDualOrigin(t, true),
);

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "huilima-discovery-"));
  const keyFile = join(root, "discovery.pem");
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  await writeFile(keyFile, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  const config = {
    home: root,
    tenantId: "discovery-test",
    krouterOrigin: "http://127.0.0.1:1",
    origin: "https://GATEWAY.example.invalid:443/",
    discoveryKeyFile: keyFile,
    port: 0,
  };
  let discovery, gateway, client;
  t.after(async () => {
    try {
      if (client) await new Promise((done) => client.close(done));
      await gateway?.close();
      await discovery?.close();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  return {
    config,
    keyFile,
    publicKey,
    async start({ now } = {}) {
      gateway = await startGateway(config, {
        startDiscovery: async (options) => {
          discovery = await startGatewayDiscovery(options, { ...loopback, now });
          return discovery;
        },
      });
      client = createSocket("udp4");
      client.bind(0, "127.0.0.1");
      await once(client, "listening");
      const received = [];
      client.on("message", (bytes, sender) => received.push({ bytes, sender }));
      const port = discovery.port;
      return {
        gateway,
        port,
        received,
        send: (message) =>
          new Promise((done, fail) =>
            client.send(message, port, "127.0.0.1", (error) => (error ? fail(error) : done())),
          ),
        nextReply: async () => {
          if (received.length) return received.shift();
          await once(client, "message", { signal: AbortSignal.timeout(1500) });
          return received.shift();
        },
      };
    },
  };
}

test("gateway signs a loopback challenge with the canonical HTTPS origin and releases UDP on close", async (t) => {
  const f = await fixture(t);
  const { gateway, port, send, nextReply } = await f.start();
  const challenge = nonce();
  await send(packet(challenge));
  const { bytes, sender } = await nextReply();
  assert.equal(sender.address, "127.0.0.1");
  assert.equal(sender.port, port);
  assert.ok(bytes.length <= 1024);
  const reply = JSON.parse(bytes);
  assert.equal(reply.length, 4);
  assert.equal(gateway.origin, "https://gateway.example.invalid");
  assert.deepEqual(reply.slice(0, 3), [protocol, challenge, gateway.origin]);
  assert.match(reply[3], /^[A-Za-z0-9_-]{86}$/);
  const signature = Buffer.from(reply[3], "base64url");
  assert.ok(verify(null, Buffer.from(JSON.stringify(reply.slice(0, 3))), f.publicKey, signature));
  assert.equal(
    verify(
      null,
      Buffer.from(JSON.stringify([protocol, nonce(), gateway.origin])),
      f.publicKey,
      signature,
    ),
    false,
  );

  await gateway.close();
  const probe = createSocket("udp4");
  try {
    probe.bind(port, "127.0.0.1");
    await once(probe, "listening");
  } finally {
    await new Promise((done) => probe.close(done));
  }
});

test(
  "gateway answers a signed multicast challenge from each local IPv4 interface",
  { skip: process.env.HUILIMA_TEST_LAN_DISCOVERY !== "1", timeout: 8000 },
  async (t) => {
    const { keyFile, publicKey } = await fixture(t);
    const group = "239.255.77.34";
    const origin = "https://gateway.example.invalid";
    const addresses = new Set(
      Object.values(networkInterfaces())
        .flat()
        .filter(({ family, internal }) => family === "IPv4" && !internal)
        .map(({ address }) => address),
    );
    assert.ok(addresses.size, "No IPv4 interface available for multicast acceptance");
    const gateway = await startGatewayDiscovery({ keyFile, origin }, { port: 0 });
    t.after(() => gateway.close());
    let interfaceNumber = 0;
    await Promise.all(
      [...addresses].map(async (address) => {
        const label = `local IPv4 interface ${++interfaceNumber}`;
        const client = createSocket("udp4");
        try {
          client.bind(0, address);
          await once(client, "listening");
          client.setMulticastInterface(address);
          client.setMulticastLoopback(true);
          client.setMulticastTTL(1);
          const challenge = nonce();
          const reply = once(client, "message", { signal: AbortSignal.timeout(1500) });
          const sent = new Promise((resolve, reject) => {
            client.send(packet(challenge), gateway.port, group, (error) => {
              if (error) reject(error);
              else resolve();
            });
          });
          const [[wire]] = await Promise.all([reply, sent]).catch((error) =>
            assert.fail(`${label}: ${error.message}`),
          );
          const response = JSON.parse(wire);
          assert.deepEqual(response.slice(0, 3), [protocol, challenge, origin]);
          assert.ok(
            verify(
              null,
              Buffer.from(JSON.stringify(response.slice(0, 3))),
              publicKey,
              Buffer.from(response[3], "base64url"),
            ),
            label,
          );
        } finally {
          await new Promise((done) => client.close(done));
        }
      }),
    );
  },
);

test(
  "desktop accepts the trusted gateway over real multicast and rejects other signers",
  { skip: process.env.HUILIMA_TEST_LAN_DISCOVERY !== "1", timeout: 8000 },
  async (t) => {
    const { discoverCompanyGateway } =
      await import("../../../packages/desktop/src/main/huilima-workspace/gateway-discovery.ts");
    const { config, keyFile, publicKey } = await fixture(t);
    const publicKeyFile = `${keyFile}.pub`;
    const otherKeyFile = `${keyFile}.other.pub`;
    const otherKey = generateKeyPairSync("ed25519").publicKey;
    await writeFile(publicKeyFile, publicKey.export({ type: "spki", format: "pem" }));
    await writeFile(otherKeyFile, otherKey.export({ type: "spki", format: "pem" }));

    const gateway = await startGateway(config);
    try {
      assert.equal(await discoverCompanyGateway(publicKeyFile), "https://gateway.example.invalid");
      assert.equal(await discoverCompanyGateway(otherKeyFile), undefined);
    } finally {
      await gateway.close();
    }
    assert.equal(await discoverCompanyGateway(publicKeyFile), undefined);
  },
);

test("ignores malformed challenges and limits valid replies with a replenishing global budget", async (t) => {
  const f = await fixture(t);
  let clock = 0;
  const { send, received, nextReply } = await f.start({ now: () => clock });
  const challenge = nonce();
  const valid = packet(challenge);
  for (const message of [
    "{",
    JSON.stringify({ protocol, challenge }),
    JSON.stringify(["another-protocol", challenge]),
    JSON.stringify([protocol, challenge, "extra"]),
    packet(challenge + "="),
    packet(null),
    Buffer.concat([Buffer.from(valid), Buffer.from([0xc0, 0xaf])]),
    " ".repeat(1025 - Buffer.byteLength(valid)) + valid,
  ]) {
    await send(message);
  }
  await send(" ".repeat(1024 - Buffer.byteLength(valid)) + valid);
  assert.equal(JSON.parse((await nextReply()).bytes)[1], challenge);
  for (let i = 0; i < 48; i++) await send(valid);
  for (let i = 0; i < 31; i++) {
    assert.equal(JSON.parse((await nextReply()).bytes)[1], challenge);
  }
  await delay(100);
  assert.equal(received.length, 0);

  clock += 63;
  await send(valid);
  assert.equal(JSON.parse((await nextReply()).bytes)[1], challenge);
  await send(valid);
  await delay(100);
  assert.equal(received.length, 0);
});

test("gateway only starts discovery with both a key file and an explicit HTTPS origin", async (t) => {
  const { config } = await fixture(t);
  const startDiscovery = () => assert.fail("discovery must stay disabled");
  for (const options of [
    { discoveryKeyFile: undefined },
    { origin: undefined },
    { origin: "http://127.0.0.1:8790" },
  ]) {
    const gateway = await startGateway({ ...config, ...options }, { startDiscovery });
    await gateway.close();
  }
});

test("rejects missing and non-Ed25519 discovery keys with a credential-free error", async (t) => {
  const { keyFile } = await fixture(t);
  const options = { origin: "https://gateway.example.invalid", keyFile };
  const failure = { message: "Could not load an Ed25519 gateway discovery private key" };
  await assert.rejects(
    startGatewayDiscovery({ ...options, keyFile: keyFile + ".missing" }, loopback),
    failure,
  );
  const { privateKey } = generateKeyPairSync("x25519");
  await writeFile(keyFile, privateKey.export({ type: "pkcs8", format: "pem" }));
  await assert.rejects(startGatewayDiscovery(options, loopback), failure);
});

test("cleans up HTTP when an occupied UDP port prevents discovery from starting", async (t) => {
  const { config } = await fixture(t);
  const tcp = createServer();
  tcp.listen(0, "127.0.0.1");
  await once(tcp, "listening");
  const httpPort = tcp.address().port;
  await new Promise((done) => tcp.close(done));

  const udp = createSocket("udp4");
  t.after(() => new Promise((done) => udp.close(done)));
  udp.bind(0, "127.0.0.1");
  await once(udp, "listening");
  await assert.rejects(
    startGateway(
      { ...config, port: httpPort },
      {
        startDiscovery: (options) =>
          startGatewayDiscovery(options, { ...loopback, port: udp.address().port }),
      },
    ),
    { message: "Could not start the gateway discovery UDP listener" },
  );

  const gateway = await startGateway({ ...config, port: httpPort, discoveryKeyFile: undefined });
  await gateway.close();
});
