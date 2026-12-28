import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("A technician can prepare private rover files with prompts or twenty unattended commands", t => {
  const dir = mkdtempSync(join(tmpdir(), "atlas-files-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const trust = join(dir, "north");
  writeFileSync(trust, "", { mode: 0o644 });
  const secrets = new Set();
  for (let i = 0; i <= 20; i++) {
    const id = `rover-${i}`;
    const file = join(dir, `copy-${i}`);
    const flags = i ? ["--trust", trust, "--id", id, "--out", file] : [];
    const output = execFileSync(process.execPath, ["dist/cli/index.js", "rover-file", ...flags], {
      input: i ? "" : `${trust}\n${id}\n${file}\n`, encoding: "utf8",
    });
    if (!i) assert.match(output, /trust.*local ID.*file/is);
    const { localId, key } = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(localId, id);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.ok(!output.includes(key) && !output.includes(id));
    secrets.add(key);
  }
  assert.equal(secrets.size, 21);
  assert.equal(statSync(trust).mode & 0o777, 0o600);
});
