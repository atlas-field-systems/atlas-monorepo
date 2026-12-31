import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handoff } from "../ci/handoff.js";

test("announce just the latest failed night once across worktrees, retrieve again on request", t => {
  const common = mkdtempSync(join(tmpdir(), "atlas-night-"));
  t.after(() => rmSync(common, { recursive: true }));
  const run = { id: 10, html_url: "https://example.org/runs/10", conclusion: "failure" };
  const summary = { revision: "abc", failures: [{ check: "Missing Position", impact: "Incomplete trail" }] };
  const api = {
    latestNight: () => run,
    artifacts: id => id === 10 ? [{ id: 15, name: "overnight-failures" }] : [],
    read: id => { assert.equal(id, 15); return summary; },
  };
  const first = handoff(api, common);
  assert.deepEqual(first.failures, summary.failures);
  assert.equal(first.run, run.html_url);
  assert.equal(first.evidence, run.html_url + "/artifacts/15");
  assert.equal(handoff(api, common), undefined);
  assert.deepEqual(handoff(api, common, true), first);
  run.id++;
  run.conclusion = "success";
  assert.equal(handoff(api, common), undefined);
  assert.equal(handoff(api, common, true), undefined);
  assert.equal(readdirSync(common).length, 1);
});
