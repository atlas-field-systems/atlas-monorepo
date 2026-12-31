import assert from "node:assert/strict";
import test from "node:test";
import { monitor } from "../monitor.js";

const action = { command: "return-home" };
const task = { id: "T1", assetId: "A1", action };
function observe() {
  const errors = [];
  const checks = monitor({ errors, record() {} });
  return { ...checks, errors };
}

test("a late acceptance binds work to its own Run and Asset, including a reused Task ID", () => {
  const check = observe();
  const work = { tasks: [task] };
  check.asset({ state: { assignment: { run: "b", assetId: "A2" } }, work });
  check.picture("client", "a", { tasks: [task] });
  check.picture("client", "b", { tasks: [{ ...task, assetId: "A2" }] });
  assert.deepEqual(check.errors, []);
  check.accept("b", { type: "command", assetId: "A1", action }, { type: "accepted", taskId: "T1" });
  assert.match(check.errors[0].message, /Operator/);
});

test("a transient live regression stays failed after the screen catches up", () => {
  const check = observe();
  for (const measuredAt of ["02", "01", "03"])
    check.picture("Chrome", "a", { assets: [{ id: "A1", description: { reports: ["position"] }, reports: [{ report: "position", measuredAt }] }] });
  assert.match(check.errors[0].message, /backwards/);
});

test("confirmation on the wrong Asset fails even before the operator gets the reply", () => {
  const check = observe();
  check.asset({ state: { assignment: { run: "a", assetId: "A2" } }, packet: { reportId: "p", queue: { taskIds: ["T1"] } } });
  check.picture("client", "a", { tasks: [task] });
  assert.match(check.errors[0].message, /wrong Asset/);
});

test("a Task over the declared altitude limit fails when it appears, even if later removed", () => {
  const check = observe();
  const description = { reports: [], commands: ["takeoff"], limits: { maxAltitude: 250 } };
  check.picture("client", "a", { assets: [{ id: "A1", description, reports: [] }] });
  check.picture("client", "a", { tasks: [{ ...task, action: { command: "takeoff", altitude: 251 } }] });
  check.picture("client", "a", { tasks: [] });
  assert.match(check.errors[0].message, /Altitude/);
});
