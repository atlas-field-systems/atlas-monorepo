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

test("A Move that starts before the Return home outcome arrives cannot reuse the earlier Position", () => {
  const eventTime = "2026-12-30T12:00:00.000Z";
  const scout = { id: "Scout", running: { taskId: "T2", eventTime } };
  const returning = { ...home, assetId: scout.id, id: "T1", execution: { state: "running", eventTime: "2026-12-30T11:59:50.000Z" } };
  const before = { ...here, time: Date.parse(eventTime) - 1 };
  const current = { ...a, time: Date.parse(eventTime) };
  assert.equal(routeFix(scout, [returning], before), undefined);
  assert.equal(routeFix(scout, [returning], current), current);
});
