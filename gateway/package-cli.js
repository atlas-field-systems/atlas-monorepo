import { build } from "esbuild";
import { mkdirSync, writeFileSync } from "node:fs";

mkdirSync("dist/package", { recursive: true });
writeFileSync("dist/package/package.json", JSON.stringify({
  name: "@atlas-field-systems/gateway-cli",
  version: "0.0.0-dev",
  bin: { "atlas-gateway": "atlas-gateway.mjs" },
  engines: { node: ">=24.5" },
}));
await build({
  entryPoints: ["dist/cli/index.js"],
  platform: "node",
  format: "esm",
  bundle: true,
  outfile: "dist/package/atlas-gateway.mjs",
});
await build({
  entryPoints: ["dist/rover/index.js"],
  platform: "node",
  format: "esm",
  bundle: true,
  outfile: "dist/atlas-rover.mjs",
});
