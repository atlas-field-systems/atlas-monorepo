import test from "node:test";
import assert from "node:assert/strict";
import { legsOf } from "../src/legs.ts";

const here = { time: 0, latitude: 35.911, longitude: -81.88 };
const a = { latitude: 35.912, longitude: -81.88 }, b = { latitude: 35.915, longitude: -81.88 };
const move = position => ({ action: { command: "move-to", position } });
const home = { action: { command: "return-home" }, execution: { state: "queued" } };
const land = { action: { command: "land" } }, takeoff = { action: { command: "takeoff" } };

test("Return home breaks the route until a Move gives a known starting point again", () => {
  const { legs, end } = legsOf({}, [takeoff, move(a), home, land, takeoff, move(b), move(a)], here);
  assert.deepEqual(legs.map(({ from, to }) => [from, to]), [
    [here, undefined], [here, a], [a, undefined], [undefined, undefined], [undefined, undefined], [undefined, b], [b, a],
  ]);
  assert.deepEqual(end, a);
});

test("Only a Move supplies a new starting point for the next draft", () => {
  assert.deepEqual(legsOf({}, [takeoff], here).end, here);
  assert.equal(legsOf({}, [move(a), home, land], here).end, undefined);
  assert.deepEqual(legsOf({}, [move(a), land], undefined).end, a);
});

test("Route estimates include a Position at the cutoff and ignore earlier ones", () => {
  const routeOriginSince = "2026-12-30T12:00:00.000Z";
  const before = { ...here, time: Date.parse(routeOriginSince) - 1 };
  const arrival = { ...a, time: Date.parse(routeOriginSince) };
  const asset = { routeOriginSince };
  assert.equal(legsOf(asset, [], before).end, undefined);
  assert.equal(legsOf(asset, [move(b)], before, a).legs[0].from, undefined);
  assert.equal(legsOf(asset, [move(b)], arrival).legs[0].from, arrival);
  assert.equal(legsOf(asset, [move(b)], arrival, here).legs[0].from, here);
  assert.equal(legsOf({}, [], before).end, before);
});

test("A return kept for cancellation only breaks the route while it is active", () => {
  const retained = { ...home, id: "T1", execution: { state: "running" } };
  const queue = [retained, move(b)];
  assert.equal(legsOf({ running: { taskId: "T1" } }, queue, here).legs[1].from, undefined);
  assert.equal(legsOf({}, queue, here).legs[1].from, here);
  assert.equal(legsOf({}, [move(b), retained], here).end, b);
});
