import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import type { JSONSchema7 as Schema } from "json-schema";
import { Ajv2020 } from "ajv/dist/2020.js";
import formats from "ajv-formats";
import standalone from "ajv/dist/standalone/index.js";
import { build } from "esbuild";
import { compile } from "json-schema-to-typescript";
import protocol from "@atlas-field-systems/protocol/protocol.json" with { type: "json" };
import { addProtocolKeywords } from "@atlas-field-systems/protocol/ajv";
import schema from "./schema.ts";
import { format } from "./format.ts";

const json = format(schema);
const api: unknown = JSON.parse(json);
assert.deepStrictEqual(api, structuredClone(schema));

const ajv = new Ajv2020({
  strict: true,
  discriminator: true,
  inlineRefs: false,
  allowUnionTypes: true,
  code: { source: true, esm: true },
});
formats.default(ajv);
addProtocolKeywords(ajv);
// Keep Protocol's oneOf constraints and ask Ajv for errors from the selected branch.
const validationSchema = structuredClone(protocol);
const { AssetReport, Report, Location, Command, TaskUpdate } = validationSchema.$defs;
const alternatives = Report.oneOf.flatMap<object>(branch =>
  branch.$ref === "#/$defs/AssetReport" ? AssetReport.oneOf : branch);
Object.assign(Report, { oneOf: alternatives });
for (const [schema, propertyName] of [
  [AssetReport, "report"], [Report, "report"], [Location, "form"], [Command, "command"], [TaskUpdate, "state"],
] as const) Object.assign(schema, { type: "object", discriminator: { propertyName } });
ajv.addSchema(validationSchema).addSchema(api);
// Verify the Protocol keyword in this compiler too.
const polygon = ajv.getSchema(protocol.$id + "#/$defs/Polygon");
assert.ok(polygon);
const triangle = (end: number[]) => ({ type: "Polygon", coordinates: [[[0, 0], [0, 1], [1, 1], end]] });
assert.ok(polygon(triangle([0, 0])));
assert.equal(polygon(triangle([1, 0])), false);
await mkdir("dist", { recursive: true });
await writeFile("dist/api.json", json);
// Select the nearest named validator for each type. Nested replies and Job outcomes can share a tag.
const { $defs } = api;
const definitions = new Map(Object.entries($defs));
function dispatch(group: "Entry" | "Request" | "ServerMessage") {
  const tags = new Map<string, string>();
  function visit(shape: Schema, name?: string) {
    if (shape.$ref) {
      assert.deepStrictEqual(Object.keys(shape), ["$ref"]);
      const key = shape.$ref.slice("#/$defs/".length);
      const target = definitions.get(key);
      assert.ok(target, shape.$ref);
      return visit(target, group === "Request" ? key : name ?? key);
    }
    if (shape.oneOf) {
      assert.deepStrictEqual(Object.keys(shape), ["oneOf"]);
      for (const branch of shape.oneOf) {
        assert.ok(typeof branch === "object");
        visit(branch, name);
      }
      return;
    }
    const type = shape.properties?.type;
    assert.ok(name && typeof type === "object" && shape.required?.includes("type"));
    for (const tag of type.enum ?? [type.const]) {
      assert.ok(typeof tag === "string" && (!tags.has(tag) || tags.get(tag) === name), name);
      tags.set(tag, name);
    }
  }
  visit($defs[group]);
  return "new Map([" + Array.from(tags, ([tag, name]) => `[${JSON.stringify(tag)}, checks.is${name}]`).join(",") + "])";
}
const names = Object.keys($defs);
const checks = Object.fromEntries(names.map(n => ["is" + n, api.$id + "#/$defs/" + n]));
await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `import { byType, diagnostics } from "./validation.ts"
import * as checks from "validators"
export * from "validators"
export const version = ${JSON.stringify($defs.Version.const)}
const requests = ${dispatch("Request")}
export const invalidRequest = diagnostics(requests, checks.isRequestId)
export const isRequest = byType(requests, checks.isRequest)
export const isEntry = byType(${dispatch("Entry")}, checks.isEntry)
export const isServerMessage = byType(${dispatch("ServerMessage")}, checks.isServerMessage)
`,
  },
  plugins: [{
    name: "validators",
    setup(ctx) {
      ctx.onResolve({ filter: /^validators$/ }, () => ({ path: "validators", namespace: "generated" }));
      ctx.onLoad({ filter: /.*/, namespace: "generated" }, () =>
        ({ contents: standalone.default(ajv, checks), resolveDir: process.cwd() }));
    },
  }],
  bundle: true,
  platform: "browser",
  format: "esm",
  outfile: "dist/index.js",
});

// Give the type generator one local definition graph, with no network resolver.
const local = structuredClone($defs);
function localize(value: unknown) {
  if (!value || typeof value !== "object") return;
  if ("$ref" in value && typeof value.$ref === "string") value.$ref = value.$ref.replace(protocol.$id + "#", "#");
  for (const child of Object.values(value)) localize(child);
}
localize(local);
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
