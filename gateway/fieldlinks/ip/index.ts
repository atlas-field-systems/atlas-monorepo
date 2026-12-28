import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { createInterface } from "node:readline";
import { createServer, type TLSSocket } from "node:tls";
import type { FieldlinkFactory, Gateway } from "@atlas-field-systems/gateway/sdk";
import { advertise, network } from "./discovery.js";
import { tls, trustedRovers } from "./trust.js";

function refuse(reason: string, socket?: TLSSocket) {
  console.log(JSON.stringify({ event: "refused", at: new Date().toISOString(), reason }));
  if (socket?.writable) socket.end(JSON.stringify({ refused: reason }) + "\n");
}

async function serve(socket: TLSSocket, localId: string, gateway: Gateway) {
  const input = createInterface({ input: socket });
  input.on("error", error => {
    refuse(error.message);
    input.close();
  });
  const lines = input[Symbol.asyncIterator]();
  const first = await lines.next();
  if (first.done) return refuse("Rover disconnected before its declaration");
  const asset = JSON.parse(first.value);
  const assignment = await gateway.register(localId, asset);
  socket.write(JSON.stringify(assignment) + "\n");
  await gateway.contact(localId, "yes");
  try {
    for await (const line of lines) {
      const message = JSON.parse(line);
      if ("availableCommands" in message) await gateway.availability(localId, message.availableCommands);
      else await gateway.report(localId, message);
    }
  } finally {
    await gateway.contact(localId, "no");
  }
}

const ip: FieldlinkFactory = ({ trust }) => {
  const active = new Map<string, { socket: TLSSocket; done: Promise<void> }>();
  const identities = new WeakMap<TLSSocket, string>();
  return {
    send(localId, work) {
      active.get(localId)!.socket.write(JSON.stringify(work) + "\n");
    },
    async start(gateway) {
      const server = createServer({
        ...tls,
        pskCallback(socket, identity) {
          const rover = trustedRovers(trust).get(identity);
          if (!rover) return null;
          identities.set(socket, rover.localId);
          return rover.psk;
        },
      }, async socket => {
        const localId = identities.get(socket)!;
        // Let the previous socket finish forwarding its last reports and contact verdict.
        const previous = active.get(localId);
        if (previous && !previous.socket.readable) await previous.done;
        if (active.has(localId)) {
          return refuse("Local ID already connected", socket);
        }
        const done = serve(socket, localId, gateway)
          .catch(error => refuse(error instanceof Error ? error.message : String(error), socket))
          .finally(() => active.delete(localId));
        active.set(localId, { socket, done });
      });
      server.on("tlsClientError", () => refuse("Could not verify rover file"));
      server.listen(0, network);
      await once(server, "listening");
      await advertise((server.address() as AddressInfo).port);
    },
  };
};

export default ip;
