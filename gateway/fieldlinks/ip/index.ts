import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import { createInterface } from "node:readline";
import type { Fieldlink, Gateway } from "@atlas-field-systems/gateway/sdk";
import { advertise } from "./discovery.js";

async function serve(socket: Socket, gateway: Gateway) {
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  const { localId, asset } = JSON.parse((await lines.next()).value!);
  const assignment = await gateway.register(localId, asset);
  await gateway.contact(localId, "yes");
  socket.write(JSON.stringify(assignment) + "\n");
  for await (const line of lines) await gateway.report(localId, JSON.parse(line));
}

export default {
  async start(gateway) {
    const server = createServer(socket => serve(socket, gateway));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    await advertise((server.address() as import("node:net").AddressInfo).port);
  },
} satisfies Fieldlink;
