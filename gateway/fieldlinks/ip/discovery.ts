import { createSocket } from "node:dgram";
import { on, once } from "node:events";

export const network = process.env.ATLAS_IP_INTERFACE ?? "0.0.0.0";
const group = "239.255.42.31";
const port = 42310;
const query = "Atlas IP Fieldlink";

export async function advertise(listenPort: number) {
  const udp = createSocket({ type: "udp4", reuseAddr: true });
  udp.on("message", (message, peer) => {
    if (message.toString() === query)
      udp.send(String(listenPort), peer.port, peer.address);
  });
  udp.bind(port);
  await once(udp, "listening");
  udp.addMembership(group, network);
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
