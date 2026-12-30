import test from "node:test";
import assert from "node:assert/strict";
import { legsOf, routeFix } from "../src/legs.ts";

const here = { latitude: 35.911, longitude: -81.88 };
const a = { latitude: 35.912, longitude: -81.88 }, b = { latitude: 35.915, longitude: -81.88 };
const move = position => ({ action: { command: "move-to", position } });
const home = { action: { command: "return-home" } };
const land = { action: { command: "land" } }, takeoff = { action: { command: "takeoff" } };

test("Return home breaks the route until a Move gives a known starting point again", () => {
  const { legs, end } = legsOf([takeoff, move(a), home, land, takeoff, move(b), move(a)], here);
  assert.deepEqual(legs.map(({ from, to }) => [from, to]), [
    [here, undefined], [here, a], [a, undefined], [undefined, undefined], [undefined, undefined], [undefined, b], [b, a],
  ]);
  assert.deepEqual(end, a);
});

test("Only a Move supplies a new starting point for the next draft", () => {
  assert.deepEqual(legsOf([takeoff], here).end, here);
  assert.equal(legsOf([move(a), home, land], here).end, undefined);
  assert.deepEqual(legsOf([move(a), land]).end, a);
});

test("After returning home, estimates wait for a Position measured at or after arrival", () => {
  const eventTime = "2026-12-30T12:00:00.000Z";
  const done = { ...home, assetId: "Scout", execution: { state: "done", eventTime } };
  const before = { ...here, time: Date.parse(eventTime) - 1 };
  const arrival = { ...a, time: Date.parse(eventTime) };
  assert.equal(routeFix({ id: "Scout" }, [done], before), undefined);
  assert.equal(routeFix({ id: "Scout" }, [done], arrival), arrival);
  assert.equal(routeFix({ id: "Mule" }, [done], before), before);
});

test("A Move can start and finish while the Return home outcome is still missing", () => {
  const scout = { id: "Scout" };
  const returning = { ...home, assetId: scout.id, id: "T1", execution: { state: "running", eventTime: "2026-12-30T11:59:50.000Z" } };
  const started = { ...move(a), assetId: scout.id, id: "T2", execution: { state: "running", eventTime: "2026-12-30T12:00:00.000Z" } };
  const running = { taskId: started.id, eventTime: started.execution.eventTime };
  const before = { ...here, time: Date.parse(returning.execution.eventTime) - 1 };
  const current = { ...b, time: Date.parse(running.eventTime) };
  const duringReturn = { ...here, time: current.time - 1 };
  assert.equal(routeFix({ ...scout, running }, [returning, started], before), undefined);
  assert.equal(routeFix({ ...scout, running }, [returning, started], duringReturn), undefined);
  assert.equal(routeFix({ ...scout, running }, [returning, started], current), current);

  const eventTime = "2026-12-30T12:00:10.000Z";
  const fresh = { ...a, time: Date.parse(eventTime) };
  const events = [{ type: "task", update: { ...running, state: "running" } }];
  for (const state of ["done", "failed", "cancelled"]) {
    const finished = { ...started, execution: { state, eventTime } };
    assert.equal(routeFix(scout, [returning, finished], duringReturn, events), undefined, state);
    assert.equal(routeFix(scout, [finished, returning], current, events), undefined, state);
    assert.equal(routeFix(scout, [finished, returning], fresh, events), fresh, state);
  }
});

test("Cancelling a waiting Move leaves the last measured route intact", () => {
  const scout = { id: "Scout" };
  const returning = { ...home, assetId: scout.id, id: "T1", execution: { state: "running", eventTime: "2026-12-30T11:59:50.000Z" } };
  const running = { taskId: "T2", eventTime: "2026-12-30T12:00:00.000Z" };
  const started = { ...move(a), assetId: scout.id, id: running.taskId, execution: { state: "running", eventTime: running.eventTime } };
  const fix = { ...a, time: Date.parse(running.eventTime) + 1000 };
  const waiting = { ...move(b), assetId: scout.id, id: "T3", execution: { state: "cancelled", eventTime: "2026-12-30T12:00:10.000Z" } };
  assert.equal(routeFix({ ...scout, running }, [returning, started, waiting], fix), fix);

  const finished = { ...started, execution: { state: "done", eventTime: new Date(fix.time).toISOString() } };
  const tasks = [returning, finished, waiting];
  const cancelled = { type: "task", update: { taskId: waiting.id, ...waiting.execution } };
  assert.equal(routeFix(scout, tasks, fix, []), undefined);
  assert.equal(routeFix(scout, tasks, fix, [cancelled]), fix);
  const unsent = { ...waiting, cancellation: { confirmedBy: "core" } };
  assert.equal(routeFix(scout, [returning, finished, unsent], fix, []), fix);
});
