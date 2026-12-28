import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { connect, TransportError } from "@atlas-field-systems/client";
import { reports, temporaryStorage } from "./reports.js";
import type { Assignment, Declaration, Fieldlink, Work } from "@atlas-field-systems/gateway/sdk";

async function connectCore(url: string, name: string) {
  while (true) {
    try {
      return await connect(url, { kind: "gateway", name });
    } catch (error) {
      if (!(error instanceof TransportError)) throw error;
      console.log(JSON.stringify({ event: "waiting", at: new Date().toISOString(), reason: error.message }));
      await delay(1000);
    }
  }
}

export async function start(url: string, name: string, link: Fieldlink) {
  const client = await connectCore(url, name);
  const dir = temporaryStorage();
  const assets = new Map<string, {
    assignment: Assignment;
    availableCommands: Declaration["availableCommands"];
    buffer: ReturnType<typeof reports>;
  }>();
  let live = true;
  const connections = new Map<string, { sent?: string }>();
  const handed = new Set<string>();
  const uncertain = new Set<string>();
  const pending = new Map<string, Promise<void>>();

  function deliver(localId: string) {
    if (!live) return;
    const { assetId } = assets.get(localId)!.assignment;
    const delivery = client.delivery(assetId);
    if (!delivery) return;
    // Capture every order as it arrives, even while a previous handoff awaits Core.
    const connection = connections.get(localId);
    const previous = pending.get(localId) ?? Promise.resolve();
    pending.set(localId, previous.then(async () => {
      // Core may have recorded a handoff just before its reply was lost.
      if (live && uncertain.has(assetId)) {
        for (const event of await client.workHistory(assetId)) {
          if (event.type === "handedOff") handed.add(event.taskId);
        }
        uncertain.delete(assetId);
      }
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
          const reply = await client.request({ type: "handoff", assetId, taskId: id, requestId: randomUUID() })
            .catch(error => {
              if (error instanceof TransportError && error.outcome === "unknown") uncertain.add(assetId);
              throw error;
            });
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
      if (!(error instanceof TransportError)) console.log(JSON.stringify({ event: "refused", reason: error.message }));
    }));
  }

  async function notify(request: Parameters<typeof client.request>[0]) {
    if (!live) return;
    try {
      const reply = await client.request(request);
      if (reply.type === "refused") throw Error(reply.reason);
    } catch (error) {
      if (!(error instanceof TransportError)) throw error;
      // The next snapshot triggers a fresh contact and availability report.
    }
  }

  client.watchStatus(status => {
    live = status === "live";
    console.log(JSON.stringify({ event: live ? "online" : "offline" }));
    if (!live) return;
    for (const [localId, { assignment, availableCommands, buffer }] of assets) {
      const { assetId } = assignment;
      const connected = connections.has(localId);
      buffer.resume();
      notify({ type: "contact", assetId, status: connected ? "yes" : "no", requestId: randomUUID() });
      if (connected) {
        connections.set(localId, {});
        notify({ type: "availability", assetId, availableCommands, requestId: randomUUID() });
      }
      deliver(localId);
    }
  });

  await link.start({
    async register(localId, asset) {
      const known = assets.get(localId);
      const reply = await client.request(known
        ? { type: "resumeAsset", requestId: randomUUID(), assetId: known.assignment.assetId }
        : { type: "register", requestId: randomUUID(), asset }).catch(error => {
          if (!(error instanceof TransportError)) throw error;
        });
      if (!reply) {
        if (known) known.availableCommands = asset.availableCommands;
        return known?.assignment;
      }
      if (reply.type === "refused") throw Error(reply.reason);
      if (!("assetId" in reply)) throw Error("Missing Asset ID");
      const assignment = { run: client.run, assetId: reply.assetId, lastThread: reply.lastThread };
      if (known) {
        known.assignment = assignment;
        await this.availability(localId, asset.availableCommands);
      } else {
        const buffer = reports(client, reply.assetId, dir);
        assets.set(localId, { assignment, availableCommands: asset.availableCommands, buffer });
        client.watchAsset(reply.assetId, () => deliver(localId));
      }
      return assignment;
    },
    async availability(localId, availableCommands) {
      const asset = assets.get(localId)!;
      asset.availableCommands = availableCommands;
      await notify({ type: "availability", requestId: randomUUID(), assetId: asset.assignment.assetId, availableCommands });
    },
    async contact(localId, status) {
      connections.delete(localId);
      const { assetId } = assets.get(localId)!.assignment;
      await notify({ type: "contact", requestId: randomUUID(), assetId, status });
      if (status === "yes") {
        connections.set(localId, {});
        deliver(localId);
      }
    },
    async backlog(localId, fieldlinkPending) {
      await assets.get(localId)!.buffer.fieldlink(fieldlinkPending);
    },
    async report(localId, report) {
      assets.get(localId)!.buffer.receive(report);
    },
  });
  console.log(JSON.stringify({ event: "listening", at: new Date().toISOString() }));
}
