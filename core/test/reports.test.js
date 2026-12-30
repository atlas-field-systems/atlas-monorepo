import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { connect } from "@atlas-field-systems/client";
import { capture } from "./capture.js";
import { fixture } from "./fixture.js";

const early = "2026-12-25T10:00:04.001Z";
const latest = "2026-12-25T10:00:04.002Z";
const first = [
  {
    report: "position",
    measuredAt: early,
    position: { latitude: -35.1, longitude: 149.2, altitude: 0 },
    heading: 0,
  },
  { report: "battery", measuredAt: early, percentage: 93.5 },
  {
    report: "camera",
    measuredAt: early,
    orientation: { bearing: 321, elevation: -45 },
    horizontalFov: 220,
    verticalFov: 180,
  },
  { report: "setting", measuredAt: early, setting: "pause", value: true },
];
const second = [
  { report: "position", measuredAt: latest, position: { latitude: 0, longitude: 0 } },
  { report: "battery", measuredAt: latest, percentage: 0 },
  {
    report: "camera",
    measuredAt: latest,
    orientation: { bearing: 0, elevation: 0 },
    horizontalFov: 180,
    verticalFov: 200,
  },
  { report: "setting", measuredAt: latest, setting: "pause", value: false },
];

async function setup(t) {
  const { start, data, restart } = fixture(t);
  const { url } = await start();
  async function open(identity) {
    const client = await connect(url, identity);
    t.after(client.close);
    return client;
  }
  const north = await open({ kind: "gateway", name: "North" });
  const asset = {
    name: "Scout",
    description: {
      type: "rover",
      commands: ["land"],
      reports: ["position", "battery", "camera"],
      settings: ["pause"],
      limits: {},
    },
    availableCommands: ["land"],
  };
  assert.equal((await north.request({ type: "register", requestId: "r", asset })).assetId, "A1");
  const desk = (deviceId) => open({ kind: "interface", name: "Desk", deviceId });
  let n = 0;
  function send(measurement, client = north, assetId = "A1") {
    return client.request({
      type: "report",
      requestId: String(++n),
      assetId,
      measurement,
      reportId: "same",
    });
  }
  return { north, send, data, desk, open, asset, url, restart };
}

test("Each latest report replaces its entire value independently, including applied pause", async (t) => {
  const { north, send } = await setup(t);
  for (const group of [first, second]) {
    for (const measurement of group) assert.equal((await send(measurement)).type, "accepted");
    const asset = north.asset("A1");
    assert.deepEqual(asset.reports, group);
    assert.deepEqual(asset.requestedSettings, {});
    assert.deepEqual(asset.contact, { status: "unknown" });
  }
  assert.deepEqual(
    (await north.trail("A1")).points.map((p) => p.measurement),
    [first[0], second[0]],
  );
});

test("Late reports fill an open trail without changing the marker or waking Asset watches", async (t) => {
  const connections = capture(t);
  const { send, desk, url } = await setup(t);
  for (const measurement of second) await send(measurement);
  const live = await desk("west");
  const trail = await live.trail("A1");
  const changes = [];
  live.watchAsset("A1", (asset) => changes.push(asset));
  const late = [];
  const done = Promise.withResolvers();
  const stop = live.watchLateReport("A1", (event) => {
    late.push(event);
    if (late.length === 4) done.resolve();
  });
  for (const measurement of first) assert.equal((await send(measurement)).type, "accepted");
  await done.promise;
  stop();
  assert.deepEqual(
    late.map((e) => e.measurement),
    first,
  );
  assert.deepEqual(connections[1][2].fromCore, {
    type: "update",
    activityCount: 5,
    records: { gateways: [], assets: [] },
    lateReport: { assetId: "A1", receivedAt: "2026-12-25T10:00:09.000Z", measurement: first[0] },
  });
  const response = await fetch(`${url}/runs/${live.run}/assets/A1/state?at=${early}`);
  assert.deepEqual(await response.json(), {
    run: live.run,
    at: early,
    asset: { ...live.asset("A1"), reports: first },
  });
  assert.deepEqual(changes, []);
  assert.deepEqual(live.asset("A1").reports, second);
  assert.deepEqual(live.picture(), (await desk("east")).picture());
  const { assetId, ...point } = late[0];
  assert.equal(assetId, "A1");
  assert.deepEqual((await live.trail("A1")).points, [point, ...trail.points]);
});

