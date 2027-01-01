import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { field, issue, launch, untilAsset } from "./fixture.js";
import { home, move } from "./work.js";
import { relay } from "./core-relay.js";

function drive(t, file) {
  return launch(t, "--import", "./test/wire.js", "--import", "./test/drive.js",
    "dist/atlas-rover.mjs", "--file", file);
}

test("Two rovers finish while Core is down and recover their own backlogs", async t => {
  const { desk, dir, file, trust, gateway, stopCore, restartCore } = await field(t);
  const east = await desk("east");
  const second = join(dir, "second");
  issue(trust, second, "rover-2");
  const rovers = await Promise.all([file, second].map(async file => {
    const rover = drive(t, file);
    const { assetId } = await rover.wait("assigned");
    const asset = matches => untilAsset(east, assetId, matches);
    await asset(a => a.reports.length);
    const { taskId } = await east.request({ type: "command", requestId: assetId, assetId, action: move });
    await asset(a => a.queue.taskIds.includes(taskId));
    const step = () => rover.child.stdin.write("step");
    return { ...rover, assetId, taskId, asset, step };
  }));
  rovers[1].step();
  await rovers[1].asset(a => a.running?.reason);
  const progress = await rovers[1].wait(r => r.update?.reason);
  await gateway.wait(r => r.event === "confirmed" && r.reportId === progress.reportId);
  await stopCore();
  await gateway.wait("offline");
  rovers[0].step();
  await rovers[0].wait(r => r.update?.reason);
  const storage = join(dir, readdirSync(dir).find(f => f.startsWith("atlas-gateway-")));
  const pending = () => readdirSync(storage).filter(f => f.endsWith(".json"))
    .map(f => JSON.parse(readFileSync(join(storage, f), "utf8")));
  for (const rover of rovers) {
    rover.step();
    await rover.wait(r => r.update?.state === "done");
    const last = await rover.wait("queue");
    const sent = await gateway.wait(r => r.frame?.reportId === last.reportId);
    await rover.wait(r => r.frame?.received === sent.frame.sequence);
    rover.offline = rover.log.slice();
    const stored = pending().filter(entry => entry.assetId === rover.assetId);
    assert.equal(stored.length, rover === rovers[0] ? 6 : 3);
    for (const { report, run, gatewayId } of stored) {
      assert.equal(run, east.run);
      assert.equal(gatewayId, "G1");
      const original = rover.log.find(r => r.reportId === report.reportId);
      const { event, at, ...body } = original;
      assert.deepEqual(report, body);
    }
    assert.equal(rover.log.filter(r => r.event === "looking").length, 1);
  }
  await restartCore();
  const west = await desk("west");
  assert.equal(west.run, east.run);
  const pictures = new Map();
  for (const { assetId } of rovers) {
    const changes = [west.asset(assetId)];
    west.watchAsset(assetId, asset => changes.push(asset));
    pictures.set(assetId, changes);
  }
  await Promise.all(rovers.map(async rover => {
    const { assetId, taskId } = rover;
    await untilAsset(west, assetId, a => !a.catchingUp && west.task(taskId).execution.state === "done");
    const positions = rover.log.filter(r => r.measurement).map(r => r.measurement);
    assert.deepEqual((await west.trail(assetId)).points.map(p => p.measurement), positions);
    const changes = pictures.get(assetId);
    assert.ok(changes.some(a => a.catchingUp));
    const live = changes.map(a => a.reports[0].position.latitude);
    assert.deepEqual(live, live.toSorted((a, b) => a - b));
    if (rover === rovers[0] && positions[1].measuredAt !== positions[2].measuredAt)
      assert.ok(!live.includes(positions[1].position.latitude));
    const work = await west.workHistory(assetId);
    for (const { reportId, queue } of rover.offline.filter(r => r.queue)) {
      assert.ok(work.some(e => e.queue && JSON.stringify(e.queue) === JSON.stringify(queue)), reportId);
    }
    const updates = rover.log.filter(r => r.update).map(r => r.update);
    for (const update of updates) assert.equal(work.filter(e => e.update &&
      JSON.stringify(e.update) === JSON.stringify(update)).length, 1);
    assert.equal(west.task(taskId).execution.eventTime, updates.at(-1).eventTime);
  }));

});

