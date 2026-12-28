import { join } from "@atlas-field-systems/gateway/ip/asset";

const [, , file, action] = process.argv;
const description = { type: "rover", reports: ["position"], commands: [], settings: [], limits: {} };
if (action === "submarine") description.type = action;
else if (action === "dive") description.commands.push(action);
else if (action === "zoom") description.settings.push(action);
else if (action === "maxDepth") description.limits.maxDepth = 10;
else description.reports.push("depth");
try {
  await join(file, {
    get name() {
      // Quit as the Asset end asks for the declaration, before it can send it.
      if (action === "drop") process.exit(0);
      return "Visitor";
    },
    description,
    availableCommands: [],
  });
} catch (error) {
  console.log(JSON.stringify({ event: "refused", reason: error.message }));
  process.exit(1);
}
