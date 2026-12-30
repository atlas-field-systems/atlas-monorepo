import { on, once } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { capture } from "./capture.js";
import { isEntry } from "@atlas-field-systems/api";
import test from "node:test";
import assert from "node:assert/strict";
import { connect, login, resume, ValidationError } from "@atlas-field-systems/client";
import { fixture } from "./fixture.js";
import examples from "../../protocol/examples/observations.json" with { type: "json" };
import locations from "../../protocol/examples/locations.json" with { type: "json" };

const asset = {
  name: "Scout",
  description: {
    type: "rover",
    commands: [],
    reports: ["observation", "position"],
    settings: [],
    limits: {},
  },
  availableCommands: [],
};
const first = { ...examples[0], sourceId: "A1" };
const report = (measurement, assetId = "A1") => ({
  type: "report",
  requestId: "r",
  reportId: "same",
  assetId,
  measurement,
});
const recover = { type: "resumeAsset", requestId: "resume", assetId: "A1" };
async function setup(t, heightAt) {
  const f = fixture(t);
  const { url } = await f.start(true, { heightAt });
  async function open(identity, address = url) {
    const c = await connect(address, identity);
    t.after(c.close);
    return c;
  }
  const north = await open({ kind: "gateway", name: "North" });
  const desk = await open({ kind: "interface", name: "Desk", deviceId: "west" });
  const register = { type: "register", requestId: "reg", asset };
  assert.equal((await north.request(register)).lastThread, 0);
  return { f, north, desk, open, register, url };
}

test("A point sighting keeps its measurement and WGS84 bounds across source recovery", async (t) => {
  const { north, desk, f, open } = await setup(t);
  assert.equal((await north.request(report(first))).type, "accepted");
  const sighting = north.observation("A1", 12);
  assert.deepEqual(sighting.measurement, first);
  assert.deepEqual(sighting.region.height, { minimum: 18, maximum: 24 });
  const [ring] = sighting.region.outline.coordinates;
  assert.deepEqual(ring[0], ring[4]);
  const expected = [
    [-77.03526918, 38.89842794],
    [-77.03513082, 38.89842794],
    [-77.03513082, 38.89857206],
    [-77.03526918, 38.89857206],
  ];
  expected.forEach(([x, y], i) => {
    assert.ok(Math.abs(ring[i][0] - x) < 1e-7 && Math.abs(ring[i][1] - y) < 1e-7);
  });
  assert.equal((await desk.request(recover)).type, "refused");
  north.close();
  desk.close();
  const back = await open(
    { kind: "gateway", name: "North", gatewayId: "G1" },
    (await f.restart()).url,
  );
  assert.deepEqual(back.observation("A1", 12), sighting);
  assert.deepEqual(await back.request(recover), {
    type: "accepted",
    requestId: "resume",
    assetId: "A1",
    lastThread: 12,
  });
  assert.equal(back.picture().assets.length, 1);
});

