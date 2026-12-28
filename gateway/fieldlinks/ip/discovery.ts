import { createSocket } from "node:dgram";
import { networkInterfaces } from "node:os";
import { on, once } from "node:events";

export const network = process.env.ATLAS_IP_INTERFACE ?? "0.0.0.0";
const group = "239.255.42.31";
const port = 42310;
const query = "Atlas IP Fieldlink";

export async function advertise(listenPort: number, health: (ready: boolean) => Promise<void>) {
  let socket: ReturnType<typeof createSocket> | undefined;
  let addresses: string;
  let ready: boolean | undefined;
  async function check() {
    const current = Object.values(networkInterfaces()).flat()
      .filter(entry => entry?.family === "IPv4").map(entry => entry!.address).join();
    if (current === addresses && ready) return;
    addresses = current;
    socket?.close();
    const udp = socket = createSocket({ type: "udp4", reuseAddr: true });
    udp.on("message", (message, peer) => {
      if (message.toString() === query)
        udp.send(String(listenPort), peer.port, peer.address);
    });
    udp.bind(port);
    await once(udp, "listening");
    const previous = ready;
    try {
      udp.addMembership(group, network);
      ready = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENODEV") throw error;
      ready = false;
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

export async function* discover() {
  const udp = createSocket("udp4");
  udp.bind(0, network);
  await once(udp, "listening");
  udp.setMulticastInterface(network);
  const ask = () => udp.send(query, port, group);
  const retry = setInterval(ask, 1000);
  ask();
  console.log(JSON.stringify({ event: "looking", at: new Date().toISOString() }));
  try {
    for await (const [message, peer] of on(udp, "message")) {
      yield { host: peer.address, port: Number(message.toString()), localAddress: network };
    }
  } finally {
    clearInterval(retry);
    udp.close();
  }
}
