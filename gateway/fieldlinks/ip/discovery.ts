import { createSocket } from "node:dgram";
import { once } from "node:events";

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

export async function discover() {
  const udp = createSocket("udp4");
  udp.bind(0, network);
  await once(udp, "listening");
  udp.setMulticastInterface(network);
  udp.send(query, port, group);
  const [message, peer] = await once(udp, "message");
  udp.close();
  return { host: peer.address, port: Number(message.toString()), localAddress: network };
}
