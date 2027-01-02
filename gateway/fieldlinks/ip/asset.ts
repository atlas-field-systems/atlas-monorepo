import { assignment, work } from "../../sdk/index.js";
import { log, save } from "../../src/io.js";
import * as z from "zod/mini";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { channel } from "./channel.js";
import { connect } from "node:tls";
import type { AssetEnd, Assignment, Declaration, Report } from "@atlas-field-systems/gateway/sdk";
import { observedThread, replay } from "../../sdk/replay.js";
import { discover } from "./discovery.js";
import { credential, tls } from "./trust.js";

async function authenticate(identity: string, psk: Buffer) {
  for await (const address of discover()) {
    const socket = connect({
      ...address,
      ...tls,
      pskCallback: () => ({ identity, psk }),
      // The PSK handshake authenticates the Gateway without a hostname or certificate.
      checkServerIdentity: () => undefined,
    });
    try {
      socket.setTimeout(5000, () => socket.destroy(Error("Gateway handshake timed out")));
      await once(socket, "secureConnect");
      socket.setTimeout(0);
      return socket;
    } catch {
      log("refused", { reason: "Could not verify Gateway with this rover file. Still looking." });
    }
  }
  throw Error("Discovery stopped");
}

const handshake = z.union([
  z.extend(assignment, { chunkSize: z.number() }), z.object({ refused: z.string() }),
]);
const packet = z.union([
  z.object({ more: z.number(), offset: z.number() }),
  z.object({ received: z.number() }),
  work,
]);
type Frame = Report & { sequence: number };

// One chunk per round trip leaves room for measurements and heartbeats.
function transmit(send: (message: unknown) => void, frame: Frame, chunkSize: number, offset = 0) {
  if (!("upload" in frame)) return send(frame);
  const { bytes, ...upload } = frame.upload;
  const { sequence, reportId } = frame;
  if (offset === bytes.length) return send({ sequence, reportId, upload });
  const chunk = Buffer.from(bytes.subarray(offset, offset + chunkSize));
  send({ chunk: chunk.toString("base64"), sequence });
}

export async function join(
  file: string | undefined, asset: Declaration, reassigned?: (next: Assignment) => void,
  { signal, retryMs = 1000 }: { signal?: AbortSignal; retryMs?: number } = {},
): Promise<AssetEnd> {
  if (!file) throw Error("Rover file required");
  const { identity, psk } = credential(readFileSync(file, "utf8"));
  const path = file + ".assignment";
  const saved = existsSync(path) ? assignment.parse(JSON.parse(readFileSync(path, "utf8"))) : undefined;
  let sequence = 0;
  let highest = 0;
  const pending = new Map<number, Frame>();
  async function open(current?: Assignment) {
    const previous = current ?? saved;
    for (;;) {
      signal?.throwIfAborted();
      const connection = channel(await authenticate(identity, psk));
      const fieldlinkPending = pending.size > 0;
      connection.send({ ...asset, fieldlinkPending, previous });
      const first = await connection.messages.next();
      const result = first.done ? undefined : handshake.parse(first.value);
      if (!result || "refused" in result) {
        connection.close();
        if (result && (!current || result.refused !== "Local ID already connected")) throw Error(result.refused);
        await delay(retryMs);
        continue;
      }
      const { chunkSize, ...reply } = result;
      save(path, reply);
      const sameRun = previous?.run === reply.run;
      const switched = sameRun && previous.assetId !== reply.assetId;
      highest = Math.max(sameRun ? highest : 0, reply.lastThread);
      if (current && (!sameRun || switched)) {
        for (const [id, report] of pending) {
          if (sameRun && ("upload" in report || "measurement" in report)) {
            if ("measurement" in report && report.measurement.report === "observation")
              report.measurement.sourceId = reply.assetId;
          } else {
            pending.delete(id);
            log("dropped", { reportId: report.reportId, reason: "Previous Asset registration" });
          }
        }
        reassigned?.(reply);
      }
      const catchingUp = new Set(pending.keys());
      if (fieldlinkPending !== (catchingUp.size > 0)) connection.send({ fieldlinkPending: catchingUp.size > 0 });
      for (const report of replay(pending.values())) transmit(connection.send, report, chunkSize);
      return { ...connection, catchingUp, chunkSize, assignment: reply, switched };
    }
  }
  let session = await open();
  return {
    switched: session.switched,
    nextThread() { return ++highest; },
    get assignment() { return session.assignment; },
    work: (async function* () {
      for (;;) {
        const { catchingUp } = session;
        for await (const frame of session.messages) {
          const message = packet.parse(frame);
          if ("more" in message) {
            transmit(session.send, pending.get(message.more)!, session.chunkSize, message.offset);
          } else if ("received" in message) {
            pending.delete(message.received);
            if (catchingUp.delete(message.received) && !catchingUp.size)
              session.send({ fieldlinkPending: false });
          } else yield message;
        }
        if (signal?.aborted) return;
        session = await open(session.assignment);
      }
    })(),
    availability(availableCommands) {
      asset.availableCommands = availableCommands;
      session.send({ availableCommands });
    },
    report(report) {
      highest = Math.max(highest, observedThread(report));
      const frame = { ...report, sequence: ++sequence };
      pending.set(sequence, frame);
      transmit(session.send, frame, session.chunkSize);
    },
  };
}

// The base elevation is in metres above the Protocol height reference.
export function fromLocalFix(fix: { latE7: number; lonE7: number; upCm: number; timeMs: number }, base: number) {
  return {
    report: "position" as const, measuredAt: new Date(fix.timeMs).toISOString(),
    position: { latitude: fix.latE7 / 1e7, longitude: fix.lonE7 / 1e7, altitude: base + fix.upCm / 100 },
  };
}
