import { capture, save } from "./capture.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { connect } from "@atlas-field-systems/client";
import { fixture } from "./fixture.js";

const rover = {
  name: "Scout",
  description: { type: "rover", commands: [], reports: ["position"], settings: [], limits: {} },
  availableCommands: [],
};
test("Watch a rover move and fetch its trail", async (t) => {
  const connections = capture(t);
  const { start, data } = fixture(t);
  const { url } = await start();
  const gateway = await connect(url, { kind: "gateway", name: "North" });
  t.after(gateway.close);
  assert.equal(gateway.session.id, "G1");
  const registered = await gateway.request({ type: "register", requestId: "scout", asset: rover });
  assert.deepEqual(registered, {
    type: "accepted",
    requestId: "scout",
    assetId: "A1",
    lastThread: 0,
  });
  assert.deepEqual(gateway.asset("A1").description, rover.description);
  assert.deepEqual(gateway.gateway("G1").assetIds, ["A1"]);
  const one = {
    report: "position",
    measuredAt: "2026-12-25T10:00:03.100Z",
    position: { latitude: 35, longitude: -81, altitude: 0 },
    heading: 0,
  };
  const two = {
    report: "position",
    measuredAt: "2026-12-25T10:00:04.100Z",
    position: { latitude: 35.001, longitude: -81 },
  };
  function send(point, n) {
    return gateway.request({
      type: "report",
      assetId: "A1",
      requestId: "r" + n,
      reportId: "fix" + n,
      measurement: point,
    });
  }
  function next(client) {
    return new Promise((resolve) => {
      const stop = client.watchAsset("A1", () => {
        stop();
        resolve(client.asset("A1").reports);
      });
    });
  }
  const first = next(gateway);
  assert.deepEqual(await send(one, 1), { type: "accepted", requestId: "r1" });
  assert.deepEqual(await first, [one]);
  async function joinInterface(deviceId) {
    const client = await connect(url, { kind: "interface", name: "Desk", deviceId });
    t.after(client.close);
    assert.equal(client.run, gateway.run);
    assert.equal(client.mode, "open");
    assert.deepEqual(client.session, {
      kind: "interface",
      name: "Desk",
      id: deviceId,
      role: "admin",
    });
    return client;
  }
  const early = await joinInterface("east");
  assert.deepEqual(early.asset("A1").reports, [one]);
  const both = Promise.all([next(gateway), next(early)]);
  await send(two, 2);
  assert.deepEqual(await both, [[two], [two]]);
  const late = await joinInterface("west");
  assert.deepEqual(
    late.picture().assets.map((a) => a.id),
    ["A1"],
  );
  assert.deepEqual(
    late.picture().gateways.map((g) => g.id),
    ["G1"],
  );
  assert.deepEqual(late.asset("A1").reports, [two]);
  const trail = await late.trail("A1");
  assert.deepEqual(
    trail.points.map((p) => p.measurement),
    [one, two],
  );
  const third = Promise.all([next(gateway), next(early), next(late)]);
  const three = {
    ...two,
    measuredAt: "2026-12-25T10:00:06.100Z",
    position: { latitude: 35.002, longitude: -81 },
  };
  await send(three, 3);
  assert.deepEqual(await third, [[three], [three], [three]]);
  assert.equal(trail.points.length, 2);
  const entries = readFileSync(join(data, gateway.run + ".jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    entries.map((e) => e.type),
    [
      "started",
      "connected",
      "registered",
      "measured",
      "connected",
      "measured",
      "connected",
      "measured",
    ],
  );
  assert.deepEqual(entries[6].actor, late.session);
  const reports = entries.filter((e) => e.type === "measured");
  assert.deepEqual(
    reports.map((e) => e.measurement),
    [one, two, three],
  );
  assert.deepEqual(
    reports.map((e) => e.source),
    ["A1", "A1", "A1"],
  );
  for (const entry of reports) assert.deepEqual(entry.actor, gateway.session);
  assert.deepEqual(
    trail.points.map((p) => p.receivedAt),
    ["2026-12-25T10:00:04.000Z", "2026-12-25T10:00:06.000Z"],
  );
  assert.equal(connections.length, 3);
  assert.deepEqual(connections[2][1].fromCore.records.assets[0].reports, [two]);
  assert.deepEqual(connections[2][2].fromCore.records.assets[0].reports, [three]);
  if (process.env.ATLAS_EVIDENCE)
    save(process.env.ATLAS_EVIDENCE, connections, trail, data, gateway.run);
});
