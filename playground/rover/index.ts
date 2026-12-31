import { join } from "@atlas-field-systems/gateway/ip/asset";
import type { Rover, RoverMessage, RoverRequest } from "../model.ts";
import { createRover } from "./behavior.ts";

const [file, config] = process.argv.slice(2);
const rover: Rover = JSON.parse(config);
const send = (message: RoverMessage) => process.send!(message);

process.on("disconnect", () => process.exit());
const link = await join(file, {
  name: rover.name,
  description: {
    type: "rover",
    reports: ["position", "setting"],
    commands: ["move-to", "return-home"],
    settings: ["pause"],
    limits: {},
  },
  availableCommands: ["move-to", "return-home"],
}, assignment => driver.reassign(assignment));

const driver = createRover(rover, link.assignment, (state, report) => {
  if (!report) return send({ state });
  link.report(report);
  send({
    state,
    report: {
      source: "rover",
      key: rover.key,
      reportId: report.reportId,
      position: "measurement" in report && report.measurement.report === "position" ? report.measurement.position : undefined,
      update: "update" in report ? report.update : undefined,
    },
  });
});
process.on("message", ({ id, action }: RoverRequest) => {
  const error = driver.step(action);
  send({ id, error });
});
driver.measure();
setInterval(driver.tick, 1000);
for await (const work of link.work) driver.receive(work);
