import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { connect } from "@atlas-field-systems/client";
import { fixture } from "./fixture.js";
import { capture } from "./capture.js";

const registration = {
  type: "register",
  requestId: "a",
  asset: {
    name: "Scout",
    description: { type: "rover", commands: [], reports: ["position"], settings: [], limits: {} },
    availableCommands: [],
  },
};

test("Only a Gateway can register Scout and only its registering Gateway can report", async (t) => {
  const connections = capture(t);
  const { start, data } = fixture(t);
  const { url } = await start();
  const desk = await connect(url, { kind: "interface", name: "West Desk", deviceId: "west-device" });
  t.after(desk.close);
  assert.equal(desk.mode, "open");
  assert.equal(desk.session.role, "admin");
  assert.deepEqual(await desk.request(registration), {
    type: "refused",
    requestId: registration.requestId,
    reason: "Only a Gateway can send this request.",
  });
  assert.deepEqual(desk.picture().assets, []);

  const north = await connect(url, { kind: "gateway", name: "North" });
  t.after(north.close);
  assert.equal((await north.request(registration)).assetId, "A1");
  const report = {
    type: "report",
    requestId: "position",
    assetId: "A1",
    reportId: "fix",
    measurement: {
      report: "position",
      measuredAt: "2026-12-25T10:00:05.000Z",
      position: { latitude: 35, longitude: -81 },
    },
  };
  assert.deepEqual(await desk.request(report), {
    type: "refused",
    requestId: report.requestId,
    reason: "Only a Gateway can send this request.",
  });

  const south = await connect(url, { kind: "gateway", name: "South" });
  t.after(south.close);
  const snapshot = connections.at(-1)[1].fromCore;
  assert.equal(snapshot.type, "snapshot");
  assert.doesNotMatch(JSON.stringify(snapshot), /west-device|West Desk|admin/);
  assert.deepEqual(south.picture().assets, [north.asset("A1")]);
  assert.deepEqual(south.gateway("G1").assetIds, ["A1"]);
  assert.deepEqual(south.gateway("G2").assetIds, []);
  assert.deepEqual(await south.request(report), {
    type: "refused",
    requestId: report.requestId,
    reason: "Asset is not registered to this Gateway",
  });
  assert.deepEqual(south.asset("A1").reports, []);
  assert.deepEqual((await south.trail("A1")).points, []);

  assert.deepEqual(await north.request(report), { type: "accepted", requestId: report.requestId });
  assert.deepEqual(north.asset("A1").reports, [report.measurement]);
  const trail = await south.trail("A1");
  assert.deepEqual(trail.points.map((point) => point.measurement), [report.measurement]);
  assert.doesNotMatch(JSON.stringify(trail), /west-device|West Desk|admin/);

  const changes = readFileSync(join(data, north.run + ".jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter((entry) => entry.type === "registered" || entry.type === "measured");
  assert.deepEqual(changes.map((entry) => entry.type), ["registered", "measured"]);
  for (const entry of changes) assert.deepEqual(entry.actor, north.session);
  assert.doesNotMatch(JSON.stringify(changes), /west-device|West Desk|admin/);
});

test("A resumed Run keeps registrations and independent Gateway, Asset and Task counters", async (t) => {
  const { start } = fixture(t);
  const first = await start(false);
  const scout = {
    ...registration,
    asset: {
      ...registration.asset,
      description: { ...registration.asset.description, commands: ["land"] },
    },
  };
  async function requestWork(url, assetId) {
    const desk = await connect(url, { kind: "interface", deviceId: "west", name: "Desk" });
    const reply = await desk.request({
      type: "command",
      requestId: "work",
      assetId,
      action: { command: "land" },
    });
    desk.close();
    return reply.taskId;
  }
  const north = await connect(first.url, { kind: "gateway", name: "North" });
  const south = await connect(first.url, { kind: "gateway", name: "South" });
  assert.equal(south.session.id, "G2");
  assert.equal((await north.request(scout)).assetId, "A1");
  assert.equal(await requestWork(first.url, "A1"), "T1");
  north.close();
  south.close();
  await first.close();
  const second = await start();
  const gateway = await connect(second.url, { kind: "gateway", name: "North" });
  assert.equal(gateway.session.id, "G3");
  assert.equal(gateway.run, north.run);
  assert.deepEqual(gateway.gateway("G1").assetIds, ["A1"]);
  assert.equal(gateway.gateway("G1").contact.status, "no");
  assert.equal(gateway.asset("A1").contact.status, "no");
  assert.equal(gateway.task("T1").assetId, "A1");
  assert.equal((await gateway.request(scout)).assetId, "A2");
  assert.equal(await requestWork(second.url, "A2"), "T2");
  gateway.close();
});

test("Position history follows measurement order when the second arrival was measured first", async (t) => {
  const { url } = await fixture(t).start();
  const gateway = await connect(url, { kind: "gateway", name: "North" });
  t.after(gateway.close);
  await gateway.request(registration);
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
