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
const app = await serve({ setup, port: Number(values.port) });
console.log("Atlas Playground", app.url);
console.log("Local Core certificate", app.ca);
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
async function stop() {
  process.off("SIGINT", stop);
  process.off("SIGTERM", stop);
  await app.close();
}
