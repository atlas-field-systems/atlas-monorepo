import test from "node:test";
import assert from "node:assert/strict";
import { legsOf, routeFix } from "../src/legs.ts";

const here = { latitude: 35.911, longitude: -81.88 };
const a = { latitude: 35.912, longitude: -81.88 }, b = { latitude: 35.915, longitude: -81.88 };
const move = position => ({ action: { command: "move-to", position } });
const home = { action: { command: "return-home" }, execution: { state: "queued" } };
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
  const scout = { id: "Scout", wantedQueue: [] };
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
  const events = [{ type: "task", source: scout.id, update: { ...running, state: "running" } }];
  const repeated = { ...running, eventTime };
  const updated = { ...started, execution: { state: "running", eventTime } };
  const live = { ...current, duringTask: running };
  assert.equal(routeFix({ ...scout, running: repeated }, [returning, updated], live, []), live);
  const delayed = { ...live, time: live.time + 50 };
  assert.equal(routeFix({ ...scout, running: repeated }, [returning, updated], delayed, []), delayed);
  const interrupted = { ...delayed, duringTask: { ...running, eventTime: "2026-12-30T11:59:40.000Z" } };
  assert.equal(routeFix({ ...scout, running: repeated }, [returning, updated], interrupted, []), undefined);
  const tied = { ...delayed, duringTask: { ...running, eventTime: returning.execution.eventTime } };
  const moveReport = { type: "task", update: { ...tied.duringTask, state: "running" } };
  const returnReport = { type: "task", update: { taskId: returning.id, ...returning.execution } };
  assert.equal(routeFix({ ...scout, running: repeated }, [returning, updated], tied, [moveReport]), undefined);
  assert.equal(routeFix({ ...scout, running: repeated }, [returning, updated], tied, [moveReport, returnReport]), undefined);
  assert.equal(routeFix({ ...scout, running: repeated }, [returning, updated], tied, [returnReport, moveReport]), tied);
  assert.equal(routeFix({ ...scout, running: repeated }, [returning, updated], current, events), current);
  assert.equal(routeFix({ ...scout, running: repeated }, [returning, updated], duringReturn, events), undefined);
  for (const state of ["done", "failed", "cancelled"]) {
    const finished = { ...started, execution: { state, eventTime } };
    assert.equal(routeFix(scout, [returning, finished], duringReturn, events), undefined, state);
    assert.equal(routeFix(scout, [finished, returning], current, events), undefined, state);
    assert.equal(routeFix(scout, [finished, returning], fresh, events), fresh, state);
  }
});

