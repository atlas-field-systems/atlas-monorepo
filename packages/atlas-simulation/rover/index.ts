import { join } from "@atlas-field-systems/gateway/ip/asset";
import type { RoverMessage, RoverInput } from "../model.ts";
import { declaration, type RoverStart } from "./devices.ts";
import { createRover } from "./behavior.ts";

const [file, config] = process.argv.slice(2);
const rover: RoverStart = JSON.parse(config);
const send = (message: RoverMessage) => process.send!(message);

process.on("disconnect", () => process.exit());
const link = await join(file, declaration(rover), assignment => driver.reassign(assignment));

const driver = createRover(rover, link, (state, report) => {
  if (!report) return send({ state });

  send({
    state, packet: report, sentAt: Date.now(),
    report: {
      source: "rover",
      key: rover.key,
      reportId: report.reportId,
      position: "measurement" in report && report.measurement.report === "position" ? report.measurement.position : undefined,
      update: "update" in report ? report.update : undefined,
    },
  });
  link.report(report);
});
process.on("message", (message: RoverInput) => {
  if ("run" in message) {
    if (message.run !== link.assignment.run) driver.reassign(undefined);
    return;
  }
  if ("height" in message) return driver.terrain(message.point, message.height);
  const { id, action } = message;
  const error = driver.step(action);
  send({ id, error });
});
if (rover.explicit) driver.reassign(link.assignment);
else {
  driver.measure();
  setInterval(driver.tick, 1000);
}
for await (const work of link.work) {
  driver.receive(work);
  send({ state: driver.state(), work });
}