test("A fresh Core picture restores cancellations, settings, queues and live availability", async t => {
  const { desk, dir, file, trust, url, startGateway } = await field(t, { start: false });
  const network = await relay(t, url);
  const gateway = await startGateway("North", trust, network.url);
  const east = await desk("east");
  const scout = drive(t, file);
  await untilAsset(east, "A1", a => a.reports.length);
  const second = join(dir, "native");
  issue(trust, second, "rover-2");
  const native = launch(t, "--import", "./test/wire.js", "test/native.js", second);
  await untilAsset(east, "A2", a => a.reports.length);
  const command = () => east.request({ type: "command", requestId: crypto.randomUUID(), assetId: "A1", action: move });
  const { taskId } = await command();
  await untilAsset(east, "A1", a => a.queue.taskIds.includes(taskId));
  network.stop();
  await gateway.wait("offline");
  native.child.stdin.write("limit");
  await gateway.wait(r => r.frame?.availableCommands?.length === 0);
  assert.equal((await east.request({ type: "cancel", requestId: "stop", taskId })).type, "accepted");
  const next = await command();
  assert.equal((await east.request({
    type: "setting", requestId: "hold", assetId: "A1", setting: { setting: "pause", value: true },
  })).type, "accepted");
  network.resume();
  await gateway.wait("online");
  await untilAsset(east, "A1", a => a.reports.some(r => r.report === "setting" && r.value));
  await untilAsset(east, "A2", a => !a.availability.length);
  await untilAsset(east, "A1", a => a.queue.taskIds.includes(next.taskId));
  // Scout stops first. The Task added during the outage follows its handoff.
  const [stop, order] = scout.log.filter(r => r.frame?.cancellations?.length).map(r => r.frame);
  const stops = { cancellations: [taskId], requestedSettings: { pause: true } };
  assert.deepEqual(stop, { tasks: [{ id: taskId, action: move }], ...stops });
  assert.deepEqual(order, { tasks: [{ id: taskId, action: move }, { id: next.taskId, action: move }], ...stops });
  assert.equal(east.task(taskId).execution.state, "cancelled");
  assert.deepEqual(east.asset("A1").queue.taskIds, [next.taskId]);
  await native.wait(r => r.frame?.tasks);
  const again = await native.wait(r => r.frame?.tasks);
  assert.deepEqual(again.frame, { tasks: [], cancellations: [], requestedSettings: {} });
  for (const rover of [native, scout]) assert.equal(rover.log.filter(r => r.event === "looking").length, 1);
});

test("Invalid and undeclared reports are skipped between good reports on one connection", async t => {
  const { file, desk, gateway, stopCore, restartCore } = await field(t);
  const sensor = launch(t, "--import", "./test/wire.js", "test/sensor.js", file);
  await sensor.wait("work");
  await stopCore();
  await gateway.wait("offline");
  const measuredAt = new Date().toISOString();
  const position = latitude => ({ report: "position", position: { latitude, longitude: -81 }, measuredAt });
  const battery = percentage => ({ report: "battery", percentage, measuredAt });
  const setting = { report: "setting", setting: "pause", value: true, measuredAt };
  const readings = [position(35), battery(101), battery(40), setting, position(36)];
  for (const [i, measurement] of readings.entries()) {
    sensor.child.stdin.write(JSON.stringify({ reportId: "r" + i, measurement }) + "\n");
    await sensor.wait(r => r.frame?.received === i + 1);
  }
  await restartCore();
  const west = await desk("west");
  const skipped = [await gateway.wait("skipped"), await gateway.wait("skipped")];
  assert.deepEqual(skipped.map(r => r.reportId).sort(), ["r1", "r2"]);
  assert.equal(skipped.find(r => r.reportId === "r1").source, "client");
  assert.equal(skipped.find(r => r.reportId === "r2").source, "core");
  assert.match(skipped.find(r => r.reportId === "r1").reason, /100|percentage/);
  assert.match(skipped.find(r => r.reportId === "r2").reason, /declared|support/i);
  const scout = await untilAsset(west, "A1", a => !a.catchingUp && a.reports.some(r => r.report === "setting"));
  assert.deepEqual(scout.reports.find(r => r.report === "setting"), setting);
  assert.deepEqual(scout.reports.find(r => r.report === "position"), position(36));
  assert.deepEqual((await west.trail("A1")).points.map(p => p.measurement), [position(35), position(36)]);
  sensor.child.stdin.write(JSON.stringify({ reportId: "next", measurement: position(37) }) + "\n");
  await gateway.wait(r => r.event === "forwarded" && r.reportId === "next");
  assert.equal(sensor.log.filter(r => r.event === "looking").length, 1);
});

