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
  for (;;) {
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
type Registration = {
  assetId: string;
  connection?: Connection;
  tasks: Map<string, "recording" | "recorded" | "sent">;
  recover: boolean;
  pending: Promise<void>;
  unwatch(): void;
};
type Configuration = { core: string; name: string; fieldlink: string; key?: string };

export async function start(config: Configuration, link: Fieldlink, dir: string, startup: Startup) {
  const previous = readInstance(dir);
  const client = await connectCore(config.core, config.name, previous, config.key, startup);
  let run = client.run;
  let reports = storage(client, dir);
  const assets = new Map<string, {
    assignment: Assignment;
    work: Registration;
    availableCommands: Declaration["availableCommands"];
    buffer: ReturnType<typeof reports>;
  }>();
  let live = true;
  // Replaced registrations can still receive cancellations. Only the current one has a link.
  const registrations = new Map<string, Registration>();
  function watchWork(assetId: string, recover: boolean) {
    const known = registrations.get(assetId);
    if (known) return known;
    const work: Registration = {
      assetId, recover, tasks: new Map(), pending: Promise.resolve(),
      unwatch: client.watchAsset(assetId, () => deliver(work)),
    };
    registrations.set(assetId, work);
    return work;
  }

  function restoreWork() {
    for (const id of client.gateway(client.session.id)!.assetIds) deliver(watchWork(id, true));
  }

  function remember(localId: string, assignment: Assignment, availableCommands: Declaration["availableCommands"], recover = false) {
    const buffer = reports(assignment.assetId);
    assets.set(localId, { assignment, availableCommands, buffer, work: watchWork(assignment.assetId, recover) });
    return buffer;
  }

  const stopped = Promise.withResolvers<void>();
  const returning = previous?.run === run && previous.gatewayId === client.session.id;
  const admin = management(client, config.fieldlink, link, previous?.remote, returning ? previous.restart : undefined, {
    persist,
    async restart(target) {
      await link.stop();
      if (target === "fieldlink") await link.start(gateway);
      else {
        client.close();
        stopped.resolve();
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

  async function request(input: Parameters<typeof client.request>[0]) {
    const reply = await client.request(input);
    if (reply.type === "refused") throw Error(reply.reason);
    return reply;
  }

  async function notify(input: Parameters<typeof client.request>[0]) {
    if (live) await request(input).catch(error => {
      // The next snapshot triggers a fresh contact and availability report.
      if (!(error instanceof TransportError)) throw error;
    });
  }

  async function handoff(work: Registration, taskId: string) {
    work.tasks.set(taskId, "recording");
    try {
      await request({ type: "handoff", assetId: work.assetId, taskId, requestId: randomUUID() });
      work.tasks.set(taskId, "recorded");
    } catch (error) {
      work.tasks.delete(taskId);
      if (error instanceof TransportError && error.outcome === "unknown") work.recover = true;
      throw error;
    }
    deliver(work);
  }

  type Delivery = NonNullable<ReturnType<typeof client.delivery>>;
  function send(work: Registration, connection: Connection, delivery: Delivery, intent: "stop" | "order") {
    const stopping = intent === "stop";
    const { sent } = connection;
    const known = (id: string) => {
      const state = work.tasks.get(id);
      return state === "sent" || (!stopping && state === "recorded");
    };
    const cancellations = delivery.cancellations?.filter(known) ?? [];
    const pause = delivery.requestedSettings.pause === true;
    if (stopping && !(pause && !sent?.requestedSettings.pause) && cancellations.every(id => sent?.cancellations.includes(id))) return;
    const next: Work = {
      tasks: delivery.tasks.filter(task => known(task.id)).map(({ id, action }) => ({ id, action })),
      requestedSettings: stopping ? { ...sent?.requestedSettings, ...pause && { pause } } : delivery.requestedSettings,
      cancellations,
    };
    if (isDeepStrictEqual(next, sent)) return;
    link.send(connection.localId, next);
    connection.sent = next;
    for (const { id } of next.tasks) work.tasks.set(id, "sent");
  }

  function stop(work: Registration) {
    if (!work.connection || work.recover) return;
    const delivery = client.delivery(work.assetId);
    if (delivery) send(work, work.connection, delivery, "stop");
  }

  function deliver(work: Registration) {
    if (!live) return;
    // A pause or cancellation of work already sent never waits for a new handoff.
    stop(work);
    const { assetId, connection, tasks } = work;
    const assignedRun = run;
    work.pending = work.pending.then(async () => {
      if (live && work.recover) {
        const history = await client.workHistory(assetId);
        if (assignedRun !== client.run) return;
        for (const event of history) if (event.type === "handedOff") tasks.set(event.taskId, "sent");
        work.recover = false;
        stop(work);
      }
      const current = client.delivery(assetId);
      if (!current) return;
      for (const taskId of current.cancellations ?? []) {
        if (!tasks.has(taskId)) await request({ type: "confirmUnsent", assetId, taskId, requestId: randomUUID() });
      }
      if (!connection || work.connection !== connection) return;
      const delivery = client.delivery(assetId);
      if (!delivery) return;
      // Record handoffs concurrently and recheck the full order after each reply.
      const waiting = delivery.tasks.filter(({ id }) => !tasks.has(id) || tasks.get(id) === "recording");
      for (const { id, execution } of waiting)
        if (!tasks.has(id) && !execution.cancelRequested) handoff(work, id).catch(deliveryError);
      if (!waiting.length) send(work, connection, delivery, "order");
    }).catch(deliveryError);
  }

  client.watchStatus(status => {
    live = status === "live";
    console.log(JSON.stringify({ event: live ? "online" : "offline", gatewayId: client.session.id, at: new Date().toISOString() }));
    if (!live) return;
    void admin.online(run !== client.run);
    if (run !== client.run) {
      link.reset();
      for (const work of registrations.values()) work.unwatch();
      registrations.clear();
      assets.clear();
      run = client.run;
      reports = storage(client, dir);
      persist();
      return;
    }
    for (const [localId, { assignment, availableCommands, buffer, work }] of assets) {
      const { assetId } = assignment;
      const connected = work.connection;
      buffer.resume();
      void notify({ type: "contact", assetId, status: connected ? "yes" : "no", requestId: randomUUID() });
      if (connected) {
        work.connection = { localId };
        void notify({ type: "availability", assetId, availableCommands, requestId: randomUUID() });
      }
    }
    restoreWork();
  });

  if (returning) {
    for (const [localId, assignment] of previous.assets) {
      const { assetId } = assignment;
      void notify({ type: "contact", assetId, status: "no", requestId: randomUUID() });
      remember(localId, assignment, client.asset(assetId)!.availability, true).resume();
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
      const reply = await request(known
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
      if (!("assetId" in reply)) throw Error("Missing Asset ID");
      const assignment = { run: client.run, assetId: reply.assetId,
        lastThread: Math.max(reply.lastThread, known?.buffer.lastThread ?? 0) };
      if (known) {
        known.assignment = assignment;
        await this.availability(localId, asset.availableCommands);
      } else {
        if (saved) delete saved.work.connection;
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
      const work = assets.get(localId)?.work;
      if (!work) return;
      const { assetId } = work;
      delete work.connection;
      await notify({ type: "contact", requestId: randomUUID(), assetId, status });
      if (status === "yes") {
        work.connection = { localId };
        deliver(work);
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
  await stopped.promise;
}
