import { readFileSync } from "node:fs";
import { setDefaultCACertificates } from "node:tls";
import { parseArgs } from "node:util";
import { start } from "../src/gateway.js";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    instance: { type: "string" },
    "key-file": { type: "string" },
    fieldlink: { type: "string" },
    name: { type: "string" },
    core: { type: "string" },
    id: { type: "string" },
    trust: { type: "string" },
    out: { type: "string" },
    ca: { type: "string" },
  },
});
if (positionals[0] === "rover-file") {
  const { createRoverFile } = await import("../fieldlinks/ip/files.js");
  await createRoverFile(values);
} else {
  if (positionals[0] !== "start" || values.fieldlink !== "ip" || !values.trust || !values.core || !values.name)
    throw Error("Expected start --fieldlink ip --trust FILE --name NAME --core URL [--ca FILE] [--instance DIR] [--key-file FILE]");
  if (values.ca) setDefaultCACertificates([readFileSync(values.ca, "utf8")]);
  const { default: link } = await import("@atlas-field-systems/gateway/ip");
  const key = values["key-file"] && readFileSync(values["key-file"], "utf8").trim();
  await start(values.core, values.name, link({ trust: values.trust }), values.instance, key);
}
