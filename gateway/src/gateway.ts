import { randomUUID } from "node:crypto";
import { connect } from "@atlas-field-systems/client";
import type { Fieldlink } from "@atlas-field-systems/gateway/sdk";

export async function start(url: string, name: string, link: Fieldlink) {
  const client = await connect(url, { kind: "gateway", name });
  const assets = new Map<string, string>();
  await link.start({
    async register(localId, asset) {
      const assetId = assets.get(localId);
      const reply = await client.request(assetId
        ? { type: "resumeAsset", requestId: randomUUID(), assetId }
        : { type: "register", requestId: randomUUID(), asset });
      if (reply.type === "refused") throw Error(reply.reason);
      if (!("assetId" in reply)) throw Error("Missing Asset ID");
      assets.set(localId, reply.assetId);
      if (assetId) await this.availability(localId, asset.availableCommands);
      return { run: client.run, assetId: reply.assetId, lastThread: reply.lastThread };
    },
    async availability(localId, availableCommands) {
      const reply = await client.request({
        type: "availability", requestId: randomUUID(), assetId: assets.get(localId)!, availableCommands,
      });
      if (reply.type === "refused") throw Error(reply.reason);
    },
    async contact(localId, status) {
      const reply = await client.request({
        type: "contact", requestId: randomUUID(), assetId: assets.get(localId)!, status,
      });
      if (reply.type === "refused") throw Error(reply.reason);
    },
    async report(localId, { reportId, measurement }) {
      const receivedAt = new Date().toISOString();
      const assetId = assets.get(localId)!;
      const forwardedAt = new Date().toISOString();
      const reply = await client.request({
        type: "report", requestId: randomUUID(), assetId, reportId, measurement,
      });
      if (reply.type === "refused") throw Error(reply.reason);
      console.log(JSON.stringify({ event: "forwarded", receivedAt, forwardedAt, assetId, reportId }));
    },
  });
  console.log(JSON.stringify({ event: "listening", at: new Date().toISOString() }));
}
