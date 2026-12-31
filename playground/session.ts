import {
  sameLink,
  type Action,
  type AtRover,
  type Frame,
  type GatewayReceipt,
  type Link,
  type Receipt,
  type Rover,
  type Setup,
  type TraceItem,
} from "./model.ts";
import { editedSetup, parseSetup } from "./setup.ts";
import { launch, type Field, type Update } from "./runtime/field.ts";
import { bridge, type MapFetch } from "./runtime/bridge.ts";

function initial(rover: Rover): AtRover {
  return { key: rover.key, enabled: !rover.staged, position: rover.route[0], queue: [], latest: [] };
}

function withoutWork(rover: AtRover): AtRover {
  const { key, enabled, position, airborne, battery, elevation } = rover;
  return {
    key, enabled, position, airborne, battery, elevation,
    awaitingReassignment: Boolean(rover.assignment || rover.awaitingReassignment),
    queue: [],
    latest: [],
  };
}

function world(setup: Setup, interfaceUrl: string) {
  const frame: Frame = {
    run: "",
    interfaceUrl,
    setup,
    rovers: setup.rovers.map(initial),
    cuts: [],
    gatewayIds: {},
    measurements: [],
    handoffs: [],
    cursor: 0,
    recent: [],
    core: { status: "live", picture: { assets: [], gateways: [] } },
  };
  function handoff(link: Link, receipt: GatewayReceipt) {
    const last = frame.handoffs.find((entry) => sameLink(entry.link, link));
    if (last) last.receipt = receipt;
    else frame.handoffs.push({ link, receipt });
  }
  function trace(item: TraceItem) {
    if (item.source === "gateway") {
      handoff({ kind: "uplink", gateway: item.gateway }, item);
      const sender = frame.rovers.find(r => r.assignment?.assetId === item.assetId);
      if (sender) handoff({ kind: "field", rover: sender.key }, item);
    }
    frame.recent.push({ run: frame.run, at: new Date().toISOString(), seq: ++frame.cursor, item });
    if (frame.recent.length > 100) frame.recent.shift();
  }
  function update(message: Update) {
    if ("core" in message) {
      // Atlas can end a Run without replacing the Playground processes. Task IDs start over.
      if (frame.run !== message.run) {
        frame.recent = [];
        frame.handoffs = [];
        frame.rovers = frame.rovers.map(withoutWork);
      }
      const before = frame.core.picture;
      frame.run = message.run;
      frame.core = message.core;
      for (const task of message.core.picture.tasks ?? []) {
        if (before.tasks?.find((t) => t.id === task.id)?.execution.state !== task.execution.state)
          trace({ source: "core", task: task.id, state: task.execution.state });
      }
      for (const asset of message.core.picture.assets) {
        const rover = frame.rovers.find((r) => r.assignment?.assetId === asset.id);
        if (rover && before.assets.find((a) => a.id === asset.id)?.contact.status !== asset.contact.status)
          trace({ source: "core", key: rover.key, contact: asset.contact.status });
      }
    } else if ("patrol" in message) frame.patrol = message.patrol ?? undefined;
    else if ("people" in message) frame.setup = { ...frame.setup, people: message.people };
    else if ("measurements" in message) frame.measurements = message.measurements;
    else if ("state" in message) {
      const { assignment, key } = message.state;
      const index = frame.rovers.findIndex((r) => r.key === key);
      const previous = frame.rovers[index];
      const local = { ...message.state, enabled: previous.enabled };
      if (assignment?.run !== frame.run) {
        frame.rovers[index] = withoutWork(local);
        return;
      }
      frame.rovers[index] = local;
      if (assignment.assetId !== previous.assignment?.assetId) {
        const asset = frame.core.picture.assets.find((a) => a.id === assignment.assetId);
        if (asset) trace({ source: "core", key, contact: asset.contact.status });
      }
      if (message.report) trace(message.report);
    } else if ("gatewayId" in message) frame.gatewayIds[message.gateway] = message.gatewayId;
    else if (message.run === frame.run) trace(message.trace);
  }
  return { frame, trace, update };
}

