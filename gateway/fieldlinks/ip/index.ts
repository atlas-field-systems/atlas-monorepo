import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { createInterface } from "node:readline";
import { createServer, type TLSSocket } from "node:tls";
import type { FieldlinkFactory, Gateway } from "@atlas-field-systems/gateway/sdk";
import { advertise, network } from "./discovery.js";
import { tls, trustedRovers } from "./trust.js";

function refuse(reason: string) {
  console.log(JSON.stringify({ event: "refused", at: new Date().toISOString(), reason }));
}

async function serve(socket: TLSSocket, localId: string, gateway: Gateway) {
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  const asset = JSON.parse((await lines.next()).value!);
  const assignment = await gateway.register(localId, asset);
  await gateway.contact(localId, "yes");
  socket.write(JSON.stringify(assignment) + "\n");
  for await (const line of lines) await gateway.report(localId, JSON.parse(line));
}

const ip: FieldlinkFactory = ({ trust }) => {
  const rovers = trustedRovers(trust);
  const active = new Set<string>();
  const identities = new WeakMap<TLSSocket, string>();
  return {
    async start(gateway) {
      const server = createServer({
        ...tls,
        pskCallback(socket, identity) {
          const rover = rovers.get(identity);
          if (!rover) return null;
          identities.set(socket, rover.localId);
          return rover.psk;
        },
      }, async socket => {
        const localId = identities.get(socket)!;
        if (active.has(localId)) {
          const reason = "Local ID already connected";
          refuse(reason);
          socket.end(JSON.stringify({ refused: reason }) + "\n");
          return;
        }
        active.add(localId);
        try {
          await serve(socket, localId, gateway);
        } finally {
          active.delete(localId);
        }
      });
      server.on("tlsClientError", () => refuse("Could not verify rover file"));
      server.listen(0, network);
      await once(server, "listening");
      await advertise((server.address() as AddressInfo).port);
    },
  };
};

export default ip;
