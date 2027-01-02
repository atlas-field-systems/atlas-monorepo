import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { serve } from "./control.ts";
import { empty, twoRovers } from "./model.ts";
import { parseSetup } from "./setup.ts";

const { values } = parseArgs({
  options: {
    empty: { type: "boolean" },
    setup: { type: "string" },
    port: { type: "string", default: "0" },
  },
});
const setup = values.setup
  ? parseSetup(JSON.parse(readFileSync(values.setup, "utf8")))
  : values.empty
    ? empty
    : twoRovers;
const starting = serve({ setup, port: Number(values.port) });
let closing: Promise<void> | undefined;
function stop() {
  closing ??= starting.then(app => app.close());
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
const app = await starting;
if (!closing) {
  console.log("Atlas Playground", app.url);
  console.log("Local Core certificate", app.ca);
}
