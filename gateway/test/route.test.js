import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { field, launch } from "./fixture.js";

test("A discovered rover registers, establishes contact and moves in an open Run", async t => {
  const { desk, data, gateway, file } = await field(t);
  const early = await desk("east");
  assert.equal(early.mode, "open");
  const contact = [];
  const moved = new Promise(resolve => early.watchAsset("A1", asset => {
    contact.push(asset.contact.status);
    if (asset.reports.length) resolve(asset);
  }));
  const rover = launch(t, "--import", "./test/drive.js", "dist/atlas-rover.mjs", "--file", file, "--name", "Scout");
  const assigned = await rover.wait("assigned");
  assert.deepEqual([assigned.run, assigned.assetId, assigned.lastThread], [early.run, "A1", 0]);
  const scout = await moved;
  assert.deepEqual(contact, ["unknown", "yes", "yes", "yes"]);
  assert.deepEqual(early.gateway("G1").assetIds, ["A1"]);
  assert.equal(scout.name, "Scout");
  assert.deepEqual(scout.description, {
    type: "rover", reports: ["position", "setting"], settings: ["pause"], commands: ["move-to", "return-home"], limits: {},
  });
  assert.deepEqual(scout.availability, ["move-to", "return-home"]);
  assert.deepEqual(scout.reports[0].position, { latitude: 35, longitude: -81 });

  const live = [scout.reports[0]];
  async function advance(...clients) {
    const updates = clients.map(client => new Promise(resolve => {
      const stop = client.watchAsset("A1", asset => {
        stop();
        resolve(asset.reports[0]);
      });
    }));
    rover.child.stdin.write("step");
    await rover.wait("measured");
    await gateway.wait("forwarded");
    const [fix, ...others] = await Promise.all(updates);
    for (const other of others) assert.deepEqual(other, fix);
    live.push(fix);
  }
  await rover.wait("measured");
  await gateway.wait("forwarded");
  await advance(early);
  assert.notDeepEqual(live[0].position, live[1].position);
  const late = await desk("west");
  const firstPicture = late.picture();
  assert.deepEqual(firstPicture.assets[0].reports, [live[1]]);
  const [history] = await Promise.all([late.trail("A1"), advance(early, late)]);
  assert.deepEqual(history.points.slice(0, 2).map(p => p.measurement), live.slice(0, 2));
  await advance(early, late);
  const trail = await late.trail("A1");
  const measured = rover.log.filter(row => row.event === "measured");
  assert.equal(measured.length, 4);
  assert.deepEqual(live, measured.map(row => row.measurement));
  assert.deepEqual(trail.points.map(p => p.measurement), live);
  assert.deepEqual(live.at(-1).position, { latitude: 35.00002, longitude: -80.99999 });

  const core = readFileSync(join(data, "diagnostics.log"), "utf8").trim().split("\n").map(JSON.parse);
  const { reportId } = measured[1];
  const forwarded = gateway.log.find(row => row.reportId === reportId);
  const accepted = core.find(row => row.reportId === reportId);
  assert.ok(forwarded && accepted);
  assert.equal(accepted.measuredAt, measured[1].measurement.measuredAt);
  for (const time of [measured[1].at, forwarded.receivedAt, forwarded.forwardedAt, accepted.receivedAt])
    assert.equal(new Date(time).toISOString(), time);

  const { localId, key } = JSON.parse(readFileSync(file, "utf8"));
  const runLog = readFileSync(join(data, early.run + ".jsonl"), "utf8");
  const observed = JSON.stringify([rover.log, gateway.log, core, firstPicture, trail, runLog]);
  for (const privateValue of [localId, key])
    assert.ok(!observed.includes(privateValue), "File contents must stay private");

  if (process.env.ATLAS_EVIDENCE) {
    const dir = process.env.ATLAS_EVIDENCE;
    mkdirSync(dir, { recursive: true });
    const write = (file, value) => writeFileSync(join(dir, file), JSON.stringify(value, null, 2) + "\n");
    write("rover.json", rover.log);
    write("gateway.json", gateway.log);
    write("core.json", core);
    write("live.json", live);
    write("first-picture.json", firstPicture);
    write("trail.json", trail);
    write("trace.json", { rover: measured[1], gateway: forwarded, core: accepted });
    console.log(`Matched all four Positions. Trace ${reportId} in gateway/${dir}/trace.json`);
  }
});
