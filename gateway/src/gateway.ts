import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { connect, TransportError, VersionError } from "@atlas-field-systems/client";
import { join } from "node:path";
import { readInstance, save, type Instance } from "./instance.js";
import { management } from "./management.js";
import { storage } from "./reports.js";
import type { Assignment, Declaration, Fieldlink, Gateway, Work } from "@atlas-field-systems/gateway/sdk";

function mismatch(error: VersionError) {
  const update = error.update === "core" ? "Core" : "Gateway";
  return `Core API ${error.coreVersion}, Gateway API ${error.clientVersion}. Update ${update}.`;
}

type Startup = (failure?: string) => Promise<void>;

async function connectCore(url: string, name: string, previous?: Instance, key?: string, startup?: Startup) {
  const identity = key ? { key } : { gatewayId: previous?.gatewayId, previousRun: previous?.run };
  while (true) {
    try {
      return await connect(url, { kind: "gateway", name, ...identity }, {
        onVersionMismatch(error) {
          console.log(JSON.stringify({ at: new Date().toISOString(), event: "error", error: mismatch(error) }));
        },
      });
    } catch (error) {
      if (error instanceof VersionError) throw Error(mismatch(error));
      if (!(error instanceof TransportError)) throw error;
      await startup?.(error.message);
      await delay(1000);
    }
  }
}

export async function start(url: string, name: string, link: Fieldlink, dir: string, key: string | undefined, startup: Startup) {
  const previous = readInstance(dir);
  const client = await connectCore(url, name, previous, key, startup);
  let run = client.run;
  let reports = storage(client, dir);
  const assets = new Map<string, {
    assignment: Assignment;
    availableCommands: Declaration["availableCommands"];
    buffer: ReturnType<typeof reports>;
    unwatch: () => void;
  }>();
  let live = true;
  const connections = new Map<string, { sent?: string; ready?: boolean }>();
  const handed = new Set<string>();
  const uncertain = new Set<string>();
  const pending = new Map<string, Promise<void>>();

  function remember(localId: string, assignment: Assignment, availableCommands: Declaration["availableCommands"]) {
    const buffer = reports(assignment.assetId);
    const unwatch = client.watchAsset(assignment.assetId, () => deliver(localId));
    assets.set(localId, { assignment, availableCommands, buffer, unwatch });
    return buffer;
  }

  let finish: () => void;
  const stopped = new Promise<void>(resolve => { finish = resolve; });
  const returning = previous?.run === run && previous.gatewayId === client.session.id;
  const admin = management(client, link, previous?.remote, returning ? previous.restart : undefined, {
    persist,
    connected: () => Array.from(connections.keys(), id => assets.get(id)!.assignment.assetId),
    ready: () => new Set(Array.from(connections)
      .filter(([, connection]) => connection.ready)
      .map(([id]) => assets.get(id)!.assignment.assetId)),
    async restart(target) {
      await link.stop();
      if (target === "fieldlink") await link.start(gateway);
      else {
        client.close();
        finish();
      }
    },
  });

  function persist() {
    save(join(dir, "instance.json"), {
      restart: admin.pending(),
      remote: admin.values(), run: client.run, gatewayId: client.session.id,
      assets: Array.from(assets, ([id, asset]) => [id, asset.assignment]),
    } satisfies Instance);
  }

  function deliver(localId: string) {
    if (!live) return;
    const { assetId, run: assignedRun } = assets.get(localId)!.assignment;
    const delivery = client.delivery(assetId);
    if (!delivery) return;
    // Capture every order as it arrives, even while a previous handoff awaits Core.
    const connection = connections.get(localId);
    const previous = pending.get(localId) ?? Promise.resolve();
    pending.set(localId, previous.then(async () => {
      // Core records handoffs before delivery. Recover them after a restart or a lost reply.
      if (live && uncertain.has(assetId)) {
        const history = await client.workHistory(assetId);
        if (assignedRun !== client.run) return;
        for (const event of history) {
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
      if (!(error instanceof TransportError)) console.log(JSON.stringify({ event: "refused", at: new Date().toISOString(), reason: error.message }));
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
    console.log(JSON.stringify({ event: live ? "online" : "offline", at: new Date().toISOString() }));
    if (!live) return;
    admin.online(run !== client.run);
    if (run !== client.run) {
      link.reset();
      for (const asset of assets.values()) asset.unwatch();
      assets.clear();
      connections.clear();
      handed.clear();
      uncertain.clear();
      pending.clear();
      run = client.run;
      reports = storage(client, dir);
      persist();
      return;
    }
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

  if (returning) {
    for (const [localId, assignment] of previous.assets) {
      const { assetId } = assignment;
      remember(localId, assignment, client.asset(assetId)!.availability).resume();
      uncertain.add(assetId);
      deliver(localId);
    }
  }
  persist();

  const gateway: Gateway = {
    async ready(localId) {
      const connection = connections.get(localId);
      if (connection) {
        connection.ready = true;
        await admin.confirm();
      }
    },
    async health(ready, reason) {
      await admin.health(ready);
      if (ready) console.log(JSON.stringify({ event: "listening", at: new Date().toISOString() }));
      await startup(reason);
    },
    async register(localId, asset, last) {
      const saved = assets.get(localId);
      const known = last && (last.run !== run || last.assetId !== saved?.assignment.assetId) ? undefined : saved;
      const reply = await client.request(known
        ? { type: "resumeAsset", requestId: randomUUID(), assetId: known.assignment.assetId }
        : { type: "register", requestId: randomUUID(), asset }).catch(error => {
          if (!(error instanceof TransportError)) throw error;
        });
      if (!reply) {
        if (!known) return;
        known.availableCommands = asset.availableCommands;
        const lastThread = Math.max(known.assignment.lastThread, known.buffer.lastThread);
        return { ...known.assignment, lastThread };
      }
      if (reply.type === "refused") throw Error(reply.reason);
      if (!("assetId" in reply)) throw Error("Missing Asset ID");
      const assignment = { run: client.run, assetId: reply.assetId,
        lastThread: Math.max(reply.lastThread, known?.buffer.lastThread ?? 0) };
      if (known) {
        known.assignment = assignment;
        await this.availability(localId, asset.availableCommands);
      } else {
        saved?.unwatch();
        remember(localId, assignment, asset.availableCommands);
        persist();
      }
      return assignment;
    },
    async availability(localId, availableCommands) {
      const asset = assets.get(localId)!;
      asset.availableCommands = availableCommands;
      await notify({ type: "availability", requestId: randomUUID(), assetId: asset.assignment.assetId, availableCommands });
    },
    async contact(localId, status) {
      if (!assets.has(localId)) return;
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
  };
  await link.start(gateway);
  await stopped;
}
