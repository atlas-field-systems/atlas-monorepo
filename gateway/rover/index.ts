import { parseArgs } from "node:util";
import { join } from "@atlas-field-systems/gateway/ip/asset";
import { createRover, declaration, type RoverStart } from "@atlas-field-systems/simulation/asset";

const { values } = parseArgs({
  options: { file: { type: "string" }, name: { type: "string", default: "Scout" } },
});
const scout: RoverStart = {
  name: values.name, key: "scout", via: "ip", staged: false, mode: "auto", patrol: "once",
  route: [
    { latitude: 35, longitude: -81 },
    { latitude: 35.00001, longitude: -81 },
    { latitude: 35.00002, longitude: -81 },
    { latitude: 35.00002, longitude: -80.99999 },
  ],
};

function log(event: string, fields: object) {
  console.log(JSON.stringify({ event, at: new Date().toISOString(), ...fields }));
}

const link = await join(values.file, declaration(scout), assignment => {
  driver.reassign(assignment);
  log("assigned", assignment);
}).catch(error => {
  log("refused", { reason: error.message });
  process.exit(1);
});
log("assigned", link.assignment);
const driver = createRover(scout, link, (_, report) => {
  if (!report) return;
  const event = "queue" in report ? "queue" : "update" in report ? "task"
    : "measurement" in report && report.measurement.report === "setting" ? "setting" : "measured";
  log(event, report);
  link.report(report);
}, position => log("held", { position }));

let timer;
for await (const work of link.work) {
  driver.receive(work);
  if (!timer) {
    driver.measure();
    timer = setInterval(driver.tick, 1000);
  }
}
