import { roverStart } from "../setup.ts";
import { join } from "@atlas-field-systems/gateway/ip/asset";
import type { RoverMessage, RoverInput } from "../model.ts";
import { declaration } from "./devices.ts";
import { createRover } from "./behavior.ts";

const rover = roverStart.parse(JSON.parse(process.argv[3]!));
const send = (message: RoverMessage) => process.send!(message);

process.on("disconnect", () => process.exit());
const link = await join(process.argv[2], declaration(rover), assignment => driver.reassign(assignment));

const driver = createRover(rover, link, (state, report) => {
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
driver.measure();
setInterval(driver.tick, 1000);
for await (const work of link.work) driver.receive(work);
