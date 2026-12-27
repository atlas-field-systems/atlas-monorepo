import test from "node:test";
import assert from "node:assert/strict";
import { connect } from "@atlas-field-systems/client";
import { fixture } from "./fixture.js";
test("Fresh Runs in one data folder keep independent Gateway and Asset counters", async (t) => {
  const { start } = fixture(t);
  const first = await start(false);
  const north = await connect(first.url, { kind: "gateway", name: "North" });
  const south = await connect(first.url, { kind: "gateway", name: "South" });
  assert.equal(south.session.id, "G2");
  const registration = {
    type: "register",
    requestId: "a",
    asset: {
      name: "Scout",
      description: { type: "rover", commands: [], reports: ["position"], settings: [], limits: {} },
      availableCommands: [],
    },
  };
  assert.equal((await north.request(registration)).assetId, "A1");
  await first.close();
  const second = await start();
  const gateway = await connect(second.url, { kind: "gateway", name: "North" });
  assert.equal(gateway.session.id, "G3");
  assert.equal((await gateway.request(registration)).assetId, "A2");
  gateway.close();
});

test("Position history follows measurement order when the second arrival was measured first", async (t) => {
  const { url } = await fixture(t).start();
  const gateway = await connect(url, { kind: "gateway", name: "North" });
  t.after(gateway.close);
  await gateway.request({
    type: "register",
    requestId: "a",
    asset: {
      name: "Scout",
      description: { type: "rover", commands: [], reports: ["position"], settings: [], limits: {} },
      availableCommands: [],
    },
  });
  for (const second of [2, 1]) {
    const measurement = {
      report: "position",
      measuredAt: `2026-12-25T10:00:0${second}.000Z`,
      position: { latitude: second, longitude: 0 },
    };
    await gateway.request({
      type: "report",
      requestId: String(second),
      assetId: "A1",
      reportId: "fix",
      measurement,
    });
  }
  const trail = await gateway.trail("A1");
  assert.deepEqual(
    trail.points.map((point) => point.measurement.position.latitude),
    [1, 2],
  );
  assert.equal(gateway.asset("A1").reports[0].position.latitude, 2);
});
