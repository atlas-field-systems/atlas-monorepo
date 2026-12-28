import { readFileSync } from "node:fs";
import { setDefaultCACertificates } from "node:tls";
import { parseArgs } from "node:util";
import { start } from "../src/gateway.js";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    fieldlink: { type: "string" },
    name: { type: "string" },
    core: { type: "string" },
    ca: { type: "string" },
  },
});
if (positionals[0] !== "start" || values.fieldlink !== "ip" || !values.core || !values.name)
  throw Error("Expected start --fieldlink ip --name NAME --core URL [--ca FILE]");
if (values.ca) setDefaultCACertificates([readFileSync(values.ca, "utf8")]);
const { default: link } = await import("@atlas-field-systems/gateway/ip");
await start(values.core, values.name, link);
