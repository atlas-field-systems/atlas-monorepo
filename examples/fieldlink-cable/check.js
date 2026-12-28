import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import * as cable from "./index.js";
const { checkFieldlink } = await import(process.argv[2] ?? "../../gateway/dist/sdk/check.js");

test("Cable carries the Fieldlink exchange", async t => {
  const folder = mkdtempSync(join(tmpdir(), "cable-"));
  t.after(() => rmSync(folder, { recursive: true }));
  await checkFieldlink(cable, { cable: folder }, declaration => cable.connect(folder, declaration));
});
