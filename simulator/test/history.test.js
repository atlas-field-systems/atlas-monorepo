import test from "node:test";
import assert from "node:assert/strict";
import { required, outstanding, planId, verdict } from "../ci/history.js";

const green = required.map(name => ({ name, conclusion: "success" }));
test("a passing retry cannot erase a failed, cancelled or missing required result", () => {
  assert.deepEqual(verdict(green), []);
  assert.deepEqual(verdict(green.slice(1)), [required[0]]);
  for (const conclusion of ["failure", "timed_out", "cancelled", null]) {
    for (const name of required) assert.deepEqual(verdict([{ name, conclusion }, ...green]), [name]);
  }
});

test("a later revision must replay each distinct outstanding plan, then clears only the passes", () => {
  const random = { kind: "random", seed: 7 }, fixed = { kind: "fixed", file: "field", name: "trail" };
  const failed = { sha: "a", attempts: [{ failed: [random, fixed] }, { failed: [random] }] };
  const retry = { sha: "a", attempts: [{ failed: [], passed: [planId(random)] }] };
  assert.deepEqual(outstanding([failed, retry]), [random, fixed]);
  const next = { ...retry, sha: "b" };
  assert.deepEqual(outstanding([failed, retry, next]), [fixed]);
  assert.deepEqual(outstanding([failed, next, { sha: "c", attempts: [{ failed: [], passed: [planId(fixed)] }] }]), []);
});