export async function open(setup: Setup, mapFetch: MapFetch = fetch) {
  const front = await bridge(mapFetch);
  const listeners = new Set<(frame: Frame) => void>();
  let active: ReturnType<typeof world> & { field: Field };
  let stopped: Error | undefined;
  let scheduled: NodeJS.Immediate | undefined;
  function publish() {
    if (scheduled) return;
    scheduled = setImmediate(() => {
      scheduled = undefined;
      if (active) for (const listener of listeners) listener(active.frame);
    });
  }
  async function replace(next: Setup) {
    const pending = world(next, front.origin);
    const field = await launch(
      front.home,
      front.origin,
      next,
      (message) => {
        pending.update(message);
        if (active?.frame === pending.frame) publish();
      },
      (error) => {
        if (active?.frame === pending.frame) {
          stopped = error;
          active.frame.core.status = "closed";
          publish();
          console.error(error.message);
        }
      },
    );
    const previous = active;
    active = { ...pending, field };
    stopped = undefined;
    front.use(field.data);
    if (previous) await previous.field.close();
  }
  try {
    await replace(parseSetup(setup));
  } catch (error) {
    front.close();
    throw error;
  }

  async function apply(id: number, action: Action) {
    const { frame, field } = active;
    const next = editedSetup(frame.setup, action);
    if (action.kind === "load") return replace(next);
    if (stopped) throw stopped;
    if ("link" in action) {
      const { link } = action;
      if (
        link.kind === "field"
          ? !frame.rovers.some((r) => r.key === link.rover)
          : !frame.setup.gateways.some((g) => g.key === link.gateway)
      )
        throw Error("Unknown link");
    }
    await field.act({ id, run: frame.run, action });
    const connectedOperators = frame.setup.people;
    frame.setup = { ...next, people: connectedOperators };
    if (action.kind === "cut" || action.kind === "restore") {
      frame.cuts = frame.cuts.filter((l) => !sameLink(action.link, l));
      if (action.kind === "cut") frame.cuts.push(action.link);
    }
    if (action.kind === "addRover") frame.rovers.push(initial(action.rover));
    if (action.kind === "connect" || action.kind === "disconnect")
      frame.rovers.find((r) => r.key === action.rover)!.enabled = action.kind === "connect";
    if (action.kind === "move") {
      const local = frame.rovers.find((r) => r.key === action.rover)!;
      local.position = { ...local.position, ...action.position };
    }
  }
  let serial = Promise.resolve();
  let issued = 0;
  return {
    ca: front.ca,
    subscribe(listener: (frame: Frame) => void) {
      listeners.add(listener);
      listener(active.frame);
      return () => listeners.delete(listener);
    },
    act(actor: string, run: string, action: Action) {
      const id = ++issued;
      const reject = (reason: string): Receipt => ({ actor, id, at: new Date().toISOString(), applied: false, reason });
      const result = serial.then(async () => {
        const { frame } = active;
        if (run !== frame.run) return reject("Run changed. Read the current frame first.");
        let receipt: Receipt;
        try {
          if ("rover" in action && typeof action.rover === "string") {
            const local = frame.rovers.find((r) => r.key === action.rover);
            if (!local) throw Error("Unknown rover");
            if (local.awaitingReassignment && ("task" in action || action.kind === "confirm"))
              return reject("Wait for the rover to register in this Run.");
            if (local.awaitingReassignment && action.kind === "recall")
              throw Error("Wait for the rover to register in this Run.");
          }
          await apply(id, action);
          receipt = { actor, id, at: new Date().toISOString(), applied: true };
        } catch (error) {
          receipt = reject(error instanceof Error ? error.message : String(error));
        }
        if (run === active.frame.run || action.kind === "load") active.trace({ source: "control", action, receipt });
        publish();
        return receipt;
      });
      serial = result.then(() => {});
      return result;
    },
    async close() {
      await serial;
      listeners.clear();
      await active.field.close();
      front.close();
    },
  };
}
