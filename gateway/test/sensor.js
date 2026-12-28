import { createInterface } from "node:readline";
import { join } from "@atlas-field-systems/gateway/ip/asset";

const link = await join(process.argv[2], {
  name: "Surveyor",
  description: { type: "rover", reports: ["position", "setting"], commands: [], settings: ["pause"], limits: {} },
  availableCommands: [],
});
console.log(JSON.stringify({ event: "assigned", ...link.assignment }));
createInterface({ input: process.stdin }).on("line", line => {
  const report = JSON.parse(line);
  console.log(JSON.stringify({ event: "measured", ...report }));
  link.report(report);
});
for await (const work of link.work) console.log(JSON.stringify({ event: "work", work }));
