import { randomUUID } from "node:crypto";
import { connect } from "@atlas-field-systems/client";
import type { Fieldlink, Work } from "@atlas-field-systems/gateway/sdk";

export async function start(url: string, name: string, link: Fieldlink) {
  const client = await connect(url, { kind: "gateway", name });
  const assets = new Map<string, string>();
  const connections = new Map<string, { sent?: string }>();
  const handed = new Set<string>();
  const pending = new Map<string, Promise<void>>();

  function deliver(localId: string) {
    const assetId = assets.get(localId)!;
    const delivery = client.delivery(assetId);
    if (!delivery) return;
    // Capture every order as it arrives, even while a previous handoff awaits Core.
    const connection = connections.get(localId);
    const previous = pending.get(localId) ?? Promise.resolve();
    pending.set(localId, previous.then(async () => {
      const current = client.delivery(assetId);
      if (!current) return;
      for (const taskId of current.cancellations ?? []) {
        if (handed.has(taskId)) continue;
        const reply = await client.request({ type: "confirmUnsent", assetId, taskId, requestId: randomUUID() });
        if (reply.type === "refused") throw Error(reply.reason);
      }
      if (!connection || connections.get(localId) !== connection) return;
      const tasks: Work["tasks"] = [];
      for (const { id, action } of delivery.tasks) {
        if (!handed.has(id)) {
          const task = client.task(id)!;
          if (task.execution.cancelRequested || task.execution.state === "cancelled") continue;
          const reply = await client.request({ type: "handoff", assetId, taskId: id, requestId: randomUUID() });
          if (reply.type === "refused") throw Error(reply.reason);
          handed.add(id);
        }
        tasks.push({ id, action });
      }
      if (connections.get(localId) !== connection) return;
      const work: Work = {
        tasks, requestedSettings: delivery.requestedSettings,
        cancellations: client.delivery(assetId)?.cancellations?.filter(id => handed.has(id)) ?? [],
      };
      const encoded = JSON.stringify(work);
      if (encoded === connection.sent) return;
      link.send(localId, work);
      connection.sent = encoded;
    }).catch(error => {
      console.log(JSON.stringify({ event: "refused", reason: error.message }));
    }));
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
      connections.delete(localId);
      const reply = await client.request({
        type: "contact", requestId: randomUUID(), assetId: assets.get(localId)!, status,
      });
      if (reply.type === "refused") throw Error(reply.reason);
      if (status === "yes") {
        connections.set(localId, {});
        deliver(localId);
      }
    },
    async backlog(localId, fieldlinkPending) {
      const assetId = assets.get(localId)!;
      if (client.asset(assetId)?.catchingUp === fieldlinkPending) return;
      const reply = await client.request({
        type: "backlog", requestId: randomUUID(), assetId, gatewayPending: false, fieldlinkPending,
      });
      if (reply.type === "refused") throw Error(reply.reason);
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
