import { on, once } from "node:events";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isEntry } from "@atlas-field-systems/api";
import { connect, login, resume, ValidationError } from "@atlas-field-systems/client";
import { fixture } from "./fixture.js";
import { capture } from "./capture.js";

const desk = { kind: "interface", name: "West", deviceId: "desk" };
const point = {
  label: "Entrance",
  colour: "green",
  note: "Pedestrians",
  geometry: { type: "Point", coordinates: [-77, 38] },
};
async function accept(client, type, fields) {
  const reply = await client.request({ type, requestId: type, ...fields });
  assert.equal(reply.type, "accepted", reply.reason);
  return reply;
}

test("Open Run credits the originating Interface and publishes the point before notifying readers", async (t) => {
  const { url } = await fixture(t).start();
  const writer = await connect(url, desk);
  t.after(writer.close);
  const reader = await connect(url, { ...desk, deviceId: "east" });
  t.after(reader.close);
  const { promise, resolve } = Promise.withResolvers();
  reader.watchFeature("M1", (record) => resolve([record, reader.feature("M1")]));
  const { featureId } = await accept(writer, "createFeature", { feature: point });
  assert.equal(featureId, "M1");
  const [event] = (await reader.activity()).filter((e) => e.type === "featureCreated");
  assert.deepEqual(event.actor, writer.session);
  const feature = {
    ...point,
    id: "M1",
    attribution: { createdBy: "desk", createdAt: event.decidedAt },
  };
  assert.deepEqual(await promise, [feature, feature]);
  assert.deepEqual(writer.picture().features, [feature]);
  const gateway = await connect(url, { kind: "gateway", name: "North" });
  t.after(gateway.close);
  const shared = { ...point, id: "M1", createdAt: event.decidedAt };
  assert.deepEqual(gateway.feature("M1"), shared);
  assert.deepEqual(await gateway.featureHistory("M1"), [
    { type: "featureCreated", decidedAt: event.decidedAt, feature: shared },
  ]);
});

const line = {
  label: "Path",
  colour: "purple",
  geometry: {
    type: "LineString",
    coordinates: [
      [0, 0],
      [1, 1],
    ],
  },
};
const polygon = {
  label: "Station",
  colour: "orange",
  geometry: {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 0],
      ],
    ],
  },
};
const normal = { mode: "normal", initialAdmin: { username: "chief", password: "test secret" } };
async function sign(t, url, username) {
  const token = await login(url, username, normal.initialAdmin.password);
  const peer = await resume(url, username + " tablet", token);
  t.after(peer.close);
  return peer;
}

