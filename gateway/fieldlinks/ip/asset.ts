import { connect } from "node:net";
import { createInterface } from "node:readline";
import type { AssetEnd, Declaration } from "@atlas-field-systems/gateway/sdk";
import { discover } from "./discovery.js";

export async function join(localId: string, asset: Declaration): Promise<AssetEnd> {
  const socket = connect(await discover());
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  socket.write(JSON.stringify({ localId, asset }) + "\n");
  return {
    assignment: JSON.parse((await lines.next()).value!),
    report(report) {
      socket.write(JSON.stringify(report) + "\n");
    },
  };
}
