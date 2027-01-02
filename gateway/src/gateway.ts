import { TransportError, type Unsent } from "@atlas-field-systems/client";
import { type Configuration, type Startup, connectCore, interrupted } from "./core.js";
import { log, save } from "./io.js";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { readInstance, type Instance } from "./instance.js";
import { management } from "./management.js";
import { storage } from "./reports.js";
import type { Assignment, Declaration, Fieldlink, Gateway, Work } from "@atlas-field-systems/gateway/sdk";

type Connection = { localId: string; sent?: Work };

export async function start(config: Configuration, link: Fieldlink, dir: string, startup: Startup) {
  const previous = readInstance(dir);
  const client = await connectCore(config, previous, startup);
  let run = client.run;
  let reports = storage(client, dir);
  const assets = new Map<string, {
    assignment: Assignment;
    work: ReturnType<typeof follow>;
    availableCommands: Declaration["availableCommands"];
    buffer: ReturnType<typeof reports>;
  }>();
  let live = true;
  // Replaced registrations can still receive cancellations. Only the current one has a link.
  const registrations = new Map<string, ReturnType<typeof follow>>();
  function watchWork(assetId: string, recover: boolean) {
    const work = registrations.get(assetId) ?? follow(assetId, recover);
    registrations.set(assetId, work);
    return work;
  }

  function remember(localId: string, assignment: Assignment, availableCommands: Declaration["availableCommands"], recover = false) {
    const { assetId } = assignment;
    assets.set(localId, { assignment, availableCommands, buffer: reports(assetId), work: watchWork(assetId, recover) });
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
    log("refused", { reason: error.message });
  }

  async function request(input: Unsent) {
    const reply = await client.send(input);
    if (reply.type === "refused") throw Error(reply.reason);
    return reply;
  }

  async function notify(input: Unsent) {
    // The next snapshot triggers a fresh contact and availability report.
    if (live) await request(input).catch(interrupted);
  }

  // One registration survives a change of radio. A new Run retires it.
  function follow(assetId: string, recover: boolean) {
    const assignedRun = run;
    const tasks = new Map<string, "recording" | "recorded" | "sent">();
    let checking = false;
    const work: { connection?: Connection; deliver(): void; unwatch(): void } = {
      deliver, unwatch: client.watchAsset(assetId, deliver),
    };

    async function handoff(taskId: string) {
      tasks.set(taskId, "recording");
      try {
        await request({ type: "handoff", assetId, taskId });
        tasks.set(taskId, "recorded");
      } catch (error) {
        tasks.delete(taskId);
        if (error instanceof TransportError && error.outcome === "unknown") recover = true;
        throw error;
      }
      deliver();
    }

    type Delivery = NonNullable<ReturnType<typeof client.delivery>>;
    function send(connection: Connection, order: Delivery, stopping: boolean) {
      const { sent } = connection;
      const known = (id: string) => tasks.get(id) === "sent" || !stopping && tasks.get(id) === "recorded";
      const cancellations = order.cancellations?.filter(known) ?? [];
      const pause = order.requestedSettings.pause === true;
      if (stopping && !(pause && !sent?.requestedSettings.pause) && cancellations.every(id => sent?.cancellations.includes(id))) return;
      const next: Work = {
        tasks: order.tasks.filter(task => known(task.id)).map(({ id, action }) => ({ id, action })),
        requestedSettings: stopping ? { ...sent?.requestedSettings, ...pause && { pause } } : order.requestedSettings,
        cancellations,
      };
      if (isDeepStrictEqual(next, sent)) return;
      link.send(connection.localId, next);
      connection.sent = next;
      for (const { id } of next.tasks) tasks.set(id, "sent");
    }

    // Stops bypass the check in progress. After any round trip start with today's
    // order, never a queued copy (the Asset may even be on a different radio).
    async function sync() {
      if (!live || assignedRun !== client.run) return;
      const order = client.delivery(assetId);
      if (!order) return;
      const { connection } = work;
      if (connection && !recover) send(connection, order, true);
      if (checking) return;
      const unsent = order.cancellations?.find(id => !tasks.has(id));
      if (recover || unsent) {
        checking = true;
        try {
          if (unsent && !recover) await request({ type: "confirmUnsent", assetId, taskId: unsent });
          else {
            const history = await client.workHistory(assetId);
            for (const event of history) if (event.type === "handedOff") tasks.set(event.taskId, "sent");
            recover = false;
          }
        } finally {
          checking = false;
        }
        return deliver();
      }
      if (!connection) return;
      const waiting = order.tasks.filter(t => !tasks.has(t.id) || tasks.get(t.id) === "recording");
      for (const { id, execution } of waiting)
        if (!tasks.has(id) && !execution.cancelRequested) handoff(id).catch(deliveryError);
      if (!waiting.length) send(connection, order, false);
    }
    function deliver() {
      void sync().catch(deliveryError);
    }
    return work;
  }

  function restoreWork() {
    for (const [localId, { assignment, availableCommands, buffer, work }] of assets) {
      const { assetId } = assignment;
      buffer.resume();
      void notify({ type: "contact", assetId, status: work.connection ? "yes" : "no" });
      if (work.connection) {
        work.connection = { localId };
        void notify({ type: "availability", assetId, availableCommands });
      }
    }
    for (const id of client.gateway(client.session.id)!.assetIds) watchWork(id, true).deliver();
  }

  client.watchStatus(status => {
    live = status === "live";
    log(live ? "online" : "offline", { gatewayId: client.session.id });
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
    restoreWork();
  });

  if (returning) {
    for (const [localId, assignment] of previous.assets)
      remember(localId, assignment, client.asset(assignment.assetId)!.availability, true);
  }
  restoreWork();
  persist();

  const gateway: Gateway = {
    async health(ready, reason) {
      await admin.health(ready);
      if (ready) log("listening", { gatewayId: client.session.id });
      await startup(reason);
    },
    async register(localId, asset, last) {
      const saved = assets.get(localId);
      const known = last && (last.run !== run || last.assetId !== saved?.assignment.assetId) ? undefined : saved;
      const reply = await request(known
        ? { type: "resumeAsset", assetId: known.assignment.assetId }
        : { type: "register", asset }).catch(interrupted);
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
      await notify({ type: "availability", assetId: asset.assignment.assetId, availableCommands });
    },
    async contact(localId, status) {
      const asset = assets.get(localId);
      if (!asset) return;
      const { work, assignment: { assetId } } = asset;
      delete work.connection;
      await notify({ type: "contact", assetId, status });
      if (status === "yes") {
        work.connection = { localId };
        work.deliver();
      }
    },
    backlog: (localId, pending) => assets.get(localId)!.buffer.fieldlink(pending),
    async report(localId, report) {
      assets.get(localId)!.buffer.receive(report);
    },
  };
  await link.start(gateway);
  admin.started();
  await stopped.promise;
}
