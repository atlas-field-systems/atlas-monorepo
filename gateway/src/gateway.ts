import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { connect, TransportError, VersionError } from "@atlas-field-systems/client";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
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

type Connection = { localId: string; sent?: Work };
type Configuration = { core: string; name: string; fieldlink: string; key?: string };

export async function start(config: Configuration, link: Fieldlink, dir: string, startup: Startup) {
  const previous = readInstance(dir);
  const client = await connectCore(config.core, config.name, previous, config.key, startup);
  let run = client.run;
  let reports = storage(client, dir);
  const assets = new Map<string, {
    assignment: Assignment;
    availableCommands: Declaration["availableCommands"];
    buffer: ReturnType<typeof reports>;
  }>();
  let live = true;
  // Every registration can have cancellations, but only the current one has a Fieldlink connection.
  const workWatches = new Map<string, () => void>();
  const connections = new Map<string, Connection>();
  const handed = new Set<string>();
  // Tasks sent to the Fieldlink, so the Asset may already have them.
  const given = new Set<string>();
  const handingOff = new Set<string>();
  const uncertain = new Set<string>();
  const pending = new Map<string, Promise<void>>();

  function watchWork(assetId: string) {
    workWatches.set(assetId, client.watchAsset(assetId, () => deliver(assetId)));
  }

  function restoreWork() {
    // Core knows every registration, including replaced ones and those whose reply was lost.
    for (const assetId of client.gateway(client.session.id)!.assetIds) {
      if (!workWatches.has(assetId)) {
        uncertain.add(assetId);
        watchWork(assetId);
      }
      deliver(assetId);
    }
  }

  function remember(localId: string, assignment: Assignment, availableCommands: Declaration["availableCommands"]) {
    const buffer = reports(assignment.assetId);
    assets.set(localId, { assignment, availableCommands, buffer });
    return buffer;
  }

  let finish: () => void;
  const stopped = new Promise<void>(resolve => { finish = resolve; });
  const returning = previous?.run === run && previous.gatewayId === client.session.id;
  const admin = management(client, config.fieldlink, link, previous?.remote, returning ? previous.restart : undefined, {
    persist,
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

  function deliveryError(error: Error) {
    if (error instanceof TransportError) return;
    console.log(JSON.stringify({ event: "refused", at: new Date().toISOString(), reason: error.message }));
  }

  async function handoff(assetId: string, taskId: string) {
    handingOff.add(taskId);
    try {
      const reply = await client.request({ type: "handoff", assetId, taskId, requestId: randomUUID() });
      if (reply.type === "refused") throw Error(reply.reason);
      handed.add(taskId);
    } catch (error) {
      if (error instanceof TransportError && error.outcome === "unknown") uncertain.add(assetId);
      throw error;
    } finally {
      handingOff.delete(taskId);
    }
    deliver(assetId);
  }

  function send(connection: Connection, work: Work) {
    if (isDeepStrictEqual(work, connection.sent)) return;
    link.send(connection.localId, work);
    connection.sent = work;
    for (const { id } of work.tasks) given.add(id);
  }

  // A late stop can't be taken back, so it never waits for a handoff. New Tasks and a resume stay behind.
  function stop(assetId: string) {
    const connection = connections.get(assetId);
    if (!connection || uncertain.has(assetId)) return;
    const delivery = client.delivery(assetId);
    if (!delivery) return;
    const { sent } = connection;
    const pause = delivery.requestedSettings.pause === true;
    const cancellations = delivery.cancellations?.filter(id => given.has(id)) ?? [];
    if (!(pause && !sent?.requestedSettings.pause) && cancellations.every(id => sent?.cancellations.includes(id))) return;
    send(connection, {
      tasks: delivery.tasks.filter(task => given.has(task.id)).map(({ id, action }) => ({ id, action })),
      requestedSettings: { ...sent?.requestedSettings, ...pause && { pause } },
      cancellations,
    });
  }

  function deliver(assetId: string) {
    if (!live) return;
    stop(assetId);
    const assignedRun = run;
    const connection = connections.get(assetId);
    const previous = pending.get(assetId) ?? Promise.resolve();
    pending.set(assetId, previous.then(async () => {
      // Core records handoffs before delivery. Recover them after a restart or a lost reply.
      if (live && uncertain.has(assetId)) {
        const history = await client.workHistory(assetId);
        if (assignedRun !== client.run) return;
        for (const event of history) {
          if (event.type !== "handedOff") continue;
          handed.add(event.taskId);
          given.add(event.taskId);
        }
        uncertain.delete(assetId);
        stop(assetId);
      }
      const current = client.delivery(assetId);
      if (!current) return;
      for (const taskId of current.cancellations ?? []) {
        if (handed.has(taskId) || handingOff.has(taskId)) continue;
        const reply = await client.request({ type: "confirmUnsent", assetId, taskId, requestId: randomUUID() });
        if (reply.type === "refused") throw Error(reply.reason);
      }
      if (!connection || connections.get(assetId) !== connection) return;
      const delivery = client.delivery(assetId);
      if (!delivery) return;
      // Record independent handoffs together. Each reply rechecks the entire current order.
      const waiting = delivery.tasks.filter(task => !handed.has(task.id));
      for (const { id, execution } of waiting) {
        if (handingOff.has(id) || execution.cancelRequested) continue;
        handoff(assetId, id).catch(deliveryError);
      }
      if (waiting.length) return;
      send(connection, {
        tasks: delivery.tasks.map(({ id, action }) => ({ id, action })),
        requestedSettings: delivery.requestedSettings,
        cancellations: delivery.cancellations?.filter(id => handed.has(id)) ?? [],
      });
    }).catch(deliveryError));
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
    console.log(JSON.stringify({ event: live ? "online" : "offline", gatewayId: client.session.id, at: new Date().toISOString() }));
    if (!live) return;
    admin.online(run !== client.run);
    if (run !== client.run) {
      link.reset();
      for (const unwatch of workWatches.values()) unwatch();
      workWatches.clear();
      assets.clear();
      connections.clear();
      handed.clear();
      given.clear();
      handingOff.clear();
      uncertain.clear();
      pending.clear();
      run = client.run;
      reports = storage(client, dir);
      persist();
      return;
    }
    for (const [localId, { assignment, availableCommands, buffer }] of assets) {
      const { assetId } = assignment;
      const connected = connections.has(assetId);
      buffer.resume();
      notify({ type: "contact", assetId, status: connected ? "yes" : "no", requestId: randomUUID() });
      if (connected) {
        connections.set(assetId, { localId });
        notify({ type: "availability", assetId, availableCommands, requestId: randomUUID() });
      }
    }
    restoreWork();
  });

  if (returning) {
    for (const [localId, assignment] of previous.assets) {
      const { assetId } = assignment;
      notify({ type: "contact", assetId, status: "no", requestId: randomUUID() });
      remember(localId, assignment, client.asset(assetId)!.availability).resume();
    }
  }
  restoreWork();
  persist();

  const gateway: Gateway = {
    async health(ready, reason) {
      await admin.health(ready);
      if (ready) console.log(JSON.stringify({ event: "listening", gatewayId: client.session.id, at: new Date().toISOString() }));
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
        if (saved) connections.delete(saved.assignment.assetId);
        watchWork(assignment.assetId);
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
      const { assetId } = assets.get(localId)!.assignment;
      connections.delete(assetId);
      await notify({ type: "contact", requestId: randomUUID(), assetId, status });
      if (status === "yes") {
        connections.set(assetId, { localId });
        deliver(assetId);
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
  admin.started();
  await stopped;
}