test("Late sightings fill only their own thread while the latest and Position remain live", async (t) => {
  const { north, desk, register, open, f } = await setup(t);
  const latest = {
    report: "observation",
    sourceId: "A1",
    thread: 12,
    observedAt: examples[1].observedAt,
    classification: { kind: "other" },
    sensor: "human",
    location: {
      form: "point",
      position: { latitude: 0, longitude: 0 },
      uncertainty: { latitudeError: 1, longitudeError: 2 },
    },
  };
  const current = [];
  const late = [];
  desk.watchObservation("A1", 12, (s) => current.push(s));
  desk.watchLateReport("A1", (s) => late.push(s));
  const south = await open({ kind: "gateway", name: "South" });
  assert.equal((await south.request(register)).assetId, "A2");
  const other = { ...first, sourceId: "A2" };
  for (const [client, request] of [
    [south, recover],
    [south, report(first)],
    [desk, report(first)],
    [north, report(other)],
    [north, report({ ...first, sourceId: "P1" })],
  ])
    assert.equal((await client.request(request)).type, "refused");
  await north.request(report(latest));
  await north.request(report({ ...first, thread: 3 }));
  await south.request(report(other, "A2"));
  await north.request(report(first));
  const position = {
    report: "position",
    measuredAt: latest.observedAt,
    position: { latitude: 3, longitude: 4 },
  };
  const moved = Promise.withResolvers();
  desk.watchAsset("A1", moved.resolve);
  await north.request(report(position));
  assert.deepEqual((await moved.promise).reports, [position]);
  const history = await desk.sightings("A1", 12);
  assert.deepEqual(
    history.map((s) => s.measurement),
    [first, latest],
  );
  assert.deepEqual(current, [history[1]]);
  assert.deepEqual(late, [{ assetId: "A1", ...history[0] }]);
  assert.equal(history[1].region.height, "ground");
  assert.deepEqual(await south.sightings("A1", 12), history);
  assert.deepEqual(south.observation("A1", 12), history[1]);
  assert.deepEqual(desk.observation("A2", 12).measurement, other);
  assert.equal((await north.request(recover)).lastThread, 12);
  const fresh = await open({ kind: "interface", deviceId: "east", name: "Desk" });
  assert.equal(fresh.picture().observations.length, 3);
  assert.deepEqual(fresh.picture(), desk.picture());
  const amended = { ...first, confidence: 0 };
  await north.request(report(amended));
  assert.deepEqual(
    (await north.sightings("A1", 12)).map((s) => s.measurement),
    [amended, latest],
  );
  const amendedHistory = await north.sightings("A1", 12);
  for (const client of [north, desk, south, fresh]) client.close();
  const restored = await open(
    { kind: "interface", name: "Desk", deviceId: "west" },
    (await f.restart()).url,
  );
  assert.deepEqual(await restored.sightings("A1", 12), amendedHistory);
  assert.deepEqual(restored.observation("A1", 12), history[1]);
});

// Local metre scales at the example sensor, independent of the general direct geodesic.
function polar([lon, lat]) {
  const x = (lon + 77.0365) * 86750;
  const y = (lat - 38.8977) * 111015;
  return [Math.round((Math.atan2(x, y) * 180) / Math.PI), Math.round(Math.hypot(x, y))];
}
test("Full camera wedge, sector and ring use the sensor origin and both margins", async (t) => {
  const { north } = await setup(t);
  for (const location of locations.slice(1, 4)) {
    const measurement = { ...first, location };
    assert.equal((await north.request(report(measurement))).type, "accepted");
    const { region } = north.observation("A1", 12);
    assert.equal(region.height, "ground");
    const [outer, hole] = region.outline.coordinates;
    for (const ring of region.outline.coordinates) assert.deepEqual(ring.at(-1), ring[0]);
    const points = outer.map(polar);
    if (location.form === "bearing") {
      assert.deepEqual(outer[0], [-77.0365, 38.8977]);
      assert.deepEqual(
        points.slice(1, -1),
        [55, 54, 53, 52, 51, 50, 49, 48, 47].map((a) => [a, 500]),
      );
    } else if (location.form === "bearing-range") {
      assert.deepEqual(
        points.slice(0, 9),
        [55, 54, 53, 52, 51, 50, 49, 48, 47].map((a) => [a, 167]),
      );
      assert.deepEqual(
        points.slice(9, -1),
        [47, 48, 49, 50, 51, 52, 53, 54, 55].map((a) => [a, 147]),
      );
    } else {
      for (const [ring, radius] of [
        [outer, 167],
        [hole, 147],
      ]) {
        assert.equal(ring.length, 361);
        assert.ok(ring.every((p) => polar(p)[1] === radius));
        assert.deepEqual(
          [0, 90, 180, 270].map((i) => polar(ring[i])[0]),
          ring === outer ? [0, -90, 180, 90] : [0, 90, 180, -90],
        );
      }
    }
  }
});