test("Operator and Admin replace each other's drawings in acceptance order and retain deletion history", async (t) => {
  const f = fixture(t);
  const { url } = await f.start(true, normal);
  const admin = await sign(t, url, "chief");
  for (const [username, role] of [
    ["pat", "operator"],
    ["lee", "observer"],
  ])
    await accept(admin, "createAccount", {
      username,
      role,
      password: normal.initialAdmin.password,
    });
  const operator = await sign(t, url, "pat");
  const observer = await sign(t, url, "lee");
  const featureId = "M1";
  const seen = [];
  observer.watchFeature(featureId, (record) => seen.push(record));
  await accept(operator, "createFeature", { feature: point });
  const { attribution } = operator.feature(featureId);
  assert.equal(attribution.createdBy, "pat");
  const record = (feature) => ({ ...feature, id: featureId, attribution });
  for (const [type, fields] of [
    ["createFeature", { feature: line }],
    ["replaceFeature", { featureId, feature: line }],
    ["deleteFeature", { featureId }],
  ]) {
    const reply = await observer.request({ type, requestId: type, ...fields });
    assert.equal(reply.type, "refused");
  }
  await accept(admin, "replaceFeature", { featureId, feature: line });
  await accept(operator, "replaceFeature", { featureId, feature: polygon });
  const fresh = await sign(t, url, "lee");
  assert.deepEqual(fresh.feature(featureId), record(polygon));
  await accept(admin, "deleteFeature", { featureId });
  await accept(observer, "service");
  const events = (await observer.activity()).filter((e) => e.feature);
  assert.deepEqual(
    events.map((e) => [e.type, e.actor.username]),
    [
      ["featureCreated", "pat"],
      ["featureReplaced", "chief"],
      ["featureReplaced", "pat"],
      ["featureDeleted", "chief"],
    ],
  );
  assert.equal(events[0].decidedAt, attribution.createdAt);
  const deleted = { id: featureId, attribution, deletedAt: events[3].decidedAt };
  assert.deepEqual(seen, [record(point), record(line), record(polygon), deleted]);
  assert.deepEqual(
    events.map((e) => e.feature),
    seen,
  );
  assert.deepEqual(observer.feature(featureId), deleted);
  assert.deepEqual(await observer.featureHistory(featureId), events);
  assert.deepEqual(await operator.featureHistory(featureId), events);
  const entries = readFileSync(join(f.data, admin.run + ".jsonl"), "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.ok(entries.every(isEntry));
  assert.deepEqual(
    entries.filter((e) => e.feature),
    events,
  );
  assert.doesNotMatch(JSON.stringify(entries), /test secret|password|token|ticket/);
  const other = await accept(admin, "createFeature", { feature: polygon });
  assert.equal(other.featureId, "M2");
  await accept(operator, "deleteFeature", { featureId: "M2" });
});

test("Gateway sees operational revisions only across live, fresh and HTTPS views", async (t) => {
  const frames = capture(t);
  const { url } = await fixture(t).start(true, normal);
  const admin = await sign(t, url, "chief");
  const key = async (label) => (await accept(admin, "createKey", { kind: "gateway", label })).key;
  const gateway = await connect(url, { kind: "gateway", name: "North", key: await key("North") });
  t.after(gateway.close);
  const featureId = "M1";
  const seen = [];
  gateway.watchFeature(featureId, (record) => seen.push(record));
  await accept(admin, "createFeature", { feature: line });
  for (const [type, fields] of [
    ["createFeature", { feature: line }],
    ["replaceFeature", { featureId, feature: point }],
    ["deleteFeature", { featureId }],
  ]) {
    const reply = await gateway.request({ type, requestId: type, ...fields });
    assert.equal(reply.type, "refused");
  }
  await accept(admin, "replaceFeature", { featureId, feature: point });
  const fresh = await connect(url, { kind: "gateway", name: "South", key: await key("South") });
  t.after(fresh.close);
  const createdAt = admin.feature(featureId).attribution.createdAt;
  const record = (data) => ({ id: featureId, createdAt, ...data });
  assert.deepEqual(fresh.feature(featureId), record(point));
  await accept(admin, "deleteFeature", { featureId });
  await gateway.request({ type: "service", requestId: "barrier" });
  const deleted = record({ deletedAt: admin.feature(featureId).deletedAt });
  assert.deepEqual(seen, [record(line), record(point), deleted]);
  const changes = (await admin.activity()).filter((e) => e.feature);
  assert.deepEqual(await admin.featureHistory(featureId), changes);
  assert.deepEqual(
    await gateway.featureHistory(featureId),
    changes.map(({ type, decidedAt }, i) => ({
      type,
      decidedAt,
      feature: seen[i],
    })),
  );
  assert.equal((await fetch(url + "/runs/" + admin.run + "/features/M1")).status, 401);
  await assert.rejects(gateway.activity(), /403/);
  assert.doesNotMatch(JSON.stringify(frames.slice(1)), /chief|tablet|attribution|createdBy|actor/);
});

test("Core refuses malformed and degenerate drawings without allocating or overwriting a feature", async (t) => {
  const { url } = await fixture(t).start();
  const client = await connect(url, desk);
  t.after(client.close);
  const wire = new WebSocket(url.replace("https", "wss"));
  t.after(() => wire.close());
  await once(wire, "open");
  const messages = on(wire, "message");
  async function exchange(input) {
    wire.send(JSON.stringify(input));
    for (;;) {
      const frame = JSON.parse((await messages.next()).value[0].data);
      if (frame.type === "snapshot" || frame.requestId === input.requestId) return frame;
    }
  }
  await exchange({ ...desk, deviceId: "raw", type: "connect", version: 1 });
  for (const feature of [
    { ...point, label: " " },
    { ...point, colour: "pink" },
    { ...point, id: "M99" },
    { ...point, attribution: { createdBy: "fake" } },
    { ...point, geometry: { type: "Point", coordinates: [181, 0] } },
    { ...line, geometry: { type: "LineString", coordinates: [[1, 1]] } },
    {
      ...polygon,
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [0, 1],
            [1, 1],
            [1, 0],
          ],
        ],
      },
    },
  ]) {
    const input = { type: "createFeature", requestId: "bad", feature };
    await assert.rejects(client.request(input), ValidationError);
    assert.equal((await exchange(input)).type, "refused");
  }
  const invalid = [
    {
      ...polygon,
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [1, 1],
            [0, 1],
            [1, 0],
            [0, 0],
          ],
        ],
      },
    },
    {
      ...line,
      geometry: {
        type: "LineString",
        coordinates: [
          [1, 1],
          [1, 1],
        ],
      },
    },
  ];
  for (const feature of invalid)
    assert.equal(
      (await client.request({ type: "createFeature", requestId: "bad", feature })).type,
      "refused",
    );
  const { featureId } = await exchange({
    type: "createFeature",
    requestId: "ok",
    feature: polygon,
  });
  assert.equal(featureId, "M1");
  for (const feature of invalid)
    assert.equal(
      (await client.request({ type: "replaceFeature", requestId: "bad", featureId, feature })).type,
      "refused",
    );
  assert.deepEqual(client.feature(featureId).geometry, polygon.geometry);
  assert.equal((await client.featureHistory(featureId)).length, 1);
});