test("Cancelling a waiting Move leaves the last measured route intact", () => {
  const scout = { id: "Scout", wantedQueue: [] };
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

test("A return kept for cancellation stops breaking the route once the Asset leaves it out", () => {
  const scout = { id: "Scout", wantedQueue: ["T1", "T2"] };
  const eventTime = "2026-12-30T12:00:00.000Z";
  const retained = { ...home, assetId: scout.id, id: "T1", execution: { state: "running", eventTime } };
  const next = { ...move(b), id: "T2", assetId: scout.id, execution: { state: "queued" } };
  const queue = [retained, next];
  const dropped = { type: "queue", source: scout.id, queue: { effectiveAt: "2026-12-30T12:00:05.000Z", taskIds: ["T2"] } };
  const during = { ...here, time: Date.parse(eventTime) + 1000 };
  const after = { ...a, time: Date.parse(dropped.queue.effectiveAt) + 1000 };
  assert.equal(legsOf(queue, during, { taskId: "T1", eventTime }).legs[1].from, undefined);
  assert.equal(routeFix(scout, queue, during, [dropped]), undefined);
  const fix = routeFix(scout, queue, after, [dropped]);
  assert.equal(legsOf([retained], fix).end, after);
  const { legs } = legsOf(queue, fix);
  assert.equal(legs[0].task, retained);
  assert.equal(legs[1].from, after);
  assert.equal(legsOf([next, retained], fix).end, b);
});

test("A later completion and a fresh Position locate the Asset before an omitted queue report arrives", () => {
  const scout = { id: "Scout", wantedQueue: ["T1"] };
  const returning = { ...home, assetId: scout.id, id: "T1", execution: { state: "running", eventTime: "2026-12-30T11:59:50.000Z" } };
  const eventTime = "2026-12-30T12:00:00.000Z";
  const finished = { ...move(a), assetId: scout.id, id: "T2", execution: { state: "done", eventTime } };
  const arrival = { ...a, time: Date.parse(eventTime) };
  assert.equal(routeFix(scout, [returning, finished], { ...here, time: arrival.time - 1 }), undefined);
  assert.equal(routeFix(scout, [finished, returning], arrival), arrival);
});

test("A failed or cancelled return invalidates an in-transit Position only if the return ran", () => {
  const scout = { id: "Scout", wantedQueue: [] };
  const eventTime = "2026-12-30T12:00:00.000Z";
  const during = { ...here, time: Date.parse(eventTime) - 1 };
  const fresh = { ...a, time: Date.parse(eventTime) };
  const start = { type: "task", update: { taskId: "T1", state: "running", eventTime: "2026-12-30T11:59:50.000Z" } };
  for (const state of ["failed", "cancelled"]) {
    const task = { ...home, assetId: scout.id, id: "T1", execution: { state, eventTime } };
    const outcome = { type: "task", update: { taskId: task.id, ...task.execution } };
    assert.equal(routeFix(scout, [task], during, [start, outcome]), undefined);
    assert.equal(routeFix(scout, [task], fresh, [start, outcome]), fresh);
    assert.equal(routeFix(scout, [task], during, [outcome]), during);
  }
});

test("A missing start during catch-up cannot prove that a failed return stayed in the queue", () => {
  const eventTime = "2026-12-30T12:00:00.000Z";
  const task = { ...home, assetId: "Scout", id: "T1", execution: { state: "failed", eventTime } };
  const failed = { type: "task", update: { taskId: task.id, ...task.execution } };
  const scout = { id: "Scout", catchingUp: true, running: { taskId: "T2", eventTime } };
  const during = { ...here, time: Date.parse(eventTime) - 1 };
  const fresh = { ...a, time: Date.parse(eventTime) + 1 };
  assert.equal(routeFix(scout, [task], during, [failed]), undefined);
  assert.equal(routeFix(scout, [task], fresh, [failed]), fresh);
});

test("Closing an omitted return preserves the Position measured after the omission", () => {
  const scout = { id: "Scout" };
  const task = { ...home, assetId: scout.id, id: "T1", execution: { state: "cancelled", eventTime: "2026-12-30T12:00:10.000Z" } };
  const start = { type: "task", update: { taskId: task.id, state: "running", eventTime: "2026-12-30T12:00:00.000Z" } };
  const omitted = { type: "queue", source: scout.id, queue: { effectiveAt: "2026-12-30T12:00:05.000Z", taskIds: ["T2"] } };
  const running = { taskId: "T2", eventTime: omitted.queue.effectiveAt };
  const before = { ...here, time: Date.parse(running.eventTime) - 1 };
  const fresh = { ...a, time: Date.parse(running.eventTime) + 1 };
  assert.equal(routeFix(scout, [task], before, [start, omitted]), undefined);
  assert.equal(routeFix(scout, [task], fresh, [start, omitted]), fresh);
  assert.equal(routeFix({ ...scout, running }, [task], fresh, [start]), fresh);
  const done = { type: "task", source: scout.id, update: { ...running, state: "done" } };
  assert.equal(routeFix(scout, [task], fresh, [start, done]), fresh);
  assert.equal(routeFix(scout, [task], fresh, [start, { ...done, source: "Mule" }]), undefined);
});
