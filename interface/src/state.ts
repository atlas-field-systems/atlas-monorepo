// Short plain-word status lines, shared by the list, the details and the map.
import { report, type Asset, type Fix, type Task } from "./core";
import { commandName, distance } from "./format";
import { metres, type Point } from "./geo";
import { confirmedQueue } from "./work";

export type Doing = { text: string; tone?: "bad" | "warn" };

export function pauseOf(asset: Asset) {
  const reported = report(asset, "setting")?.value;
  const wanted = asset.requestedSettings.pause ?? reported;
  const pending = wanted === reported ? undefined : wanted ? "Pause requested" : "Resume requested";
  return { reported, wanted, pending };
}

export function doing(asset: Asset, tasks: Task[], fix?: Fix): Doing {
  if (asset.contact.status === "no") return { text: "No contact", tone: "bad" };
  const { reported, pending } = pauseOf(asset);
  if (pending) return { text: pending, tone: "warn" };
  if (reported) return { text: "Paused", tone: "warn" };
  const running = tasks.find(t => t.id === asset.running?.taskId);
  if (running) {
    const { action } = running;
    if (action.command === "move-to" && fix) return { text: distance(metres(fix, action.position)) + " to go" };
    return { text: { "move-to": "Moving", takeoff: "Taking off", "return-home": "Returning", land: "Landing" }[action.command] };
  }
  if (asset.wantedQueue.length) {
    const queued = confirmedQueue(asset);
    return { text: asset.wantedQueue.every(id => queued.includes(id)) ? "Task queued" : "Task pending" };
  }
  if (asset.description.type === "sensor") return { text: "Watching" };
  if (fix?.speed === undefined) return { text: "Motion unknown" };
  return { text: fix.speed > 0.3 ? "Moving" : "Stopped" };
}

export function battery(asset: Asset) {
  const percentage = report(asset, "battery")?.percentage;
  return percentage === undefined ? undefined : { text: Math.round(percentage) + "%", tone: percentage < 15 ? "bad" as const : percentage < 30 ? "warn" as const : undefined };
}
export const typeName = { rover: "Rover", quadcopter: "Quadcopter", "fixed-wing": "Fixed wing", sensor: "Sensor" } as const;
/** Where a Task ends. Home is a stand-in, the spot where the Asset started the Run, because Protocol does not share it. */
export const endOf = (action: Task["action"], trail?: Fix[]): Point | undefined =>
  action.command === "move-to" ? action.position : action.command === "return-home" ? trail?.[0] : undefined;
export const taskName = (action: Task["action"]) => commandName[action.command];
