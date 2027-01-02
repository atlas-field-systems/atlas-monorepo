import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import assert from "node:assert/strict";
import type { JSONSchema7 } from "json-schema";
import { schemas } from "./schemas.ts";
import { format } from "./format.ts";
import { Ajv2020 } from "ajv/dist/2020.js";
import { addProtocolKeywords } from "../ajv.js";
import formats from "ajv-formats";
import standalone from "ajv/dist/standalone/index.js";
import { build } from "esbuild";
import { compile } from "json-schema-to-typescript";

const definitions = new Map<string, JSONSchema7>();
for (const [path, definition] of Object.entries(schemas)) {
  const name = basename(path);
  if (definitions.has(name)) throw new Error(`Duplicate schema name: ${name}`);
  const source = format(name, definition);
  await mkdir("schemas/" + dirname(path), { recursive: true });
  await writeFile(`schemas/${path}.json`, source);
  // Compile the published JSON, with each use of a shared field independent.
  const parsed: unknown = JSON.parse(source);
  assert.deepStrictEqual(parsed, definition);
  definitions.set(name, parsed);
}

const names = [...definitions.keys()].sort();
const schema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://atlas-field-systems.github.io/protocol/protocol.json",
  $defs: Object.fromEntries(names.map((name) => [name, definitions.get(name)!])),
};

const ajv = new Ajv2020({ strict: true, inlineRefs: false, allowUnionTypes: true, code: { source: true, esm: true } });
formats.default(ajv);
addProtocolKeywords(ajv);
ajv.addSchema(schema);

const validators = Object.fromEntries(names.map((name) => ["is" + name, schema.$id + "#/$defs/" + name]));
await mkdir("dist", { recursive: true });
await writeFile("dist/protocol.json", JSON.stringify(schema, null, 2) + "\n");
// Small consumers can load a single validator without the rest of the catalogue.
async function emit(entry: string, checks: Record<string, string>) {
  await build({
    stdin: { contents: standalone.default(ajv, checks), resolveDir: process.cwd() },
    bundle: true,
    platform: "browser",
    format: "esm",
    outfile: `dist/${entry}.js`,
  });
}
await emit("index", validators);
for (const name of ["Command", "Geometry"]) {
  const entry = name.toLowerCase(), check = "is" + name;
  await emit(entry, { [check]: validators[check]! });
  await writeFile(`dist/${entry}.d.ts`, `export { ${check} } from "./index.js";\n`);
}

const properties = Object.fromEntries(names.map((name) => [name, { $ref: "#/$defs/" + name }]));
const types = await compile(
  {
    $defs: schema.$defs,
    type: "object",
    properties,
    required: names,
    additionalProperties: false,
  },
  "Protocol",
  { bannerComment: "" },
);
await writeFile(
  "dist/index.d.ts",
  types +
    names.map((name) => `export const is${name}: Validator<Protocol["${name}"]>;\n`).join("") +
    `
export interface Validator<T> {
  (value: unknown): value is T;
  errors?: { instancePath: string; keyword: string; message?: string }[] | null;
}
`,
);
