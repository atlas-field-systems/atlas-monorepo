import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import Ajv from "ajv/dist/2020.js";
import { addProtocolKeywords } from "./ajv.js";
import formats from "ajv-formats";
import standalone from "ajv/dist/standalone/index.js";
import { build } from "esbuild";
import { compile } from "json-schema-to-typescript";

const definitions = new Map();
const files = await readdir("schemas", { recursive: true });
for (const file of files) {
  if (!file.endsWith(".json")) continue;
  const name = basename(file, ".json");
  if (definitions.has(name)) throw new Error(`Duplicate schema name: ${name}`);
  definitions.set(name, JSON.parse(await readFile(`schemas/${file}`, "utf8")));
}

const names = [...definitions.keys()].sort();
const schema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://atlas-field-systems.github.io/protocol/protocol.json",
  $defs: Object.fromEntries(names.map((name) => [name, definitions.get(name)])),
};

const ajv = new Ajv({ strict: true, inlineRefs: false, allowUnionTypes: true, code: { source: true } });
formats(ajv);
addProtocolKeywords(ajv);
ajv.addSchema(schema);

const validators = Object.fromEntries(names.map((name) => ["is" + name, schema.$id + "#/$defs/" + name]));
await mkdir("dist", { recursive: true });
await writeFile("dist/protocol.json", JSON.stringify(schema, null, 2) + "\n");
await build({
  stdin: {
    contents: standalone(ajv, validators),
    resolveDir: process.cwd(),
    loader: "js",
  },
  bundle: true,
  platform: "browser",
  format: "esm",
  outfile: "dist/validators.js",
});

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
await writeFile(
  "dist/index.js",
  `import validators from "./validators.js";
export const { ${Object.keys(validators).join(", ")} } = validators;
`,
);