test("Area expansion fills a chamber when its narrow entrance closes and rejects broken polygons", async (t) => {
  const { north } = await setup(t);
  // A 44 m chamber with a 4.45 m opening on the north side.
  const shell = [
    [0, 0],
    [100, 0],
    [100, 100],
    [52, 100],
    [52, 70],
    [70, 70],
    [70, 30],
    [30, 30],
    [30, 70],
    [48, 70],
    [48, 100],
    [0, 100],
    [0, 0],
  ].map(([x, y]) => [x / 100000, y / 100000]);
  const area = (ring) => ({
    ...first,
    location: {
      form: "area",
      geometry: { type: "Polygon", coordinates: [ring] },
      altitude: 0,
      uncertainty: { boundaryError: 5, altitudeError: 0 },
    },
  });
  await assert.rejects(north.request(report(area(shell.slice(1)))), ValidationError);
  for (const ring of [
    [
      [0, 0],
      [1, 1],
      [1, 0],
      [0, 1],
      [0, 0],
    ],
    [
      [0, 0],
      [1, 0],
      [2, 0],
      [0, 0],
    ],
  ])
    assert.equal((await north.request(report(area(ring)))).type, "refused");
  assert.equal(north.observation("A1", 12), undefined);
  const narrow = area(shell);
  narrow.location.uncertainty = { boundaryError: 1 };
  assert.equal((await north.request(report(narrow))).type, "accepted");
  const open = north.observation("A1", 12).region;
  assert.equal(open.height, "ground");
  assert.ok(
    open.outline.coordinates[0].some(
      ([x, y]) => x > 0.0003 && x < 0.0007 && y < 0.0004 && y > 0.0003,
    ),
  );
  assert.equal((await north.request(report(area(shell)))).type, "accepted");
  const { measurement, region } = north.observation("A1", 12);
  assert.deepEqual(measurement, area(shell));
  assert.deepEqual(region.height, { minimum: 0, maximum: 0 });
  assert.equal(region.outline.coordinates.length, 1);
  const [ring] = region.outline.coordinates;
  assert.deepEqual(ring[0], ring.at(-1));
  assert.ok(ring.every(([x, y]) => x < 0 || x > 0.001 || y < 0 || y > 0.001));
  for (const [i, delta] of [
    [0, 0.000044916],
    [1, 0.000045218],
  ]) {
    const values = ring.map((p) => p[i]);
    assert.ok(Math.abs(Math.min(...values) + delta) < 1e-8);
    assert.ok(Math.abs(Math.max(...values) - 0.001 - delta) < 1e-8);
  }
});

