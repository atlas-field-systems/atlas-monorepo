import { isAvailability } from "@atlas-field-systems/protocol";
import { invalidRequest, isDeclaration } from "@atlas-field-systems/api";
import { assignment as previousAssignment } from "../../sdk/index.js";
import { validReport } from "../../src/reports.js";
import * as z from "zod/mini";
import { once } from "node:events";
import type { Socket } from "node:net";
import { channel } from "./channel.js";
import { createServer, type TLSSocket } from "node:tls";
import type { FieldlinkFactory, Gateway } from "@atlas-field-systems/gateway/sdk";
import { advertise, network } from "./discovery.js";
import { tls, trustedRovers } from "./trust.js";

function refuse(reason: string, socket?: TLSSocket) {
  console.log(JSON.stringify({ event: "refused", at: new Date().toISOString(), reason }));
  if (socket?.writable) socket.end(JSON.stringify({ refused: reason }) + "\n");
}

const hello = z.looseObject({ fieldlinkPending: z.boolean(), previous: z.optional(previousAssignment) });
const fragment = z.looseObject({ sequence: z.number(), chunk: z.optional(z.string()) });

async function serve(socket: TLSSocket, localId: string, gateway: Gateway, chunkSize: number) {
  const { messages, send, close } = channel(socket);
  const uploads = new Map<number, { chunks: Buffer[]; offset: number }>();
  const first = await messages.next();
  if (first.done) return refuse("Rover disconnected before its declaration");
  const { fieldlinkPending, previous, ...asset } = hello.parse(first.value);
  if (!isDeclaration(asset)) throw Error(invalidRequest({ type: "register", requestId: "ip", asset }));
  const assignment = await gateway.register(localId, asset, previous);
  if (!assignment) return close();
  await gateway.backlog(localId, fieldlinkPending);
  send({ ...assignment, chunkSize });
  await gateway.contact(localId, "yes");
  try {
    for await (const message of messages) {
      if (socket.destroyed) break;
      if (isAvailability(message.availableCommands)) await gateway.availability(localId, message.availableCommands);
      else if (typeof message.fieldlinkPending === "boolean") await gateway.backlog(localId, message.fieldlinkPending);
      else {
        const { sequence, chunk, ...report } = fragment.parse(message);
        if (chunk !== undefined) {
          const file = uploads.get(sequence) ?? { chunks: [], offset: 0 };
          const bytes = Buffer.from(chunk, "base64");
          file.chunks.push(bytes);
          file.offset += bytes.length;
          uploads.set(sequence, file);
          send({ more: sequence, offset: file.offset });
          continue;
        }
        if (report.upload && typeof report.upload === "object") {
          report.upload = { ...report.upload, bytes: Buffer.concat(uploads.get(sequence)?.chunks ?? []) };
          uploads.delete(sequence);
        }
        if (validReport(report, assignment.assetId, new Date().toISOString())) await gateway.report(localId, report);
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
          const rover = trustedRovers(trust!).get(identity);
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
      server.on("connection", (socket: Socket) => {
        accepted.add(socket);
        socket.once("close", () => accepted.delete(socket));
      });
      server.on("tlsClientError", () => refuse("Could not verify rover file"));
      server.listen(0, network);
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw Error("Expected a listening port");
      withdraw = await advertise(address.port, ready => {
        if (!ready) this.reset();
        return gateway.health(ready, ready ? undefined : "Waiting for a network.");
      });
    },
  };
};

export default ip;

export const options = [{ name: "trust", label: "Gateway trust file", path: true }];
