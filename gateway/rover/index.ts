import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { join } from "@atlas-field-systems/gateway/ip/asset";

const { values } = parseArgs({
  options: { file: { type: "string" }, name: { type: "string", default: "Scout" } },
});
const link = await join(values.file, {
  name: values.name,
  description: { type: "rover", reports: ["position"], commands: [], settings: [], limits: {} },
  availableCommands: [],
}).catch(error => {
  console.log(JSON.stringify({ event: "refused", at: new Date().toISOString(), reason: error.message }));
  process.exit(1);
});
console.log(JSON.stringify({ event: "assigned", at: new Date().toISOString(), ...link.assignment }));

const route = [
  { latitude: 35, longitude: -81 },
  { latitude: 35.00001, longitude: -81 },
  { latitude: 35.00002, longitude: -81 },
  { latitude: 35.00002, longitude: -80.99999 },
];
let next = 0;
function drive() {
  const measuredAt = new Date().toISOString();
  const reportId = randomUUID();
  const measurement = { report: "position" as const, measuredAt, position: route[next++] };
  console.log(JSON.stringify({ event: "measured", at: measuredAt, reportId, measurement }));
  link.report({ reportId, measurement });
  if (next === route.length) clearInterval(timer);
}
const timer = setInterval(drive, 1000);
drive();