test("Starting before Core waits for the same address to become available", async t => {
  const { file, desk, startGateway, stopCore, restartCore } = await field(t, { start: false });
  await stopCore();
  const gateway = await startGateway("North", undefined, undefined, "waiting");
  await restartCore();
  const east = await desk("east");
  await gateway.wait("listening");
  drive(t, file);
  await untilAsset(east, "A1", a => a.reports.length);
});

test("Only the Position whose reply was lost is repeated", async t => {
  const { desk, file, url, trust, startGateway } = await field(t, { start: false });
  const network = await relay(t, url);
  const gateway = await startGateway("North", trust, network.url);
  const east = await desk("east");
  const rover = drive(t, file);
  await gateway.wait("forwarded");
  network.holdReplies();
  rover.child.stdin.write("step");
  await untilAsset(east, "A1", a => a.reports[0]?.position.latitude === 35.00001);
  network.stop();
  await gateway.wait("offline");
  rover.child.stdin.write("step");
  await rover.wait(r => r.measurement?.position.latitude === 35.00002);
  network.resume();
  await untilAsset(east, "A1", a => !a.catchingUp && a.reports[0]?.position.latitude === 35.00002);
  const [first, middle, last] = rover.log.filter(r => r.measurement).map(r => r.measurement);
  assert.deepEqual((await east.trail("A1")).points.map(p => p.measurement), [first, middle, middle, last]);
  assert.equal(rover.log.filter(r => r.event === "looking").length, 1);
});

test("Catch-up stays visible until both the Gateway and the Fieldlink finish", async t => {
  const { desk, file, url, trust, startGateway } = await field(t, { start: false });
  const network = await relay(t, url);
  const gateway = await startGateway("North", trust, network.url);
  const east = await desk("east");
  const rover = drive(t, file);
  await gateway.wait("forwarded");
  await rover.wait(r => r.frame?.received === 2);
  network.stop();
  await gateway.wait("offline");
  rover.child.stdin.write("hold receipts");
  await rover.wait("armed");
  rover.child.stdin.write("step");
  const middle = await rover.wait("measured");
  await rover.wait(r => r.frame?.received === 3);
  rover.child.stdin.write("disconnect");
  await rover.wait("looking");
  await rover.wait(r => r.frame?.received === 3);
  network.resume();
  await gateway.wait(r => r.event === "backlog" && r.gatewayPending && r.fieldlinkPending);
  await gateway.wait(r => r.event === "backlog" && !r.gatewayPending && r.fieldlinkPending);
  assert.equal(east.asset("A1").catchingUp, true);
  rover.child.stdin.write("release");
  await untilAsset(east, "A1", a => !a.catchingUp);
  const points = (await east.trail("A1")).points.map(p => p.measurement);
  assert.deepEqual(points, [rover.log.find(r => r.measurement).measurement, middle.measurement, middle.measurement]);
});

