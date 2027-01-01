import { randomUUID } from "node:crypto";
import { declaration } from "@atlas-field-systems/simulation/asset";

const home = { latitude: 35.9, longitude: -81.88 };

export function device(name) {
  const type = name === "Pilot" ? "quadcopter" : ["Lens", "Radar", "Meter"].includes(name) ? "sensor" : "rover";
  const rover = { name, type, key: name.toLowerCase(), via: "north", mode: "manual", explicit: true, staged: false,
    route: [type === "quadcopter" ? { ...home, altitude: 100 } : home] };
  const { description } = declaration(rover);
  if (name === "Mule") Object.assign(description, { reports: ["position"], settings: [] });
  if (name === "Radar") description.reports = ["position", "battery", "observation"];
  if (name === "Meter") description.reports = ["position", "battery"];
  return { ...rover, description };
}

// The driver owns normal Task transitions. These recordings deliberately arrive out of order.
export function controls(local, act) {
  const { key: rover } = local;
  const now = () => new Date().toISOString();
  const send = (kind, data) => act({ kind, rover, ...data });
  const report = data => send("report", { packet: { reportId: randomUUID(), ...data } });
  const update = (taskId, state, eventTime, reason) => report({ update: { taskId, state, eventTime, reason } });
  const queue = (taskIds, effectiveAt = now()) => report({ queue: { taskIds, effectiveAt } });
  const epoch = Date.now() - 60000;
  let seed = 57;
  const route = Array.from({ length: 12 }, (_, i) => {
    seed = seed * 16807 % 2147483647;
    return { latitude: home.latitude + i / 1000, longitude: home.longitude + (seed % 100) / 100000 };
  });
  let thread = 0;
  return async function perform(kind, value) {
    const { state } = local;
    const [first, second] = state.queue;
    const end = Date.now();
    const at = offset => new Date(end - offset).toISOString();
    switch (kind) {
      case "disconnect": return send("disconnect");
      case "reconnect": return send("connect");
      case "availability": return send(kind, { commands: value });
      case "drive": return send("fix", { position: route[value], measuredAt: new Date(epoch + value * 4000).toISOString() });
      case "position": return send("fix", { position: value });
      case "positionAt": return send("fix", { measuredAt: value });
      case "battery": return send(kind, { percentage: value });
      case "tilt": return send(kind, { elevation: value });
      case "observe": return report({ measurement: { report: "observation", sourceId: state.assignment.assetId,
        thread: value.thread ?? ++thread, observedAt: now(), ...value } });
      case "confirm": return send(kind, { order: state.received.tasks.map(t => t.id) });
      case "apply": case "cancel": return send(kind);
      case "start": case "finish": return send(kind, { task: first });
      case "fail": return send(kind, { task: first, reason: value });
      case "lateStart": return update(value.taskId, "running", value.eventTime);
      case "lateFailure": return update(value.taskId, "failed", value.eventTime, "Wheel stuck");
      case "omit": return queue(state.queue.slice(1));
      case "displace":
        await queue([], at(0));
        await update(second, "done", at(1));
        await update(second, "running", at(2));
        return update(first, "running", at(3));
      case "early": return update(state.received.tasks[0].id, "done", new Date(Date.parse(value) - 1).toISOString());
      case "late": {
        const { id } = state.received.tasks[0];
        await update(id, "done", at(0));
        await update(id, "running", at(1));
        return queue([id], at(2));
      }
      default: throw Error("Unknown device action " + kind);
    }
  };
}
