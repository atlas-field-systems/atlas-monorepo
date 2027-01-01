import type { Work, Report } from "@atlas-field-systems/gateway/sdk";
import type { Position, TaskUpdate } from "@atlas-field-systems/protocol";
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { join } from "@atlas-field-systems/gateway/ip/asset";

const { values } = parseArgs({
  options: { file: { type: "string" }, name: { type: "string", default: "Scout" } },
});
const link = await join(values.file, {
  name: values.name,
  description: { type: "rover", reports: ["position", "setting"], commands: ["move-to", "return-home"], settings: ["pause"], limits: {} },
  availableCommands: ["move-to", "return-home"],
}, assignment => {
  tasks = [];
  running = undefined;
  finished.clear();
  paused = undefined;
  next = route.length;
  console.log(JSON.stringify({ event: "assigned", at: new Date().toISOString(), ...assignment }));
}).catch((error: unknown) => {
  console.log(JSON.stringify({ event: "refused", at: new Date().toISOString(), reason: error instanceof Error ? error.message : String(error) }));
  process.exit(1);
});
console.log(JSON.stringify({ event: "assigned", at: new Date().toISOString(), ...link.assignment }));

const route = [
  { latitude: 35, longitude: -81 },
  { latitude: 35.00001, longitude: -81 },
  { latitude: 35.00002, longitude: -81 },
  { latitude: 35.00002, longitude: -80.99999 },
] as const;
let position: Position = route[0];
let next = link.switched ? route.length : 1;
let tasks: Work["tasks"] = [];
let running: Work["tasks"][number] | undefined;
let paused: boolean | undefined;
const finished = new Set<string>();

function record(event: string, report: Report) {
  console.log(JSON.stringify({ event, at: new Date().toISOString(), ...report }));
  link.report(report);
}

function measure() {
  record("measured", {
    reportId: randomUUID(), measurement: { report: "position", position, measuredAt: new Date().toISOString() },
  });
}

function confirm() {
  const queue = { effectiveAt: new Date().toISOString(), taskIds: tasks.map(task => task.id) };
  record("queue", { reportId: randomUUID(), queue });
}

function update(update: TaskUpdate) {
  record("task", { reportId: randomUUID(), update });
  if (update.state !== "running") {
    finished.add(update.taskId);
    if (running?.id === update.taskId) running = undefined;
    tasks = tasks.filter(task => task.id !== update.taskId);
  }
}

function drive() {
  if (paused) {
    console.log(JSON.stringify({ event: "held", at: new Date().toISOString(), position }));
    return;
  }
  const head = tasks[0];
  if (!head) {
    const point = route[next];
    if (point) {
      position = point;
      next++;
      measure();
    }
    return;
  }
  const { id: taskId, action } = head;
  if (action.command === "move-to" && action.position.altitude !== undefined) {
    update({ taskId, state: "failed", reason: "Ground rover cannot set altitude", eventTime: new Date().toISOString() });
    confirm();
    return;
  }
  const target = action.command === "move-to" ? action.position : route[0];
  if (running) {
    position = target;
    measure();
    update({ taskId, state: "done", eventTime: new Date().toISOString() });
    confirm();
  } else {
    running = head;
    update({ taskId, state: "running", eventTime: new Date().toISOString() });
    position = {
      latitude: (position.latitude + target.latitude) / 2,
      longitude: (position.longitude + target.longitude) / 2,
    };
    measure();
    update({ taskId, state: "running", reason: "Halfway", eventTime: new Date().toISOString() });
  }
}

let timer;
for await (const work of link.work) {
  for (const taskId of work.cancellations) {
    if (!finished.has(taskId)) update({ taskId, state: "cancelled", eventTime: new Date().toISOString() });
  }
  // A reorder can cross our start report. Only the waiting order changes.
  tasks = work.tasks.filter(task => task.id !== running?.id && !finished.has(task.id));
  if (running) tasks.unshift(running);
  if (tasks.length) next = route.length;
  confirm();
  const value = work.requestedSettings.pause;
  if (value !== undefined && value !== paused) {
    paused = value;
    record("setting", {
      reportId: randomUUID(),
      measurement: { report: "setting", setting: "pause", value, measuredAt: new Date().toISOString() },
    });
  }
  if (!timer) {
    measure();
    timer = setInterval(drive, 1000);
  }
}