for (const change of ["pause", "reorder"]) {
  test(`Scout's first order includes a ${change} requested during handoff`, async t => {
    const { desk, file, url, trust, startGateway } = await field(t, { start: false });
    const network = await relay(t, url);
    const gateway = await startGateway("North", trust, network.url);
    const east = await desk("east");
    const rover = drive(t, file);
    await gateway.wait("forwarded");
    async function request(message) {
      const reply = await east.request({ ...message, assetId: "A1", requestId: crypto.randomUUID() });
      assert.equal(reply.type, "accepted", reply.reason);
      return reply.taskId;
    }

    // Core can still send the operator's changes while handoffs wait on the way to Core.
    const release = network.holdRequests();
    const first = await request({ type: "command", action: move });
    const second = await request({ type: "command", action: home });
    if (change === "pause") await request({ type: "setting", setting: { setting: "pause", value: true } });
    else await request({ type: "reorder", wantedQueue: [second, first] });
    release();

    const { frame } = await rover.wait(r => r.frame?.tasks?.length);
    assert.deepEqual(frame.requestedSettings, change === "pause" ? { pause: true } : {});
    assert.deepEqual(frame.tasks.map(t => t.id), change === "pause" ? [first, second] : [second, first]);
    rover.child.stdin.write("step");
    const result = await rover.wait("held", "task");
    if (change === "pause") assert.equal(result.event, "held");
    else {
      assert.equal(result.update.state, "running");
      assert.equal(result.update.taskId, second);
    }
    const history = await east.workHistory("A1");
    assert.deepEqual(history.filter(e => e.type === "handedOff").map(e => e.taskId).sort(), [first, second]);
  });
}

for (const kind of ["pause", "cancellation"]) {
  test(`A ${kind} reaches a driving Scout while a new Task waits for Core`, async t => {
    const { desk, file, url, trust, startGateway } = await field(t, { start: false });
    const network = await relay(t, url);
    await startGateway("North", trust, network.url);
    const east = await desk("east");
    const rover = drive(t, file);
    await rover.wait("assigned");
    async function request(message) {
      const reply = await east.request({ ...message, requestId: crypto.randomUUID() });
      assert.equal(reply.type, "accepted", reply.reason);
      return reply.taskId;
    }
    const running = await request({ type: "command", assetId: "A1", action: move });
    await untilAsset(east, "A1", a => a.queue?.taskIds.includes(running));
    rover.child.stdin.write("step");
    await untilAsset(east, "A1", a => a.running?.reason);

    const release = network.holdRequests();
    const added = await request({ type: "command", assetId: "A1", action: home });
    if (kind === "pause") await request({ type: "setting", assetId: "A1", setting: { setting: "pause", value: true } });
    else await request({ type: "cancel", taskId: running });

    // The handoff is still held, so Scout gets the stop and only the Task it already has.
    const { frame } = await rover.wait(r => r.frame?.requestedSettings?.pause || r.frame?.cancellations?.length);
    assert.deepEqual(frame, {
      tasks: [{ id: running, action: move }],
      cancellations: kind === "pause" ? [] : [running],
      requestedSettings: kind === "pause" ? { pause: true } : {},
    });
    if (kind === "pause") {
      await rover.wait(r => r.measurement?.setting === "pause");
      rover.child.stdin.write("step");
      await rover.wait("held");
    } else await rover.wait(r => r.update?.taskId === running && r.update.state === "cancelled");
    release();

    await rover.wait(r => r.frame?.tasks?.some(task => task.id === added));
    await untilAsset(east, "A1", a => a.queue.taskIds.includes(added));
    const history = await east.workHistory("A1");
    assert.deepEqual(history.filter(e => e.type === "handedOff").map(e => e.taskId), [running, added]);
  });
}

