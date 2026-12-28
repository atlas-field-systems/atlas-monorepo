import { randomUUID } from "node:crypto";
import { connect } from "./index.js";

const rover = await connect(process.argv[2], {
  name: "Cable Scout",
  description: { type: "rover", reports: ["position"], commands: ["move-to"], settings: [], limits: {} },
  availableCommands: ["move-to"],
});
const now = () => new Date().toISOString();
console.log(JSON.stringify({ event: "assigned", at: now(), ...rover.assignment }));
const finished = new Set();
function send(report) {
  const record = { reportId: randomUUID(), ...report };
  console.log(JSON.stringify({ event: "report", at: now(), ...record }));
  rover.report(record);
}
function measure(position) {
  send({ measurement: { report: "position", position, measuredAt: now() } });
}
function update(taskId, state) {
  send({ update: { taskId, state, eventTime: now() } });
  if (state !== "running") finished.add(taskId);
}

measure({ latitude: 35, longitude: -81 });
for await (const work of rover.work) {
  for (const id of work.cancellations) if (!finished.has(id)) update(id, "cancelled");
  const tasks = work.tasks.filter(task => !finished.has(task.id));
  send({ queue: { taskIds: tasks.map(task => task.id), effectiveAt: now() } });
  for (const { id, action } of tasks) {
    update(id, "running");
    measure(action.position);
    update(id, "done");
  }
  if (tasks.length) send({ queue: { taskIds: [], effectiveAt: now() } });
}
