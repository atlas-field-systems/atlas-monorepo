import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { connect } from "node:tls";
import type { AssetEnd, Declaration } from "@atlas-field-systems/gateway/sdk";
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
      await once(socket, "secureConnect");
      return socket;
    } catch {
      console.log(JSON.stringify({
        event: "refused", at: new Date().toISOString(),
        reason: "Could not verify Gateway with this rover file. Still looking.",
      }));
    }
  }
  throw Error("Discovery stopped");
}

export async function join(file: string | undefined, asset: Declaration): Promise<AssetEnd> {
  if (!file) throw Error("Rover file required");
  const { identity, psk } = credential(readFileSync(file, "utf8"));
  async function open() {
    const socket = await authenticate(identity, psk);
    const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
    socket.write(JSON.stringify(asset) + "\n");
    const reply = JSON.parse((await lines.next()).value!);
    if (reply.refused) throw Error(reply.refused);
    return { socket, lines, assignment: reply };
  }
  let session = await open();
  return {
    get assignment() { return session.assignment; },
    work: (async function* () {
      while (true) {
        for await (const line of session.lines) yield JSON.parse(line);
        session = await open();
      }
    })(),
    availability(availableCommands) {
      asset.availableCommands = availableCommands;
      session.socket.write(JSON.stringify({ availableCommands }) + "\n");
    },
    report(report) {
      session.socket.write(JSON.stringify(report) + "\n");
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