test("A lost handoff reply still reconciles cancellation from the next snapshot", async t => {
  const { desk, file, url, trust, startGateway } = await field(t, { start: false });
  const network = await relay(t, url);
  const gateway = await startGateway("North", trust, network.url);
  const east = await desk("east");
  const rover = drive(t, file);
  await gateway.wait("forwarded");
  const intercepted = network.loseNextReply();
  const { taskId } = await east.request({ type: "command", assetId: "A1", requestId: "go", action: move });
  await intercepted;
  assert.ok((await east.workHistory("A1")).some(e => e.type === "handedOff" && e.taskId === taskId));
  network.stop();
  await gateway.wait("offline");
  await east.request({ type: "cancel", requestId: "cancel", taskId });
  network.resume();
  await gateway.wait("online");
  await untilAsset(east, "A1", () => east.task(taskId).execution.state === "cancelled");
  const orders = rover.log.filter(r => r.frame?.tasks?.length);
  assert.equal(orders.length, 1);
  assert.deepEqual(orders[0].frame.cancellations, [taskId]);
  assert.equal((await east.workHistory("A1")).filter(e => e.type === "handedOff").length, 1);
});

test("North can confirm unsent work even if it lost the registration reply", async t => {
  const { desk, file, url, trust, startGateway } = await field(t, { start: false });
  const network = await relay(t, url);
  const gateway = await startGateway("North", trust, network.url);
  const east = await desk("east");
  network.holdReplies();
  const rover = drive(t, file);
  await untilAsset(east, "A1", () => true);
  network.stop();
  await gateway.wait("offline");
  network.resume();
  await gateway.wait("online");
  assert.equal((await rover.wait("assigned")).assetId, "A2");
  const { taskId } = await east.request({ type: "command", assetId: "A1", requestId: "go", action: move });
  await east.request({ type: "cancel", requestId: "cancel", taskId });
  await untilAsset(east, "A1", () => east.task(taskId).execution.state === "cancelled");
  assert.equal(east.task(taskId).cancellation.confirmedBy, "G1");
});

test("A new rover keeps looking when its first declaration arrives during a Core outage", async t => {
  const { file, desk, gateway, stopCore, restartCore } = await field(t);
  await stopCore();
  await gateway.wait("offline");
  const rover = drive(t, file);
  await rover.wait("looking");
  await gateway.wait(r => r.frame?.name === "Scout");
  await rover.wait("looking");
  await restartCore();
  const east = await desk("east");
  const { assetId } = await rover.wait("assigned");
  await untilAsset(east, assetId, a => a.contact.status === "yes" && a.reports.length);
  assert.deepEqual(east.picture().assets.map(a => a.id), [assetId]);
  assert.ok(!rover.log.some(r => r.frame?.refused));
});

test("Scout keeps recording if Core disappears during re-registration", async t => {
  const { file, desk, url, trust, startGateway } = await field(t, { start: false });
  const network = await relay(t, url);
  const gateway = await startGateway("North", trust, network.url);
  const east = await desk("east");
  const rover = launch(t, "--import", "./test/drive.js", "--import", "./test/relay.js",
    "--import", "./test/wire.js", "dist/atlas-rover.mjs", "--file", file);
  const { assetId } = await rover.wait("assigned");
  await rover.wait(r => r.frame?.received === 2);
  await gateway.wait("forwarded");

  // Hold the next handshake until the old socket has released the local ID.
  rover.child.stdin.write("up");
  await rover.wait("up");
  rover.child.stdin.write("reset");
  await rover.wait("looking");
  await untilAsset(east, assetId, a => a.contact.status === "no");
  const intercepted = network.loseNextReply();
  rover.child.stdin.write("restore");
  await gateway.wait(r => r.frame?.name === "Scout");
  await intercepted;
  network.stop();
  await gateway.wait("offline");
  rover.child.stdin.write("step");
  const fix = await rover.wait("measured");
  await rover.wait(r => r.frame?.received === 3);
  network.resume();
  await untilAsset(east, assetId, a => a.contact.status === "yes" && !a.catchingUp &&
    a.reports[0].measuredAt === fix.measurement.measuredAt);
  assert.deepEqual((await east.trail(assetId)).points.map(p => p.measurement),
    rover.log.filter(r => r.measurement).map(r => r.measurement));
  assert.ok(!rover.log.some(r => r.frame?.refused));
});
