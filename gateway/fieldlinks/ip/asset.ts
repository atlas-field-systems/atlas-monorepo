import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { connect } from "node:tls";
import type { AssetEnd, Declaration } from "@atlas-field-systems/gateway/sdk";
import { discover } from "./discovery.js";
import { credential, tls } from "./trust.js";

export async function join(file: string | undefined, asset: Declaration): Promise<AssetEnd> {
  if (!file) throw Error("Rover file required");
  const { identity, psk } = credential(readFileSync(file, "utf8"));
  const socket = connect({
    ...await discover(),
    ...tls,
    pskCallback: () => ({ identity, psk }),
    // The PSK handshake authenticates the Gateway without a hostname or certificate.
    checkServerIdentity: () => undefined,
  });
  try {
    await once(socket, "secureConnect");
  } catch {
    throw Error("Could not verify Gateway with this rover file");
  }
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  socket.write(JSON.stringify(asset) + "\n");
  const reply = JSON.parse((await lines.next()).value!);
  if (reply.refused) throw Error(reply.refused);
  return {
    assignment: reply,
    report(report) {
      socket.write(JSON.stringify(report) + "\n");
    },
  };
}
