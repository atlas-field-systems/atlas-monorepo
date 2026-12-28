import { once } from "node:events";
import type { AddressInfo, Socket } from "node:net";
import { channel } from "./channel.js";
import { createServer, type TLSSocket } from "node:tls";
import type { FieldlinkFactory, Gateway } from "@atlas-field-systems/gateway/sdk";
import { advertise, network } from "./discovery.js";
import { tls, trustedRovers } from "./trust.js";

function refuse(reason: string, socket?: TLSSocket) {
  console.log(JSON.stringify({ event: "refused", at: new Date().toISOString(), reason }));
  if (socket?.writable) socket.end(JSON.stringify({ refused: reason }) + "\n");
}

async function serve(socket: TLSSocket, localId: string, gateway: Gateway, chunkSize: number) {
  const { messages, send, close } = channel(socket);
  const uploads = new Map<number, { chunks: Buffer[]; offset: number }>();
  const first = await messages.next();
  if (first.done) return refuse("Rover disconnected before its declaration");
  const { fieldlinkPending, previous, ...asset } = first.value;
  const assignment = await gateway.register(localId, asset, previous);
  if (!assignment) return close();
  await gateway.backlog(localId, fieldlinkPending);
  send({ ...assignment, chunkSize });
  await gateway.contact(localId, "yes");
  try {
    for await (const message of messages) {
      if (socket.destroyed) break;
      if ("availableCommands" in message) await gateway.availability(localId, message.availableCommands);
      else if ("fieldlinkPending" in message) await gateway.backlog(localId, message.fieldlinkPending);
      else if ("chunk" in message) {
        const file = uploads.get(message.sequence) ?? { chunks: [], offset: 0 };
        const chunk = Buffer.from(message.chunk, "base64");
        file.chunks.push(chunk);
        file.offset += chunk.length;
        uploads.set(message.sequence, file);
        send({ more: message.sequence, offset: file.offset });
      } else {
        const { sequence, ...report } = message;
        if ("upload" in report) {
          report.upload.bytes = Buffer.concat(uploads.get(sequence)?.chunks ?? []);
          uploads.delete(sequence);
        }
        await gateway.report(localId, report);
        send({ received: sequence });
      }
    }
  } finally {
    await gateway.contact(localId, "no");
  }
}

export const type = "ip";

const ip: FieldlinkFactory = ({ trust }) => {
  const accepted = new Set<Socket>();
  const active = new Map<string, { socket: TLSSocket; done: Promise<void> }>();
  const identities = new WeakMap<TLSSocket, string>();
  let server: ReturnType<typeof createServer>;
  let withdraw: () => void;
  const chunkSize = {
    description: "File data sent per round trip", value: 64, unit: "KiB", requiresRestart: true,
  };
  return {
    settings: { chunkSize },
    edit(name, value) {
      if (name !== "chunkSize" || typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 1024)
        throw Error("Use a whole number from 1 to 1024 KiB per chunk.");
      chunkSize.value = value;
    },
    diagnostics() {
      return { connected: { description: "Connected Assets", value: active.size } };
    },
    async stop() {
      withdraw();
      const closed = once(server, "close");
      server.close();
      this.reset();
      for (const socket of accepted) socket.destroy();
      await Promise.all(Array.from(active.values(), session => session.done));
      await closed;
    },
    reset() {
      for (const { socket } of active.values()) socket.destroy();
    },
    send(localId, work) {
      const { socket } = active.get(localId)!;
      if (socket.writable) socket.write(JSON.stringify(work) + "\n");
    },
    async start(gateway) {
      const bytes = chunkSize.value * 1024;
      const listener = createServer({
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
        if (!listener.listening) return;
        if (active.has(localId)) {
          return refuse("Local ID already connected", socket);
        }
        const done = serve(socket, localId, gateway, bytes)
          .catch(error => refuse(error instanceof Error ? error.message : String(error), socket))
          .finally(() => active.delete(localId));
        active.set(localId, { socket, done });
      });
      server = listener;
      // TCP accepts the socket before TLS identifies the rover.
      server.on("connection", socket => {
        accepted.add(socket);
        socket.once("close", () => accepted.delete(socket));
      });
      server.on("tlsClientError", () => refuse("Could not verify rover file"));
      server.listen(0, network);
      await once(server, "listening");
      withdraw = await advertise((server.address() as AddressInfo).port, ready => {
        if (!ready) this.reset();
        return gateway.health(ready, ready ? undefined : "Waiting for a network.");
      });
    },
  };
};

export default ip;

export const options = [{ name: "trust", label: "Gateway trust file", path: true }];
