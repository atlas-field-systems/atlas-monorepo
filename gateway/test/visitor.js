import { join } from "@atlas-field-systems/gateway/ip/asset";

const [, , file, action] = process.argv;
try {
  await join(file, {
    get name() {
      // Quit as the Asset end asks for the declaration, before it can send it.
      if (action === "drop") process.exit(0);
      return "Visitor";
    },
    description: { type: "rover", reports: ["position", "depth"], commands: [], settings: [], limits: {} },
    availableCommands: [],
  });
} catch (error) {
  console.log(JSON.stringify({ event: "refused", reason: error.message }));
  process.exit(1);
}
