import { isUtf8 } from "node:buffer";
import { createPrivateKey, sign } from "node:crypto";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { performance } from "node:perf_hooks";

const PROTOCOL = "huilima-gateway-v1";
const NONCE = /^[A-Za-z0-9_-]{32}$/;
const MAX_PACKET_BYTES = 1024;
const REPLY_BURST = 32;
const REPLIES_PER_SECOND = 16;

function readNonce(packet) {
  if (packet.length > MAX_PACKET_BYTES || !isUtf8(packet)) return;
  let message;
  try {
    message = JSON.parse(packet.toString("utf8"));
  } catch {
    return;
  }
  if (
    Array.isArray(message) &&
    message.length === 2 &&
    message[0] === PROTOCOL &&
    typeof message[1] === "string" &&
    NONCE.test(message[1])
  )
    return message[1];
}

// The gateway supplies its validated, canonical HTTPS origin.
export async function startGatewayDiscovery(
  { origin, keyFile },
  {
    bindAddress = "0.0.0.0",
    multicastAddress = "239.255.77.34",
    port = 48790,
    now = () => performance.now(),
  } = {},
) {
  let key;
  try {
    key = createPrivateKey({ key: await readFile(keyFile), format: "pem" });
    if (key.asymmetricKeyType !== "ed25519") throw new Error();
  } catch {
    throw new Error("Could not load an Ed25519 gateway discovery private key");
  }

  // A 24-byte nonce and 64-byte signature have fixed lengths in unpadded base64url.
  const largestReply = JSON.stringify([PROTOCOL, "A".repeat(32), origin, "A".repeat(86)]);
  if (Buffer.byteLength(largestReply) > MAX_PACKET_BYTES)
    throw new Error("Gateway discovery origin exceeds the UDP packet limit");

  const socket = createSocket("udp4");
  let closePromise;
  const close = () => {
    closePromise ??= new Promise((done) => {
      try {
        socket.close(done);
      } catch {
        done(); // A failed bind may leave the socket closed already.
      }
    });
    return closePromise;
  };
  try {
    socket.bind(port, bindAddress);
    await once(socket, "listening");
    socket.setTTL(1);
    if (multicastAddress) {
      // 系统默认组播接口可能走 VPN 或另一块网卡，导致客户端所在网段收不到应答。
      const addresses = new Set(
        bindAddress === "0.0.0.0"
          ? Object.values(networkInterfaces())
              .flatMap((entries) => entries ?? [])
              .filter(({ family, internal }) => family === "IPv4" && !internal)
              .map(({ address }) => address)
          : [bindAddress],
      );
      let joined = false;
      for (const address of addresses) {
        try {
          socket.addMembership(multicastAddress, address);
          joined = true;
        } catch {
          // 个别网卡可能禁用组播，也可能与已加入的地址共用一块网卡。
        }
      }
      if (!joined) socket.addMembership(multicastAddress);
    }
  } catch {
    await close();
    throw new Error("Could not start the gateway discovery UDP listener");
  }

  socket.on("error", () => {
    if (closePromise) return;
    console.warn("Gateway discovery stopped after a UDP socket error");
    void close();
  });
  let tokens = REPLY_BURST;
  let updatedAt = now();
  socket.on("message", (packet, peer) => {
    if (closePromise || peer.port === 0) return;
    const time = now();
    tokens = Math.min(REPLY_BURST, tokens + ((time - updatedAt) * REPLIES_PER_SECOND) / 1000);
    updatedAt = time;
    if (tokens < 1) return;
    const nonce = readNonce(packet);
    if (!nonce) return;
    tokens -= 1;

    const payload = [PROTOCOL, nonce, origin];
    const signature = sign(null, Buffer.from(JSON.stringify(payload)), key).toString("base64url");
    socket.send(JSON.stringify([...payload, signature]), peer.port, peer.address, () => {});
  });
  return { port: socket.address().port, close };
}
