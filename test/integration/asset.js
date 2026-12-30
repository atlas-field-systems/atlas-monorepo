// One process per device. The driver advances the route and releases each
// acknowledgement explicitly so a slow browser sees the same handoffs.
import { syncBuiltinESMExports } from "node:module";
import { Socket } from "node:dgram";
import tls from "node:tls";
import { join } from "../../gateway/dist/fieldlinks/ip/asset.js";

const [, , file, name] = process.argv;
const rover = { type: "rover", reports: ["position", "battery", "setting"],
  commands: ["move-to", "return-home"], settings: ["pause"], limits: {} };
const sensor = { type: "sensor", reports: ["position", "battery"], commands: [], settings: [], limits: {} };
const description = {
  Scout: rover,
  Mule: { ...rover, settings: [], reports: ["position"] },
  Pilot: { ...rover, type: "quadcopter", commands: [...rover.commands, "takeoff", "land"], limits: { maxAltitude: 250 } },
  Lens: { ...sensor, reports: [...sensor.reports, "camera", "observation"] },
  Radar: { ...sensor, reports: [...sensor.reports, "observation"] },
  Meter: sensor,
}[name];

// Cut the radio without stopping the program or losing IP's pending reports.
let online = true, radio;
const { connect } = tls, { send } = Socket.prototype;
tls.connect = (...args) => radio = connect(...args);
syncBuiltinESMExports();
Socket.prototype.send = function (...args) { if (online) return send.apply(this, args); };

const home = { latitude: 35.9, longitude: -81.88 };
let position = name === "Pilot" ? { ...home, altitude: 100 } : home;
let seed = 57;
const route = Array.from({ length: 12 }, (_, i) => {
  seed = seed * 16807 % 2147483647;
  return { latitude: home.latitude + i / 1000, longitude: home.longitude + (seed % 100) / 100000 };
});
let work, queue = [], serial = 0;
const record = entry => process.send({ entry });
function assign(assignment) {
  queue = [];
  work = undefined;
  record({ assignment });
}
const availableCommands = name === "Pilot" ? ["takeoff"] : description.commands;
const link = await join(file, { name, description, availableCommands }, assign);
assign(link.assignment);
const now = () => new Date().toISOString();
const epoch = Date.now() - 60000;
function report(data) {
  const packet = { reportId: name + "-" + process.pid + "-" + ++serial, ...data };
  record(packet);
  link.report(packet);
}
function measure(data, measuredAt = now()) {
  report({ measurement: { measuredAt, ...data } });
}
function fix(point, time) {
  position = point;
  report({ measurement: { report: "position", position, measuredAt: time ?? now() } });
}
function confirm() {
  queue = work.tasks.filter(t => !work.cancellations.includes(t.id));
  report({ queue: { effectiveAt: now(), taskIds: queue.map(t => t.id) } });
}
function update(taskId, state, eventTime = now(), reason) {
  report({ update: { taskId, state, eventTime, ...(reason && { reason }) } });
}
function finish() {
  const { id, action } = queue[0];
  if (action.command === "move-to") fix(action.position);
  if (action.command === "return-home") fix({ ...position, ...home });
  if (action.command === "takeoff" || action.command === "land") {
    const flying = action.command === "takeoff";
    fix({ ...position, altitude: flying ? 160 : 100 });
    link.availability(flying ? ["move-to", "return-home", "land"] : ["takeoff"]);
  }
  update(id, "done");
  queue.shift();
  report({ queue: { effectiveAt: now(), taskIds: queue.map(t => t.id) } });
}
const actions = {
  disconnect() { online = false; radio.destroy(); },
  reconnect() { online = true; },
  availability(commands) { link.availability(commands); },
  drive(step) { fix(route[step], new Date(epoch + step * 4000).toISOString()); },
  position(point = position) { fix(point); },
  positionAt(measuredAt) { fix(position, measuredAt); },
  battery(percentage) { measure({ report: "battery", percentage }); },
  tilt(elevation) { measure({ report: "camera", orientation: { bearing: 90, elevation }, horizontalFov: 60, verticalFov: 30 }); },
  observe(data) {
    report({ measurement: { report: "observation", sourceId: link.assignment.assetId,
      thread: data.thread ?? link.nextThread(), observedAt: now(), ...data } });
  },
  apply() { measure({ report: "setting", setting: "pause", value: work.requestedSettings.pause }); },
  confirm, finish,
  lateStart({ taskId, eventTime }) { update(taskId, "running", eventTime); },
  lateFailure({ taskId, eventTime }) { update(taskId, "failed", eventTime, "Wheel stuck"); },
  start() { update(queue[0].id, "running"); },
  fail(reason) { update(queue.shift().id, "failed", now(), reason); report({ queue: { effectiveAt: now(), taskIds: queue.map(t => t.id) } }); },
  cancel() { for (const id of work.cancellations) update(id, "cancelled"); confirm(); },
  omit() {
    queue.shift();
    report({ queue: { effectiveAt: now(), taskIds: queue.map(t => t.id) } });
  },
  displace() {
    const [first, second] = queue;
    const end = Date.now();
    const at = offset => new Date(end - offset).toISOString();
    report({ queue: { effectiveAt: at(0), taskIds: [] } });
    update(second.id, "done", at(1));
    update(second.id, "running", at(2));
    update(first.id, "running", at(3));
    queue = [];
  },
  early(createdAt) {
    update(work.tasks[0].id, "done", new Date(Date.parse(createdAt) - 1).toISOString());
  },
  late() {
    const { id } = work.tasks[0];
    const time = Date.now();
    update(id, "done");
    update(id, "running", new Date(time - 1).toISOString());
    report({ queue: { effectiveAt: new Date(time - 2).toISOString(), taskIds: [id] } });
  },
};
process.on("message", ({ action, value }) => {
  try { actions[action](value); process.send("ok"); }
  catch (error) { process.send(error.stack); }
});
for await (work of link.work) record({ work });
