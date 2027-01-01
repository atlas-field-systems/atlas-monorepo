import { createSocket, type Socket } from "node:dgram";
import { networkInterfaces } from "node:os";
import { EventEmitter, on, once } from "node:events";

export const network = process.env.ATLAS_IP_INTERFACE ?? "0.0.0.0";
const group = "239.255.42.31";
const port = 42310;
const query = "Atlas IP Fieldlink";

function interfaces() {
  if (network !== "0.0.0.0") return [[network]];
  return Object.values(networkInterfaces()).map(entries =>
    (entries ?? []).filter(e => e.family === "IPv4" && !e.internal).map(e => e.address)
  ).filter(addresses => addresses.length);
}

export async function advertise(listenPort: number, health: (ready: boolean) => Promise<void>) {
  let socket: Socket | undefined;
  let joined: string | undefined;
  let ready: boolean | undefined;
  async function check() {
    // Multicast membership is per interface, even when it has several addresses.
    const current = interfaces().map(([address]) => address);
    const key = current.join();
    if (key === joined) return;
    joined = key;
    socket?.close();
    const udp = socket = createSocket({ type: "udp4", reuseAddr: true });
    udp.on("message", (message, peer) => {
      if (message.toString() === query)
        udp.send(String(listenPort), peer.port, peer.address);
    });
    udp.bind(port);
    await once(udp, "listening");
    const previous = ready;
    ready = false;
    for (const address of current) {
      try {
        udp.addMembership(group, address);
        ready = true;
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENODEV")) throw error;
        joined = undefined;
      }
    }
    if (ready !== previous) await health(ready);
  }
  await check();
  const timer = setInterval(check, 1000);
  return () => {
    clearInterval(timer);
    socket?.close();
  };
}

export async function* discover(): AsyncGenerator<{ host: string; port: number; localAddress: string }> {
  const sockets = new Map<string, Socket>();
  const replies = new EventEmitter();
  function ask() {
    const current = interfaces().flat();
    for (const [address, udp] of sockets) {
      if (current.includes(address)) continue;
      udp.close();
      sockets.delete(address);
    }
    for (const localAddress of current) {
      const existing = sockets.get(localAddress);
      if (existing) {
        existing.send(query, port, group);
        continue;
      }
      // Keep each reply paired with the source address for the TLS connection.
      const udp = createSocket("udp4");
      sockets.set(localAddress, udp);
      udp.on("message", (message, peer) => {
        replies.emit("reply", { host: peer.address, port: Number(message.toString()), localAddress });
      });
      udp.bind(0, localAddress, () => {
        udp.setMulticastInterface(localAddress);
        udp.send(query, port, group);
      });
    }
  }
  const retry = setInterval(ask, 1000);
  ask();
  console.log(JSON.stringify({ event: "looking", at: new Date().toISOString() }));
  try {
    for await (const [reply] of on(replies, "reply")) yield reply;
  } finally {
    clearInterval(retry);
    for (const udp of sockets.values()) udp.close();
  }
}
