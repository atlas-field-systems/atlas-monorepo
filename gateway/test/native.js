import { join, fromLocalFix } from "@atlas-field-systems/gateway/ip/asset";

const [, , file, mode] = process.argv;
const basic = mode === "basic";
const commands = basic ? [] : ["move-to"];
const link = await join(file, {
  name: basic ? "Basic" : "Surveyor",
  description: {
    type: "rover", commands, reports: basic ? ["position"] : ["position", "battery"],
    settings: basic ? [] : ["pause"], limits: basic ? {} : { maxAltitude: mode ? 150 : 140 },
  },
  availableCommands: commands,
});
console.log(JSON.stringify({ event: "assigned", ...link.assignment }));
const fix = { latE7: 351000000, lonE7: -810000000, upCm: 250, timeMs: Date.now() };
link.report({ reportId: crypto.randomUUID(), measurement: fromLocalFix(fix, 120) });
process.stdin.on("data", () => link.availability([]));
