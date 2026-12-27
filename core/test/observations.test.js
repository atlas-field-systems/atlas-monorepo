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
async function setup(t) {
  const f = fixture(t);
  const { url } = await f.start();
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
  const password = "private password";
  const { url } = await f.start(true, {
    mode: "normal",
    initialAdmin: { username: "owner", password },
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
  for (const [i, location] of locations.entries()) {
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
  const path = url + "/runs/" + north.run + "/observations/A1/1";
  assert.equal((await fetch(path)).status, 401);
  const history = await (await fetch(path, { headers: { authorization: "Bearer " + key } })).json();
  assert.deepEqual(history, { run: north.run, sourceId: "A1", thread: 1, sightings: [live[0]] });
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
  assert.ok(!JSON.stringify(log).includes(key));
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
