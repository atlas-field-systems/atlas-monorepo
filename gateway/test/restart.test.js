import { statSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { saved } from "./saved.js";

test("Scout drives through a Core restart and confirms cancellation after the gap fills", async t => {
  const { start, scout, desk, command, asset, stopCore, restartCore } = await saved(t);
  const gateway = await start();
  const rover = scout();
  const { run, assetId } = await rover.wait("assigned");
  await gateway.wait("forwarded");
  const id = await command();
  await asset(a => a.queue?.taskIds.includes(id));
  await stopCore();
  await gateway.wait("offline");
  rover.child.stdin.write("step");
  const progress = await rover.wait(r => r.update?.reason);
  const sent = await gateway.wait(r => r.frame?.reportId === progress.reportId);
  await rover.wait(r => r.frame?.received === sent.frame.sequence);
  await restartCore();
  await gateway.wait("online");
  const current = await asset(a => a.running?.reason && !a.catchingUp);
  assert.equal(desk.run, run);
  assert.equal(current.running.taskId, id);
  assert.equal(current.running.eventTime, progress.update.eventTime);
  const points = (await desk.trail(assetId)).points.map(p => p.measurement);
  assert.equal(points.length, 2);
  assert.deepEqual(points, rover.log.filter(r => r.measurement).map(r => r.measurement));
  // Restart again with the running Task already in Core's log.
  await stopCore();
  await gateway.wait("offline");
  const live = new Promise(resolve => {
    const stop = desk.watchStatus(status => {
      if (status === "live") { stop(); resolve(); }
    });
  });
  await restartCore();
  await live;
  const restored = await asset(a => a.contact.status === "yes");
  assert.deepEqual(restored.running, current.running);
  await desk.request({ type: "cancel", taskId: id, requestId: "stop" });
  const cancelled = await rover.wait(r => r.update?.state === "cancelled");
  await asset(() => desk.task(id).cancellation?.confirmedBy === assetId);
  assert.equal(desk.task(id).execution.eventTime, cancelled.update.eventTime);
  assert.equal((await desk.workHistory(assetId)).filter(e => e.type === "handedOff").length, 1);
  assert.equal(rover.log.filter(r => r.event === "assigned").length, 1);
});

test("Scout starts the unfinished Task from home twice, then restarts while North is down", async t => {
  const { start, scout, desk, command, asset } = await saved(t);
  let gateway = await start();
  let rover = scout();
  const { run, assetId } = await rover.wait("assigned");
  await gateway.wait("forwarded");
  const id = await command();
  await asset(a => a.queue?.taskIds.includes(id));
  const updates = [];
  async function halfway() {
    rover.child.stdin.write("step");
    const running = await rover.wait(r => r.update?.state === "running");
    const fix = await rover.wait("measured");
    const progress = await rover.wait(r => r.update?.reason);
    updates.push(running.update, progress.update);
    await gateway.wait(r => r.event === "confirmed" && r.reportId === progress.reportId);
    await asset(a => a.running?.eventTime === progress.update.eventTime && a.running?.reason);
    return fix.measurement.position;
  }
  async function checkReturn(expected) {
    const returned = await rover.wait("assigned");
    assert.equal(returned.run, run);
    assert.equal(returned.assetId, assetId);
    const order = await rover.wait(r => r.frame?.tasks);
    assert.deepEqual(order.frame.tasks.map(t => t.id), expected);
    const origin = await rover.wait("measured");
    assert.deepEqual(origin.measurement.position, { latitude: 35, longitude: -81 });
    await gateway.wait(r => r.event === "forwarded" && r.reportId === origin.reportId);
    const current = await asset(a => a.contact.status === "yes" && a.queue?.taskIds.length === expected.length);
    assert.deepEqual(current.availability, ["move-to", "return-home"]);
    assert.deepEqual(current.queue.taskIds, expected);
    assert.equal(desk.task(id).execution.state, "running");
  }
  const point = await halfway();
  for (let i = 0; i < 2; i++) {
    rover.child.stdin.write("clear commands");
    await asset(a => !a.availability.length);
    rover.child.kill("SIGKILL");
    await rover.closed;
    await asset(a => a.contact.status === "no");
    rover = scout();
    await checkReturn([id]);
    assert.deepEqual(await halfway(), point);
  }

  gateway.child.kill("SIGKILL");
  await gateway.closed;
  await rover.wait("looking");
  rover.child.stdin.write("step");
  const lost = await rover.wait(r => r.update?.state === "done");
  rover.child.kill("SIGKILL");
  await rover.closed;
  await asset(a => a.contact.status === "no");
  const second = await command();
  rover = scout();
  await rover.wait("looking");
  gateway = await start();
  rover.child.stdin.write("step");
  await checkReturn([id, second]);
  assert.deepEqual(await halfway(), point);
  rover.child.stdin.write("step");
  const final = await rover.wait(r => r.update?.state === "done");
  await asset(() => desk.task(id).execution.state === "done");
  const history = await desk.workHistory(assetId);
  assert.deepEqual(history.filter(e => e.update).map(e => e.update), [...updates, final.update]);
  assert.notEqual(final.update.eventTime, lost.update.eventTime);
  assert.equal(desk.task(id).execution.eventTime, final.update.eventTime);
});

test("A reboot on South cannot bring back North's unfinished moves", async t => {
  const f = await saved(t);
  const north = await f.start();
  const rover = f.scout();
  await rover.wait("assigned");
  await f.command();
  await f.command();
  await f.asset(a => a.queue?.taskIds.length === 2);
  const south = await f.start({ name: "South", folder: f.instance + "-south" });
  north.child.kill();
  await north.closed;
  assert.equal((await rover.wait(r => r.frame?.assetId)).frame.assetId, "A2");
  await f.asset(a => a.queue, "A2");
  rover.child.kill("SIGKILL");
  await rover.closed;
  south.child.kill();
  await south.closed;
  await f.start();
  const back = f.scout();
  assert.equal((await back.wait("assigned")).assetId, "A3");
  assert.deepEqual((await back.wait("queue")).queue.taskIds, []);
  await back.wait("measured");
  back.child.stdin.write("step");
  await f.command("A3");
  await back.wait(r => r.queue?.taskIds.length);
  assert.equal(back.log.filter(r => r.measurement).length, 1);
  assert.equal(back.log.some(r => r.update), false);
  assert.equal(statSync(f.file + ".assignment").mode & 0o777, 0o600);
});

test("A reboot into a fresh Run gets the new Run and no old work", async t => {
  const f = await saved(t);
  const gateway = await f.start();
  const rover = f.scout();
  const { run } = await rover.wait("assigned");
  await f.command();
  await f.asset(a => a.queue?.taskIds.length);
  rover.child.kill();
  await rover.closed;
  gateway.child.kill();
  await gateway.closed;
  await f.desk.request({ type: "endRun", requestId: "end", run });
  f.desk.close();
  const fresh = await f.openDesk("west");
  await f.start();
  const next = f.scout();
  assert.equal((await next.wait("assigned")).run, fresh.run);
  assert.deepEqual((await next.wait("queue")).queue.taskIds, []);
});
