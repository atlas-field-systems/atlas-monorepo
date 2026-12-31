import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { field, issue, launch, untilAsset } from "./fixture.js";
import { move } from "./work.js";

for (const direction of process.env.ATLAS_EVIDENCE ? ["up"] : ["up", "down"]) {
  test("Five seconds of silence " + direction + " affects only Scout", { timeout: 25000 }, async t => {
    const { desk, file, dir, trust, gateway } = await field(t);
    const east = await desk("east");
    const second = join(dir, "second");
    issue(trust, second, "rover-2");
    const scout = launch(t, "--import", "./test/drive.js", "--import", "./test/relay.js",
      "--import", "./test/wire.js", "dist/atlas-rover.mjs", "--file", file);
    await scout.wait("assigned");
    const asset = matches => untilAsset(east, "A1", matches);
    await asset(a => a.reports.length);
    const robin = launch(t, "--import", "./test/drive.js", "dist/atlas-rover.mjs", "--file", second);
    await untilAsset(east, "A2", a => a.reports.length);
    const peer = [];
    east.watchAsset("A2", a => peer.push(a));
    const { taskId } = await east.request({ type: "command", assetId: "A1", requestId: "go", action: move });
    await asset(a => a.queue?.taskIds.includes(taskId));
    const history = [];
    east.watchAsset("A1", a => history.push(a));
    const start = Date.now();
    scout.child.stdin.write(direction);
    await scout.wait(direction);
    const lost = asset(a => a.contact.status === "no");
    scout.child.stdin.write("step");
    await scout.wait(r => r.update?.reason);
    if (direction === "down") await gateway.wait(r => r.reason?.includes("already connected"));
    await lost;
    assert.ok(Date.now() - start >= 4000);
    robin.child.stdin.write("step");
    await untilAsset(east, "A2", a => a.reports[0].position.latitude > 35);
    assert.ok(peer.every(a => a.contact.status === "yes" && !a.catchingUp));
    scout.child.stdin.write("step");
    await scout.wait(r => r.update?.state === "done");
    const before = await east.trail("A1");
    scout.child.stdin.write("restore");
    await scout.wait("restore");
    await asset(a => a.contact.status === "yes" && !a.catchingUp && east.task(taskId).execution.state === "done");
    assert.deepEqual(east.picture().assets.map(a => a.id), ["A1", "A2"]);
    assert.ok(history.some(a => a.catchingUp));
    const live = history.map(a => a.reports[0].position.latitude);
    assert.deepEqual(live, live.toSorted((a, b) => a - b));
    const trail = await east.trail("A1");
    const positions = scout.log.filter(r => r.measurement).map(r => r.measurement);
    const expected = direction === "up" ? positions : [positions[0], positions[1], ...positions.slice(1)];
    assert.deepEqual(trail.points.map(p => p.measurement), expected);
    const work = await east.workHistory("A1");
    const updates = scout.log.filter(r => r.update).map(r => r.update);
    const actual = work.filter(r => r.update).map(r => r.update);
    for (const update of updates) {
      const copies = actual.filter(u => JSON.stringify(u) === JSON.stringify(update));
      assert.equal(copies.length, direction === "down" && update.state === "running" ? 2 : 1);
    }
    if (direction === "up") {
      assert.equal(before.points.length, 1);
      const received = gateway.log.filter(r => r.frame?.measurement && scout.log.some(s => s.reportId === r.frame.reportId));
      assert.deepEqual(received.map(r => r.frame.measurement), [positions[0], positions[2], positions[1]]);
      assert.ok(!live.includes(positions[1].position.latitude));
    }
    if (process.env.ATLAS_EVIDENCE) {
      mkdirSync(process.env.ATLAS_EVIDENCE, { recursive: true });
      writeFileSync(join(process.env.ATLAS_EVIDENCE, "outage.json"),
        JSON.stringify({ before, trail, live, history, work, rover: scout.log, gateway: gateway.log }, null, 2));
      console.log("Scout lost contact and finished its move. The trail filled from 1 to 3 points. See outage.json");
    }
  });
}

test("A TCP reset leaves Scout driving and reconnecting with its original ID", async t => {
  const { desk, file } = await field(t);
  const east = await desk("east");
  const rover = launch(t, "--import", "./test/drive.js", "--import", "./test/relay.js",
    "--import", "./test/wire.js", "dist/atlas-rover.mjs", "--file", file);
  const { assetId } = await rover.wait("assigned");
  await rover.wait(r => r.frame?.received === 2);
  rover.child.stdin.write("reset");
  await rover.wait("looking");
  rover.child.stdin.write("step");
  const fix = await rover.wait("measured");
  await untilAsset(east, assetId, a => a.contact.status === "yes" &&
    a.reports[0]?.measuredAt === fix.measurement.measuredAt && !a.catchingUp);
  assert.deepEqual((await east.trail(assetId)).points.map(p => p.measurement),
    rover.log.filter(r => r.measurement).map(r => r.measurement));
});
