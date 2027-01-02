import { bridge, launch, type MapFetch, type Update } from "@atlas-field-systems/simulation/field";
import { sameLink, type Action, type Frame, type Link, type Receipt, type Setup, type TraceItem } from "./model.ts";
import { editedSetup, parseSetup } from "./setup.ts";

function changed<T extends { id: string }>(rows: readonly T[], previous: readonly T[] | undefined, value: (row: T) => string) {
  const old = new Map(previous?.map(row => [row.id, value(row)]));
  return rows.filter(row => old.get(row.id) !== value(row));
}

export async function open(initial: Setup, mapFetch: MapFetch = fetch) {
  const setup = parseSetup(initial);
  const front = await bridge(mapFetch);
  const listeners = new Set<(frame: Frame) => void>();
  let field: Awaited<ReturnType<typeof start>>;
  let scheduled: NodeJS.Immediate | undefined;
  function publish() {
    scheduled ??= setImmediate(() => {
      scheduled = undefined;
      for (const listener of listeners) listener(field.frame);
    });
  }

  async function start(setup: Setup) {
    const frame: Frame = {
      run: "", interfaceUrl: front.origin, setup, cursor: 0, recent: [], rovers: [], cuts: [],
      gatewayIds: {}, measurements: [], handoffs: [], core: { status: "live", picture: { assets: [], gateways: [] } },
    };
    function trace(item: TraceItem) {
      frame.recent.push({ run: frame.run, at: new Date().toISOString(), seq: ++frame.cursor, item });
      if (frame.recent.length > 100) frame.recent.shift();
    }
    const assigned = (id: string) => frame.rovers.find(r => r.assignment?.assetId === id);
    function update(message: Update) {
      if ("core" in message) {
        if (frame.run !== message.run) {
          frame.run = message.run;
          frame.recent = [];
          frame.handoffs = [];
        }
        const before = frame.core.picture;
        frame.core = message.core;
        const { tasks, assets } = frame.core.picture;
        for (const task of changed(tasks ?? [], before.tasks, t => t.execution.state))
          trace({ source: "core", task: task.id, state: task.execution.state });
        for (const asset of changed(assets, before.assets, a => a.contact.status)) {
          const rover = assigned(asset.id);
          if (rover) trace({ source: "core", key: rover.key, contact: asset.contact.status });
        }
      } else if ("state" in message) {
        const { state, report } = message;
        const index = frame.rovers.findIndex(r => r.key === state.key);
        const previous = frame.rovers[index];
        frame.rovers[index < 0 ? frame.rovers.length : index] = state;
        const assetId = state.assignment?.assetId;
        if (assetId && assetId !== previous?.assignment?.assetId) {
          const asset = frame.core.picture.assets.find(a => a.id === assetId);
          if (asset) trace({ source: "core", key: state.key, contact: asset.contact.status });
        }
        if (report) trace(report);
      } else if ("trace" in message) {
        if (message.run !== frame.run) return;
        const receipt = message.trace;
        const sender = assigned(receipt.assetId);
        const links: Link[] = [{ kind: "uplink", gateway: receipt.gateway }];
        if (sender) links.push({ kind: "field", rover: sender.key });
        for (const link of links) {
          const last = frame.handoffs.find(h => sameLink(h.link, link));
          if (last) last.receipt = receipt;
          else frame.handoffs.push({ link, receipt });
        }
        trace(receipt);
      } else if ("gatewayId" in message) frame.gatewayIds[message.gateway] = message.gatewayId;
      else if ("people" in message) frame.setup = { ...frame.setup, people: message.people };
      else if ("patrol" in message) frame.patrol = message.patrol ?? undefined;
      else Object.assign(frame, message);
      if (listeners.size && field.frame === frame) publish();
    }
    const live = await launch(front.home, front.origin, setup, update, error => {
      frame.core.status = "closed";
      console.error(error.message);
      if (listeners.size && field.frame === frame) publish();
    });
    front.use(live.data);
    return { ...live, frame, trace };
  }

  field = await start(setup).catch((error: unknown) => {
    front.close();
    throw error;
  });
  let serial = Promise.resolve();
  let issued = 0;
  return {
    ca: front.ca,
    subscribe(listener: (frame: Frame) => void) {
      listeners.add(listener);
      listener(field.frame);
      return () => listeners.delete(listener);
    },
    act(actor: string, run: string, action: Action) {
      const id = ++issued;
      const reject = (reason: string): Receipt => ({ actor, id, at: new Date().toISOString(), applied: false, reason });
      const result = serial.then(async () => {
        const { frame } = field;
        if (run !== frame.run) return reject("Run changed. Read the current frame first.");
        if (("task" in action || action.kind === "confirm") &&
            frame.rovers.find(r => r.key === action.rover)?.awaitingReassignment)
          return reject("Wait for the rover to register in this Run.");
        let receipt: Receipt;
        try {
          const next = editedSetup(frame.setup, action);
          if (action.kind === "load") {
            const old = field;
            field = await start(next);
            await old.close();
          } else {
            await field.act({ id, run, action });
            frame.setup = { ...next, people: frame.setup.people };
          }
          receipt = { actor, id, at: new Date().toISOString(), applied: true };
        } catch (error) {
          receipt = reject(error instanceof Error ? error.message : String(error));
        }
        if (run === field.frame.run || action.kind === "load") field.trace({ source: "control", action, receipt });
        publish();
        return receipt;
      });
      serial = result.then(() => {});
      return result;
    },
    async close() {
      await serial;
      listeners.clear();
      await field.close();
      front.close();
    },
  };
}
