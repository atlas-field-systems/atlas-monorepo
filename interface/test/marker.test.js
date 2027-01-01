import test from "node:test";
import assert from "node:assert/strict";
import { between } from "../src/geo.ts";

test("a frame timestamp before the latest fix cannot move the marker behind its starting Position", () => {
  const from = { latitude: 35.903, longitude: -81.88 };
  const to = { latitude: 35.904, longitude: -81.88 };
  const began = 100, duration = 350;
  const frame = now => between(from, to, (now - began) / duration);
  assert.deepEqual(frame(96), from);
  assert.ok(frame(200).latitude > from.latitude);
  assert.deepEqual(frame(500), to);
});
