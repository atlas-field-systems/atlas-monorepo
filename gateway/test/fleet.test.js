import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { field, issue, launch, untilAsset } from "./fixture.js";

test("A native rover converts height above its base and refreshes availability", async t => {
  const { desk, file, dir, trust } = await field(t);
  const east = await desk("east");
  const native = launch(t, "test/native.js", file);
  const { assetId } = await native.wait("assigned");
  const scout = await untilAsset(east, assetId, a => a.reports.length);
  assert.deepEqual(scout.reports[0].position, { latitude: 35.1, longitude: -81, altitude: 122.5 });
  assert.deepEqual(scout.description, {
    type: "rover", commands: ["move-to"], reports: ["position", "battery"],
    settings: ["pause"], limits: { maxAltitude: 140 },
  });
  assert.deepEqual(scout.availability, ["move-to"]);
  native.child.stdin.write("limit");
  await untilAsset(east, assetId, a => !a.availability.length);
  native.child.kill();
  await native.closed;
  await untilAsset(east, assetId, a => a.contact.status === "no");
  const reply = await east.request({
    type: "command", requestId: "away", assetId,
    action: { command: "move-to", position: { latitude: 35, longitude: -81 } },
  });
  assert.equal(reply.type, "accepted");
  const returned = launch(t, "--import", "./test/wire.js", "test/native.js", file, "changed");
  assert.equal((await returned.wait("assigned")).assetId, assetId);
  const resumed = await untilAsset(east, assetId, a => a.availability.length);
  assert.deepEqual(resumed.description, scout.description);
  assert.deepEqual(resumed.availability, ["move-to"]);
  const { frame } = await returned.wait(row => row.frame?.tasks);
  assert.equal(frame.tasks[0].id, reply.taskId);

  const other = join(dir, "basic");
  issue(trust, other, "basic");
  const basic = launch(t, "test/native.js", other, "basic");
  const id = (await basic.wait("assigned")).assetId;
  const asset = await untilAsset(east, id, a => a.contact.status === "yes");
  assert.deepEqual(asset.description, {
    type: "rover", commands: [], reports: ["position"], settings: [], limits: {},
  });
  const pause = await east.request({
    type: "setting", requestId: "pause", assetId: id, setting: { setting: "pause", value: true },
  });
  assert.equal(pause.type, "refused");
});

test("Twenty independent trails survive a drop, a refused declaration and a kill", async t => {
  const { desk, dir, trust } = await field(t);
  const east = await desk("east");
  const files = Array.from({ length: 20 }, (_, i) => {
    const file = join(dir, "file-" + i);
    issue(trust, file, "vehicle-" + i);
    return file;
  });
  const rovers = await Promise.all(files.map(async (file, i) => {
    const name = "Scout " + i;
    const rover = launch(t, "--import", "./test/wire.js", "--import", "./test/drive.js", "dist/atlas-rover.mjs", "--file", file, "--name", name);
    const { assetId } = await rover.wait("assigned");
    const asset = await untilAsset(east, assetId, a => a.reports.length);
    assert.equal(asset.name, name);
    return { ...rover, assetId };
  }));
  assert.equal(new Set(rovers.map(r => r.assetId)).size, 20);
  const visitor = join(dir, "bad");
  issue(trust, visitor, "guest");
  const dropped = launch(t, "test/visitor.js", visitor, "drop");
  assert.equal((await dropped.closed)[0], 0);
  for (const key of ["submarine", "dive", "depth", "zoom", "maxDepth"]) {
    const bad = launch(t, "test/visitor.js", visitor, key);
    assert.equal((await bad.closed)[0], 1);
    assert.match(bad.log.at(-1).reason, new RegExp(key));
    assert.equal(east.picture().assets.length, 20);
  }
  rovers[1].child.stdin.write("disconnect");
  await untilAsset(east, rovers[1].assetId, a => a.contact.status === "no");
  await untilAsset(east, rovers[1].assetId, a => a.contact.status === "yes");
  rovers[0].child.kill("SIGKILL");
  await untilAsset(east, rovers[0].assetId, a => a.contact.status === "no");
  await Promise.all(rovers.map(async (rover, i) => {
    if (i) {
      rover.child.stdin.write("step");
      const asset = await untilAsset(east, rover.assetId, a => a.reports[0].position.latitude !== 35);
      assert.equal(asset.contact.status, "yes");
    }
    const points = (await east.trail(rover.assetId)).points;
    assert.equal(points.length, i ? 2 : 1);
    assert.deepEqual(points.map(p => p.measurement), rover.log.filter(r => r.event === "measured").map(r => r.measurement));
  }));
});
