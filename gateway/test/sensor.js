import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "@atlas-field-systems/gateway/ip/asset";

const link = await join(process.argv[2], {
  name: "Surveyor",
  description: { type: "rover", reports: ["position", "setting", "observation"], commands: [], settings: ["pause"], limits: {} },
  availableCommands: [],
});
console.log(JSON.stringify({ event: "assigned", ...link.assignment }));
createInterface({ input: process.stdin }).on("line", line => {
  if (line === "hold") return;
  const report = JSON.parse(line);
  if (report.measurement?.report === "observation") {
    report.measurement.sourceId = link.assignment.assetId;
    report.measurement.thread ??= link.nextThread();
  }
  console.log(JSON.stringify({ event: "measured", ...report }));
  if (report.upload) report.upload.bytes = readFileSync(process.argv[3]);
  link.report(report);
});
for await (const work of link.work) console.log(JSON.stringify({ event: "work", work }));
