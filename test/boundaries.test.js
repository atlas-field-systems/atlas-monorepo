import assert from "node:assert/strict";
import { globSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { API } from "typescript/sync";

test("production imports stay inside their component or use package exports", t => {
  const ts = new API();
  t.after(() => ts.close());
  const roots = ["core", "gateway", "interface", "playground", "protocol", "packages/atlas-api", "packages/atlas-client", "packages/atlas-simulation", "simulator"];
  for (const root of roots) {
    const files = globSync(root + "/**/*.{js,mjs,ts,tsx}", {
      exclude: ["**/node_modules", "**/dist", "**/test", "**/dev", "**/experiments"],
    });
    for (const file of files) {
      const parsed = ts.createSourceFileFromFile(file);
      for (const { text } of parsed.sourceFile.imports) {
        if (text.startsWith(".")) {
          assert.ok(join(dirname(file), text).startsWith(root + "/"),
            `${file} imports ${text}. Use the component's public package export.`);
        }
        if (root === "gateway" || root === "interface") {
          assert.notEqual(text, "@atlas-field-systems/core",
            `${file} imports Core. Connect through @atlas-field-systems/client.`);
        }
      }
      parsed.dispose();
    }
  }
});
