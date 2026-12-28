import { randomUUID } from "node:crypto";
import { connect } from "@atlas-field-systems/client";
import type { Fieldlink, Work } from "@atlas-field-systems/gateway/sdk";

export async function start(url: string, name: string, link: Fieldlink) {
  const client = await connect(url, { kind: "gateway", name });
  const assets = new Map<string, string>();
  const online = new Set<string>();
  const sent = new Map<string, string>();

  function deliver(localId: string) {
    if (!online.has(localId)) return;
    const delivery = client.delivery(assets.get(localId)!);
    if (!delivery) return;
    const work: Work = {
      tasks: delivery.tasks.map(({ id, action }) => ({ id, action })),
      cancellations: delivery.cancellations ?? [],
      requestedSettings: delivery.requestedSettings,
    };
    const current = JSON.stringify(work);
    if (current === sent.get(localId)) return;
    link.send(localId, work);
    sent.set(localId, current);
  }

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
      else client.watchAsset(reply.assetId, () => deliver(localId));
      return { run: client.run, assetId: reply.assetId, lastThread: reply.lastThread };
    },
    async availability(localId, availableCommands) {
      const reply = await client.request({
        type: "availability", requestId: randomUUID(), assetId: assets.get(localId)!, availableCommands,
      });
      if (reply.type === "refused") throw Error(reply.reason);
    },
    async contact(localId, status) {
      online.delete(localId);
      sent.delete(localId);
      const reply = await client.request({
        type: "contact", requestId: randomUUID(), assetId: assets.get(localId)!, status,
      });
      if (reply.type === "refused") throw Error(reply.reason);
      if (status === "yes") {
        online.add(localId);
        deliver(localId);
      }
    },
    async report(localId, report) {
      const { reportId } = report;
      const receivedAt = new Date().toISOString();
      const assetId = assets.get(localId)!;
      const forwardedAt = new Date().toISOString();
      const base = { requestId: randomUUID(), assetId, reportId };
      const reply = await client.request("queue" in report
        ? { ...base, type: "queue", queue: report.queue }
        : "update" in report
          ? { ...base, type: "task", update: report.update }
          : { ...base, type: "report", measurement: report.measurement });
      if (reply.type === "refused") throw Error(reply.reason);
      if ("measurement" in report) console.log(JSON.stringify({ event: "forwarded", receivedAt, forwardedAt, assetId, reportId }));
    },
  });
  console.log(JSON.stringify({ event: "listening", at: new Date().toISOString() }));
}