test("A clock jump cannot pin the live Position after the rover clock recovers", async (t) => {
  const { north, send, desk, restart } = await setup(t);
  const future = { ...first[0], measuredAt: "2027-12-25T10:00:00.000Z" };
  assert.equal((await send(first[0])).type, "accepted");
  assert.equal((await send(future)).type, "accepted");
  assert.deepEqual(north.asset("A1").reports, [first[0]]);
  assert.equal((await send(second[0])).type, "accepted");
  assert.deepEqual(north.asset("A1").reports, [second[0]]);
  const late = await desk("west");
  assert.deepEqual(late.asset("A1").reports, [second[0]]);
  const trail = await late.trail("A1");
  assert.deepEqual(trail.points.map((p) => p.measurement), [first[0], second[0], future]);
  assert.equal(trail.points.at(-1).receivedAt, "2026-12-25T10:00:05.000Z");

  await late.close();
  await north.close();
  const { url } = await restart();
  const restored = await connect(url, { kind: "interface", name: "Desk", deviceId: "west" });
  t.after(restored.close);
  assert.deepEqual(restored.asset("A1").reports, [second[0]]);
  assert.deepEqual(await restored.trail("A1"), trail);
});

test("History uses measurement time and the availability known at the selected instant", async (t) => {
  const { north, send, desk, open } = await setup(t);
  const initial = north.asset("A1");
  const live = await desk("west");
  for (const measurement of [...second, ...first]) await send(measurement);
  await north.request({
    type: "availability",
    assetId: "A1",
    requestId: "empty",
    availableCommands: [],
  });
  const south = await open({ kind: "gateway", name: "South" });
  for (const client of [live, south]) {
    assert.deepEqual(await client.assetAt("A1", "2026-12-25T10:00:04.000Z"), initial);
    assert.deepEqual(await client.assetAt("A1", early), { ...initial, reports: first });
    assert.deepEqual(await client.assetAt("A1", latest), { ...initial, reports: second });
    assert.deepEqual(await client.assetAt("A1", "2026-12-25T10:00:13.000Z"), north.asset("A1"));
    await assert.rejects(client.assetAt("A1", north.run), /404/);
    assert.deepEqual(client.asset("A1"), { ...initial, reports: second, availability: [] });
  }
  const third = { ...first[0], measuredAt: latest };
  await send(third);
  assert.deepEqual(north.asset("A1").reports[0], third);
  assert.deepEqual((await live.assetAt("A1", latest)).reports[0], third);
  assert.deepEqual(
    (await south.trail("A1")).points.map((p) => p.measurement),
    [first[0], second[0], third],
  );
});

test("Only declared measurements from the owner reach the attributed log and separate diagnostics", async (t) => {
  const { north, send, data, open, desk, asset } = await setup(t);
  const south = await open({ kind: "gateway", name: "South" });
  const west = await desk("west");
  await north.request({
    type: "register",
    requestId: "other",
    asset: {
      ...asset,
      description: { ...asset.description, settings: [], reports: ["setting"] },
    },
  });
  for (const measurement of first) {
    assert.equal((await send(measurement, south)).type, "refused");
    assert.equal((await send(measurement, west)).type, "refused");
    const denied = await send(measurement, north, "A2");
    assert.equal(denied.type, "refused");
    assert.match(denied.reason, new RegExp(measurement.setting ?? measurement.report, "i"));
  }
  assert.deepEqual(north.asset("A2").reports, []);
  for (const measurement of [second[1], first[1]]) await send(measurement);
  const lines = (file) =>
    readFileSync(join(data, file), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  const logged = lines(north.run + ".jsonl").filter((e) => e.type === "measured");
  assert.deepEqual(
    logged,
    [second[1], first[1]].map((measurement, i) => ({
      type: "measured",
      actor: north.session,
      source: "A1",
      measurement,
      receivedAt: `2026-12-25T10:00:0${7 + i}.000Z`,
    })),
  );
  assert.deepEqual(
    lines("diagnostics.log"),
    logged.map(({ measurement, receivedAt }) => ({
      run: north.run,
      gatewayId: "G1",
      assetId: "A1",
      reportId: "same",
      report: "battery",
      measuredAt: measurement.measuredAt,
      receivedAt,
    })),
  );
});
