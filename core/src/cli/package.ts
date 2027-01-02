import { build } from "esbuild";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
mkdirSync("dist/package", { recursive: true });
writeFileSync(
  "dist/package/package.json",
  JSON.stringify({
    name: "@atlas-field-systems/core-cli",
    version: "0.0.0-dev",
    bin: { "atlas-core": "atlas-core.mjs" },
    engines: { node: ">=24" },
  }),
);
await build({
  entryPoints: ["dist/cli/index.js"],
  platform: "node",
  format: "esm",
  bundle: true,
  outfile: "dist/package/atlas-core.mjs",
});

// Stage sharp and its native libraries from the same Linux installation as the build.
rmSync("dist/image", { recursive: true, force: true });
await build({
  entryPoints: ["dist/server.js"],
  platform: "node",
  bundle: true,
  external: ["sharp"],
  outfile: "dist/image/server.cjs",
});
for (const name of ["sharp", "@img", "detect-libc", "semver"])
  cpSync("../node_modules/" + name, "dist/image/node_modules/" + name, { recursive: true });