test("Restart restores revisions and deletions, then Run end archives them and keeps the M counter", async (t) => {
  const f = fixture(t);
  const first = await connect((await f.start()).url, desk);
  t.after(first.close);
  const { run } = first;
  await accept(first, "createFeature", { feature: point });
  await accept(first, "createFeature", { feature: polygon });
  await accept(first, "replaceFeature", { featureId: "M1", feature: line });
  await accept(first, "deleteFeature", { featureId: "M2" });
  const picture = first.picture().features;
  const events = (await first.activity()).filter((e) => e.feature);
  first.close();
  const { url } = await f.restart();
  const restored = await connect(url, desk);
  t.after(restored.close);
  assert.equal(restored.run, run);
  assert.deepEqual(restored.picture().features, picture);
  assert.deepEqual(
    (await restored.activity()).filter((e) => e.feature),
    events,
  );
  for (const id of ["M1", "M2"])
    assert.deepEqual(
      await restored.featureHistory(id),
      events.filter((e) => e.feature.id === id),
    );
  const retry = await restored.request({
    type: "replaceFeature",
    featureId: "M2",
    feature: point,
    requestId: "retry",
  });
  assert.equal(retry.type, "refused");
  assert.equal((await accept(restored, "createFeature", { feature: line })).featureId, "M3");
  await accept(restored, "endRun", { run });
  restored.close();
  const next = await connect(url, desk);
  t.after(next.close);
  assert.notEqual(next.run, run);
  assert.equal(next.feature("M1"), undefined);
  assert.equal(next.feature("M2"), undefined);
  assert.equal(
    (await next.activity()).some((e) => e.feature),
    false,
  );
  await assert.rejects(next.featureHistory("M1"), /404/);
  assert.equal((await fetch(url + "/runs/" + run + "/features/M1")).status, 404);
  assert.equal((await accept(next, "createFeature", { feature: point })).featureId, "M4");
  const archived = readFileSync(join(f.data, "archives", run, run + ".jsonl"), "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.deepEqual(archived.filter((e) => e.feature).slice(0, 4), events);
});
