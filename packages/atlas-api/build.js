import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import Ajv from "ajv/dist/2020.js";
import formats from "ajv-formats";
import standalone from "ajv/dist/standalone/index.js";
import { build } from "esbuild";
import { compile } from "json-schema-to-typescript";
import protocol from "@atlas-field-systems/protocol/protocol.json" with { type: "json" };
import { addProtocolKeywords } from "@atlas-field-systems/protocol/ajv";
import schema from "./schema.ts";
import { format } from "./format.ts";

const json = format(schema);
const api = JSON.parse(json);
assert.equal(JSON.stringify(api), JSON.stringify(schema));

const ajv = new Ajv({
  strict: true,
  discriminator: true,
  inlineRefs: false,
  allowUnionTypes: true,
  code: { source: true },
});
formats(ajv);
addProtocolKeywords(ajv);
// Keep Protocol's oneOf constraints and ask Ajv for errors from the selected branch.
const validationSchema = structuredClone(protocol);
const { AssetReport, Report, Location, Command, TaskUpdate } = validationSchema.$defs;
Report.oneOf = Report.oneOf.flatMap(branch => branch.$ref === "#/$defs/AssetReport" ? AssetReport.oneOf : branch);
for (const [schema, propertyName] of [
  [AssetReport, "report"], [Report, "report"], [Location, "form"], [Command, "command"], [TaskUpdate, "state"],
]) Object.assign(schema, { type: "object", discriminator: { propertyName } });
ajv.addSchema(validationSchema).addSchema(api);
// Verify the Protocol keyword in this compiler too.
const polygon = ajv.getSchema(protocol.$id + "#/$defs/Polygon");
const triangle = end => ({ type: "Polygon", coordinates: [[[0, 0], [0, 1], [1, 1], end]] });
assert.ok(polygon(triangle([0, 0])));
assert.equal(polygon(triangle([1, 0])), false);
await mkdir("dist", { recursive: true });
await writeFile("dist/api.json", json);
// Derive diagnostic dispatch from the same branches used to validate requests.
function requestChecks({ $ref }) {
  const name = $ref.split("/").at(-1);
  const schema = api.$defs[name];
  const type = schema.properties?.type?.const ?? schema.oneOf?.[0].properties?.type?.const;
  if (type) return [[type, "is" + name]];
  return schema.oneOf.flatMap(requestChecks);
}
await writeFile(
  "dist/request-checks.js",
  "export default " + JSON.stringify(requestChecks({ $ref: "#/$defs/Request" })),
);
const names = Object.keys(api.$defs);
const checks = Object.fromEntries(names.map((n) => ["is" + n, api.$id + "#/$defs/" + n]));
await build({
  stdin: { contents: standalone(ajv, checks), resolveDir: process.cwd() },
  bundle: true,
  platform: "browser",
  format: "esm",
  outfile: "dist/checks.js",
});

// Give the type generator one local definition graph, with no network resolver.
const local = JSON.parse(JSON.stringify(api.$defs).replaceAll(protocol.$id + "#", "#"));
for (const name of names) if (name in protocol.$defs) throw Error("Duplicate definition " + name);
const types = await compile(
  {
    $defs: { ...protocol.$defs, ...local },
    type: "object",
    additionalProperties: false,
    required: names,
    properties: Object.fromEntries(names.map((n) => [n, { $ref: "#/$defs/" + n }])),
  },
  "Api",
);
await writeFile(
  "dist/index.d.ts",
  types +
    '\nexport const version: Api["Version"];\n' +
    "export function invalidRequest(input: unknown, forOperator?: boolean): string;\n" +
    names
      .map((n) => "export function is" + n + '(value:unknown): value is Api["' + n + '"];')
      .join("\n"),
);
await writeFile(
  "dist/index.js",
  `import checks from './checks.js'
export const { ${Object.keys(checks).join(",")} }=checks
export const version=${api.$defs.Version.const}
export { invalidRequest } from '../invalid-request.js'
`,
);