test("Authenticated observation updates, HTTPS history and replay agree with attributed Run entries", async (t) => {
  const frames = capture(t);
  const f = fixture(t);
  const gate = Promise.withResolvers();
  const password = "private password";
  const { url } = await f.start(true, {
    mode: "normal",
    initialAdmin: { username: "owner", password },
    heightAt: async ({ longitude, latitude }) => {
      await gate.promise;
      return polar([longitude, latitude])[1] === 0 ? 70 : 90;
    },
  });
  const admin = await resume(url, "Private desk", await login(url, "owner", password));
  t.after(admin.close);
  await admin.request({
    type: "createAccount",
    requestId: "add",
    username: "watcher",
    role: "observer",
    password,
  });
  const observer = await resume(url, "Private viewer", await login(url, "watcher", password));
  t.after(observer.close);
  const { key } = await admin.request({
    type: "createKey",
    requestId: "key",
    kind: "gateway",
    label: "Private label",
  });
  const identity = { kind: "gateway", name: "North", key };
  const north = await connect(url, identity);
  t.after(north.close);
  const gatewayFrames = frames.at(-1);
  const register = { type: "register", asset, requestId: "reg" };
  await north.request(register);
  await north.request({
    ...register,
    asset: { ...asset, description: { ...asset.description, reports: ["position"] } },
  });
  assert.equal((await north.request(report({ ...first, sourceId: "A2" }, "A2"))).type, "refused");
  for (const client of [admin, observer])
    assert.equal((await client.request(report(first))).type, "refused");
  const live = [];
  for (const [i, location] of locations.slice(0, 5).entries()) {
    const measurement = { ...first, location, thread: i + 1 };
    const position = {
      report: "position",
      position: { longitude: i, latitude: 0 },
      measuredAt: examples[1].observedAt,
    };
    const moved = Promise.withResolvers();
    const stop = observer.watchAsset("A1", moved.resolve);
    const replies = await Promise.all([
      north.request(report(measurement)),
      north.request({ ...report(position), requestId: "move" }),
    ]);
    assert.ok(replies.every((r) => r.type === "accepted"));
    assert.deepEqual((await moved.promise).reports, [position]);
    stop();
    const sighting = observer.observation("A1", i + 1);
    assert.deepEqual(sighting.measurement, measurement);
    assert.deepEqual(await observer.sightings("A1", i + 1), [sighting]);
    assert.deepEqual(await north.sightings("A1", i + 1), [sighting]);
    live.push(sighting);
  }
  assert.deepEqual(live[4].region.height, { minimum: 19, maximum: 23 });
  const changed = Promise.withResolvers();
  observer.watchObservation("A1", 2, changed.resolve);
  gate.resolve();
  const refined = await changed.promise;
  assert.deepEqual(refined.measurement, live[1].measurement);
  assert.equal(refined.receivedAt, live[1].receivedAt);
  assert.equal(polar(refined.region.outline.coordinates[0][1])[1], 5);
  assert.deepEqual(await observer.sightings("A1", 2), [refined]);
  assert.deepEqual(await north.sightings("A1", 2), [refined]);
  assert.deepEqual(north.observation("A1", 2), refined);
  const path = url + "/runs/" + north.run + "/observations/A1/2";
  assert.equal((await fetch(path)).status, 401);
  const history = await (await fetch(path, { headers: { authorization: "Bearer " + key } })).json();
  assert.deepEqual(history, { run: north.run, sourceId: "A1", thread: 2, sightings: [refined] });
  assert.doesNotMatch(
    JSON.stringify([history, gatewayFrames.map((f) => f.fromCore)]),
    /Private|owner|watcher|admin|actor|activityCount/,
  );
  const log = readFileSync(join(f.data, north.run + ".jsonl"), "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.ok(log.every(isEntry));
  assert.deepEqual(
    log.filter((e) => e.type === "observed"),
    live.map((s) => ({ type: "observed", source: "A1", actor: north.session, ...s })),
  );
  const decisions = log.filter((e) => e.type === "refined");
  assert.deepEqual(decisions, [
    {
      type: "refined",
      source: "core",
      actor: "core",
      sourceId: "A1",
      thread: 2,
      observedAt: first.observedAt,
      decidedAt: decisions[0].decidedAt,
      region: refined.region,
    },
  ]);
  assert.ok(decisions[0].decidedAt > refined.receivedAt);
  assert.ok(!JSON.stringify(log).includes(key));
  assert.ok(!JSON.stringify(log).includes(password));
  live[1] = refined;
  for (const client of [north, admin, observer]) client.close();
  const back = await connect((await f.restart({ mode: "normal" })).url, identity);
  t.after(back.close);
  assert.equal((await back.request(recover)).lastThread, 5);
  assert.deepEqual(back.picture().observations, live);
  for (const s of live) assert.deepEqual(await back.sightings("A1", s.measurement.thread), [s]);
  assert.equal(back.asset("A1").reports[0].position.longitude, 4);
});

test("Core and client both identify open rings and the connection still accepts a corrected report", async (t) => {
  const { north, url } = await setup(t);
  const location = structuredClone(locations[4]);
  location.geometry.coordinates[0].pop();
  const malformed = report({ ...first, location });
  await assert.rejects(
    north.request(malformed),
    (error) => error instanceof ValidationError && /coordinates/.test(error.message),
  );
  const wire = new WebSocket(url.replace("https", "wss"));
  t.after(() => wire.close());
  await once(wire, "open");
  const messages = on(wire, "message");
  async function exchange(input) {
    wire.send(JSON.stringify(input));
    return JSON.parse((await messages.next()).value[0].data);
  }
  await exchange({ type: "connect", kind: "gateway", name: "Other", version: 1 });
  const reply = await exchange(malformed);
  assert.equal(reply.type, "refused");
  assert.match(reply.reason, /coordinates/);
  assert.equal(
    (await exchange({ type: "register", asset, requestId: "new" })).records.assets[0].id,
    "A2",
  );
  assert.equal(JSON.parse((await messages.next()).value[0].data).type, "accepted");
  const corrected = report({ ...first, sourceId: "A2", location: locations[4] }, "A2");
  assert.deepEqual(
    (await exchange(corrected)).records.observations[0].measurement,
    corrected.measurement,
  );
});

test("Positions pass the full wedge while terrain resolves each ray to its first crossing", async (t) => {
  const gate = Promise.withResolvers();
  const samples = [];
  const { north, desk } = await setup(t, async ({ longitude, latitude }) => {
    await gate.promise;
    const [angle, distance] = polar([longitude, latitude]);
    samples.push([angle, distance]);
    if (distance === 30 && angle > 50) return 100;
    return distance >= 40 ? 85 : 75;
  });
  for (const [thread, sensor] of ["camera", "thermal", "lidar", "radar", "human"].entries()) {
    const measurement = { ...first, thread: thread + 1, sensor, location: locations[1] };
    const updates = [];
    const done = Promise.withResolvers();
    desk.watchObservation("A1", measurement.thread, (s) => {
      updates.push(s);
      if (updates.length === 2) done.resolve(s);
    });
    assert.equal((await north.request(report(measurement))).type, "accepted");
    if (!thread) {
      const moved = Promise.withResolvers();
      desk.watchAsset("A1", moved.resolve);
      const position = {
        report: "position",
        measuredAt: first.observedAt,
        position: { latitude: 1, longitude: 2 },
      };
      await north.request(report(position));
      assert.deepEqual((await moved.promise).reports, [position]);
      assert.equal(updates.length, 1);
      gate.resolve();
    }
    const refined = await done.promise;
    assert.equal(refined.receivedAt, updates[0].receivedAt);
    assert.deepEqual(refined.measurement, measurement);
    assert.deepEqual(
      updates[0].region.outline.coordinates[0].slice(1, -1).map(polar),
      [55, 54, 53, 52, 51, 50, 49, 48, 47].map((a) => [a, 500]),
    );
    assert.deepEqual(
      refined.region.outline.coordinates[0].slice(1, -1).map(polar),
      [55, 54, 53, 52, 51, 50, 49, 48, 47].map((a) => [a, a > 50 ? 22 : 35]),
    );
    assert.deepEqual(await desk.sightings("A1", measurement.thread), [refined]);
  }
  assert.deepEqual(samples.filter(([a]) => a === 55).slice(0, 3), [
    [55, 10],
    [55, 20],
    [55, 30],
  ]);
});

test("Clear terrain, missing heights and sensors that see through hills keep their full wedge", async (t) => {
  const { north, f } = await setup(t, async ({ longitude, latitude }) => {
    const distance = polar([longitude, latitude])[1];
    if (distance === 0) return 10;
    if (distance === 10) return 20;
    if (distance === 20) return undefined;
    throw Error("Terrain unavailable");
  });
  for (const [sensor, maxRange, altitude] of [
    ["camera", 10, 20],
    ["thermal", 20, 30],
    ["human", 15, 30],
    ["rf", 10, 10],
    ["acoustic", 10, 10],
    ["other", 10, 10],
  ]) {
    const location = { ...locations[1], maxRange, origin: { ...locations[1].origin, altitude } };
    const measurement = { ...first, sensor, location };
    assert.equal((await north.request(report(measurement))).type, "accepted");
    const [s] = await north.sightings("A1", 12);
    assert.deepEqual(s.measurement, measurement);
    assert.equal(polar(s.region.outline.coordinates[0][1])[1], maxRange);
  }
  assert.doesNotMatch(readFileSync(join(f.data, north.run + ".jsonl"), "utf8"), /"refined"/);
});

test("A delayed uphill sighting starts at local ground and only refines history after replacement", async (t) => {
  const gate = Promise.withResolvers();
  const { north, desk, f, open } = await setup(t, async ({ longitude, latitude }) => {
    await gate.promise;
    return polar([longitude, latitude])[1] === 0 ? 42 : 43;
  });
  const origin = { longitude: -77.0365, latitude: 38.8977 };
  const bearing = { ...first, location: { ...locations[1], origin } };
  const latest = { ...examples[1], sourceId: "A1" };
  const current = [];
  const late = Promise.withResolvers();
  desk.watchObservation("A1", 12, (s) => current.push(s));
  desk.watchLateReport("A1", late.resolve);
  await north.request(report(bearing));
  await north.request(report(latest));
  gate.resolve();
  const { assetId, ...blocked } = await late.promise;
  assert.equal(assetId, "A1");
  assert.equal(current.length, 2);
  assert.equal(polar(current[0].region.outline.coordinates[0][1])[1], 500);
  assert.deepEqual(blocked.measurement, bearing);
  assert.equal(blocked.receivedAt, current[0].receivedAt);
  for (const point of blocked.region.outline.coordinates[0])
    assert.deepEqual(point, [origin.longitude, origin.latitude]);
  assert.deepEqual(current[1].measurement, latest);
  assert.deepEqual(desk.observation("A1", 12), current[1]);
  assert.deepEqual(await north.sightings("A1", 12), [blocked, current[1]]);
  desk.close();
  north.close();
  let queries = 0;
  const restart = await f.restart({ heightAt: async () => ++queries });
  const back = await open({ kind: "interface", name: "Desk", deviceId: "west" }, restart.url);
  assert.deepEqual(back.observation("A1", 12), current[1]);
  assert.deepEqual(await back.sightings("A1", 12), [blocked, current[1]]);
  assert.equal(queries, 0);
});

test("A ground-level ray crosses a dip and stops within the final partial step", async (t) => {
  const { north } = await setup(t, async ({ longitude, latitude }) => {
    const distance = polar([longitude, latitude])[1];
    return new Map([
      [0, 42],
      [10, 37],
      [15, 47],
    ]).get(distance);
  });
  const location = {
    ...locations[1],
    maxRange: 15,
    uncertainty: { bearingError: 1.2 },
    origin: { longitude: -77.0365, latitude: 38.8977 },
  };
  const done = Promise.withResolvers();
  const updates = [];
  north.watchObservation("A1", 12, (s) => {
    updates.push(s);
    if (updates.length === 2) done.resolve(s);
  });
  await north.request(report({ ...first, location }));
  const arc = (await done.promise).region.outline.coordinates[0].slice(1, -1);
  assert.equal(arc.length, 4);
  const angles = arc.map(([lon, lat]) => {
    const x = (lon + 77.0365) * 86750;
    const y = (lat - 38.8977) * 111015;
    assert.ok(Math.abs(Math.hypot(x, y) - 12.5) < 0.01);
    return Math.round((Math.atan2(x, y) * 1800) / Math.PI) / 10;
  });
  assert.deepEqual(angles, [52.2, 51.4, 50.6, 49.8]);
});

test("Terrain for a superseded measurement cannot change its same-time correction", async (t) => {
  const gate = Promise.withResolvers();
  const { north, desk, f } = await setup(t, async () => {
    await gate.promise;
    return 90;
  });
  const bearing = { ...first, location: locations[1] };
  const correction = { ...bearing, sensor: "rf" };
  await north.request(report(bearing));
  await north.request(report(correction));
  const corrected = north.observation("A1", 12);
  const next = Promise.withResolvers();
  desk.watchObservation("A1", 13, next.resolve);
  gate.resolve();
  await north.request(report({ ...bearing, thread: 13 }));
  await next.promise;
  assert.deepEqual(await desk.sightings("A1", 12), [corrected]);
  assert.deepEqual(desk.observation("A1", 12), corrected);
  const log = readFileSync(join(f.data, north.run + ".jsonl"), "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.deepEqual(
    log.filter((entry) => entry.type === "refined").map((entry) => entry.thread),
    [13],
  );
});

test("Area margins shrink existing holes until collapse, including in history and replay", async (t) => {
  const { north, desk, f, open } = await setup(t);
  const square = (a, b) => [
    [a, a],
    [b, a],
    [b, b],
    [a, b],
    [a, a],
  ];
  const geometry = {
    type: "Polygon",
    coordinates: [square(0, 0.01), square(0.004, 0.006).reverse()],
  };
  const live = [];
  for (const [thread, boundaryError] of [
    [1, 0],
    [2, 10],
    [3, 120],
  ]) {
    const location = { form: "area", geometry, uncertainty: { boundaryError } };
    assert.equal((await north.request(report({ ...first, thread, location }))).type, "accepted");
    const sighting = north.observation("A1", thread);
    const rings = sighting.region.outline.coordinates;
    assert.equal(rings.length, thread === 3 ? 1 : 2);
    if (thread === 1) assert.deepEqual(rings, geometry.coordinates);
    if (thread === 2) assert.ok(rings[1].every(([x]) => x > 0.004 && x < 0.006));
    assert.deepEqual(await desk.sightings("A1", thread), [sighting]);
    live.push(sighting);
  }
  north.close();
  desk.close();
  const back = await open(
    { kind: "interface", name: "Desk", deviceId: "west" },
    (await f.restart()).url,
  );
  for (const s of live) assert.deepEqual(back.observation("A1", s.measurement.thread), s);
});

test("A range across the North Pole closes both rings and leaves the connection usable", async (t) => {
  const { north } = await setup(t);
  const location = {
    form: "range",
    origin: { latitude: 89.9999, longitude: 0 },
    distance: 5000,
    uncertainty: { distanceError: 0 },
  };
  const sighting = { ...first, sensor: "rf", location };
  assert.equal((await north.request(report(sighting))).type, "accepted");
  const rings = north.observation("A1", first.thread).region.outline.coordinates;
  assert.equal(rings.length, 2);
  for (const ring of rings) assert.deepEqual(ring.at(-1), ring[0]);
  assert.equal((await north.request(report({ ...first, thread: 13 }))).type, "accepted");
});

test("The report API requires both elevation and margin on the bearing form", async (t) => {
  const { north } = await setup(t);
  const flat = locations[1];
  const angled = locations[5];
  for (const location of [
    { ...flat, elevation: 0 },
    { ...flat, uncertainty: angled.uncertainty },
    { ...angled, elevation: -91 },
    { ...angled, elevation: 91 },
    { ...angled, uncertainty: { bearingError: 4, elevationError: -1 } },
    { ...locations[2], elevation: 1 },
  ])
    await assert.rejects(north.request(report({ ...first, location })), ValidationError);
  for (const elevation of [-90, 0, 90]) {
    const measurement = { ...first, location: { ...angled, elevation } };
    assert.equal((await north.request(report(measurement))).type, "accepted");
    assert.deepEqual(north.observation("A1", 12).measurement, measurement);
  }
});

const downhill = {
  ...locations[5],
  maxRange: 100,
  elevation: -30,
  uncertainty: { bearingError: 1, elevationError: 15 },
};
const wedge = [
  [0, 0],
  [52, 100],
  [51, 100],
  [50, 100],
  [0, 0],
];
const slope = (_, distance) => 60 - distance / 10;
test("Looking downhill gives the full wedge first, then just the ground inside the cone", async (t) => {
  const gate = Promise.withResolvers();
  const { north, desk } = await setup(t, async ({ longitude, latitude }) => {
    await gate.promise;
    return slope(...polar([longitude, latitude]));
  });
  const location = downhill;
  const updates = [];
  const refined = Promise.withResolvers();
  desk.watchObservation("A1", 12, (s) => {
    updates.push(s);
    if (updates.length === 2) refined.resolve(s);
  });
  await north.request(report({ ...first, location }));
  assert.deepEqual(
    north.observation("A1", 12).region.outline.coordinates[0].map(polar).slice(1, -1),
    [
      [52, 100],
      [51, 100],
      [50, 100],
    ],
  );
  gate.resolve();
  const sighting = await refined.promise;
  assert.equal(sighting.receivedAt, updates[0].receivedAt);
  assert.deepEqual(sighting.measurement, updates[0].measurement);
});

function ridge(angle, distance) {
  if (!distance) return 60;
  if (angle === 52) return 60 - distance; // Below the cone.
  if (distance === 10) return 60;
  if (distance === 20) return 70; // Blocks everything below a slope of -1/2.
  return angle === 51 && distance >= 60 ? 60 : 20;
}

for (const [name, terrain, sensor, elevation, expected] of [
  // 20 m below the camera and descending 1 m per 10 m, the ground meets
  // -45° at 22.2 m and reaches 100 m line-of-sight range at 95.5 m.
  [
    "downhill",
    slope,
    "camera",
    -30,
    [
      [52, 96],
      [51, 96],
      [50, 96],
      [50, 22],
      [51, 22],
      [52, 22],
      [52, 96],
    ],
  ],
  [
    "partly over a ridge",
    ridge,
    "camera",
    -30,
    [
      [51, 75],
      [50, 20],
      [50, 15],
      [51, 15],
      [51, 75],
    ],
  ],
  [
    "one clear bearing",
    (a, d) => ridge(a === 50 ? 52 : a, d),
    "camera",
    -30,
    [
      [51, 75],
      [51, 15],
      [51, 75],
      [51, 75],
    ],
  ],
  ["sky", slope, "camera", 45, wedge],
  ["missing terrain", (a, d) => (d === 40 ? undefined : slope(a, d)), "camera", -30, wedge],
  ...["rf", "acoustic", "other"].map((sensor) => [sensor, slope, sensor, -30, wedge]),
]) {
  test(`The recorded ground outline survives late arrival, joining and restart: ${name}`, async (t) => {
    const { north, desk, open, f } = await setup(t, async ({ longitude, latitude }) =>
      terrain(...polar([longitude, latitude])),
    );
    const measurement = { ...first, sensor, location: { ...downhill, elevation } };
    const latest = { ...measurement, observedAt: examples[1].observedAt };
    const live = [];
    const late = [];
    desk.watchObservation("A1", 12, (s) => live.push(s));
    desk.watchLateReport("A1", (s) => late.push(s));
    for (const sighting of [latest, measurement])
      assert.equal((await north.request(report(sighting))).type, "accepted");
    await desk.request({ type: "service", requestId: "sync" });
    for (const changes of [live, late]) {
      assert.deepEqual(changes[0].region.outline.coordinates[0].map(polar), wedge);
      assert.deepEqual(changes.at(-1).region.outline.coordinates[0].map(polar), expected);
      assert.equal(changes.length, expected === wedge ? 1 : 2);
    }
    const { assetId, ...earlier } = late.at(-1);
    assert.equal(assetId, "A1");
    assert.deepEqual(earlier.measurement, measurement);
    assert.deepEqual(live.at(-1).measurement, latest);
    assert.deepEqual(earlier.region, live.at(-1).region);
    async function check(client) {
      assert.deepEqual(client.observation("A1", 12), live.at(-1));
      assert.deepEqual(await client.sightings("A1", 12), [earlier, live.at(-1)]);
    }
    const identity = { kind: "interface", name: "Fresh", deviceId: "east" };
    const fresh = await open(identity);
    await check(desk);
    await check(fresh);
    for (const client of [north, desk, fresh]) client.close();
    await check(await open(identity, (await f.restart({ heightAt: async () => 80 })).url));
  });
}
