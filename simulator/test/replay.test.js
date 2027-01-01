import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

test("a fixed replay must run the named scenario, even when the rest of the file passes", t => {
  const cwd = mkdtempSync(join(tmpdir(), "atlas-replay-"));
  t.after(() => rmSync(cwd, { recursive: true }));
  mkdirSync(join(cwd, "test/integration"), { recursive: true });
  writeFileSync(join(cwd, "test/integration/recovery.test.js"), 'import test from "node:test"; test("Scout moves", () => {});');
  function replay(name) {
    writeFileSync(join(cwd, "plan.json"), JSON.stringify({ kind: "fixed", file: "recovery", name }));
    return spawnSync(process.execPath, [resolve(import.meta.dirname, "../run.js"), "--replay", "plan.json"],
      { cwd, encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
  }
  const pass = replay("Scout moves");
  assert.equal(pass.status, 0, pass.stderr);
  const gone = replay("Deleted scenario");
  assert.equal(gone.status, 1);
  assert.match(gone.stderr, /Replay did not pass Deleted scenario/);
});
