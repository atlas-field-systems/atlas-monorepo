import assert from "node:assert/strict";
import test from "node:test";
import { work, move, home } from "./work.js";

test("Scout confirms the ordered queue with its own effective time", async t => {
  const { command, send, asset, wire, east, evidence } = await work(t);
  const a = await command(move);
  await asset(v => v.queue?.taskIds[0] === a);
  const b = await command(home);
  await asset(v => v.queue?.taskIds[1] === b);
  await send("reorder", { wantedQueue: [b, a] });
  const confirmed = await asset(v => v.queue?.taskIds[0] === b);
  const first = { id: a, action: move };
  const second = { id: b, action: home };
  assert.deepEqual(wire("rover").filter(f => f.tasks), [[], [first], [first, second], [second, first]]
    .map(tasks => ({ tasks, cancellations: [], requestedSettings: {} })));
  assert.deepEqual(wire("gateway").filter(f => f.queue).at(-1).queue, confirmed.queue);
  assert.equal(east.queueDiffers("A1"), false);
  await evidence("order");
});

test("Move, pause in place, resume, finish and return home", async t => {
  const { command, pause, asset, state, rover, wire, east, evidence } = await work(t);
  const id = await command(move);
  const back = await command(home);
  await asset(a => a.queue?.taskIds.length === 2);
  const step = () => rover.child.stdin.write("step");
  step();
  const progress = await asset(a => a.running?.reason);
  const halfway = progress.reports.find(r => r.report === "position").position;
  assert.ok(halfway.latitude > 35 && halfway.latitude < move.position.latitude);
  const applied = value => asset(a => a.reports.some(r => r.report === "setting" && r.value === value));
  await pause(true);
  await applied(true);
  step();
  const held = await rover.wait("held");
  assert.deepEqual(held.position, halfway);
  assert.deepEqual(east.asset("A1").queue.taskIds, [id, back]);
  assert.equal(east.asset("A1").running.taskId, id);
  await pause(false);
  await applied(false);
  step();
  await state(id, "done");
  assert.deepEqual(east.asset("A1").reports.find(r => r.report === "position").position, move.position);
  await asset(a => a.queue.taskIds.length === 1);
  step();
  await asset(a => a.running?.taskId === back && a.running.reason);
  step();
  await state(back, "done");
  await asset(a => a.queue.taskIds.length === 0 && !a.wantedQueue.length);
  assert.deepEqual(east.asset("A1").reports.find(r => r.report === "position").position,
    { latitude: 35, longitude: -81 });
  const updates = wire("gateway").filter(f => f.update).map(f => f.update);
  assert.deepEqual(updates.map(u => u.state), ["running", "running", "done", "running", "running", "done"]);
  assert.deepEqual(updates, rover.log.filter(r => r.update).map(r => r.update));
  assert.deepEqual((await east.workHistory("A1")).filter(r => r.update).map(r => r.update), updates);
  assert.deepEqual(wire("gateway").filter(r => r.measurement?.report === "setting").map(r => r.measurement.value),
    [true, false]);
  await evidence("drive");
  if (process.env.ATLAS_EVIDENCE)
    console.log(`Scout received ${id}, paused halfway, resumed, finished and returned home. See drive.json`);
});

test("Two offline Tasks become queued together for a live and a new desk", async t => {
  const { rover, start, asset, command, pause, east, desk, wire, evidence } = await work(t);
  rover.child.kill();
  await asset(a => a.contact.status === "no");
  const first = await command(move);
  const second = await command(home);
  const ids = [first, second];
  await pause(true);
  const view = desk => ({
    ids: desk.asset("A1").queue.taskIds,
    states: ids.map(id => desk.task(id).execution.state),
  });
  assert.deepEqual(view(east), { ids: [], states: ["pending", "pending"] });
  const changes = [];
  const stop = east.watchAsset("A1", () => changes.push(view(east)));
  await start();
  await asset(a => a.queue.taskIds.length === 2);
  stop();
  const both = { ids, states: ["queued", "queued"] };
  // A later Position or setting can notify the same watch before the test resumes.
  const confirmations = changes.filter(c => c.ids.length || c.states.includes("queued"));
  assert.ok(confirmations.length);
  for (const view of confirmations) assert.deepEqual(view, both);
  assert.deepEqual(view(await desk("west")), both);
  assert.deepEqual(wire("rover").filter(r => r.tasks).at(-1), {
    tasks: [{ id: first, action: move }, { id: second, action: home }],
    cancellations: [], requestedSettings: { pause: true },
  });
  await evidence("offline");
});

test("A waiting Task starts once across two Fieldlink reconnects", async t => {
  const { rover, asset, command, wire, state, evidence } = await work(t);
  const id = await command(move);
  await state(id, "queued");
  await rover.wait(row => row.queue?.taskIds.includes(id));
  for (let i = 0; i < 2; i++) {
    rover.child.stdin.write("disconnect");
    await asset(a => a.contact.status === "no");
    await rover.wait(row => row.queue?.taskIds.includes(id));
  }
  assert.deepEqual(wire("rover").filter(f => f.tasks?.length), Array(3).fill({
    tasks: [{ id, action: move }], cancellations: [], requestedSettings: {},
  }));
  rover.child.stdin.write("step");
  await asset(a => a.running?.reason);
  rover.child.stdin.write("step");
  await state(id, "done");
  assert.equal(rover.log.filter(r => r.update?.taskId === id &&
    r.update.state === "running" && !r.update.reason).length, 1);
  await evidence("once");
});

test("A ground rover reports why it cannot reach a commanded altitude", async t => {
  const { command, state, rover, wire, evidence } = await work(t);
  const id = await command({ ...move, position: { ...move.position, altitude: 400 } });
  await state(id, "queued");
  rover.child.stdin.write("step");
  const failed = await state(id, "failed");
  assert.match(failed.execution.reason, /altitude/);
  const { update } = wire("gateway").find(r => r.update?.state === "failed");
  assert.equal(update.eventTime, failed.execution.eventTime);
  assert.equal(update.reason, failed.execution.reason);
  await evidence("failed");
});

test("A reorder crossing a start keeps the running Task first and on course", async t => {
  const { command, send, asset, state, rover, east, evidence } = await work(t);
  const first = await command(move);
  const second = await command(home);
  await asset(a => a.queue.taskIds.length === 2);
  rover.child.stdin.write("hold");
  await rover.wait("holding");
  await send("reorder", { wantedQueue: [second, first] });
  await rover.wait(r => r.frame?.tasks?.[0]?.id === second);
  assert.equal(east.asset("A1").running, undefined);
  rover.child.stdin.write("step");
  await asset(a => a.running?.taskId === first && a.running.reason);
  rover.child.stdin.write("release");
  const confirmation = await rover.wait("queue");
  assert.deepEqual(confirmation.queue.taskIds, [first, second]);
  rover.child.stdin.write("step");
  await state(first, "done");
  assert.deepEqual(east.asset("A1").reports.find(r => r.report === "position").position, move.position);
  rover.child.stdin.write("step");
  await asset(a => a.running?.taskId === second && a.running.reason);
  rover.child.stdin.write("step");
  await state(second, "done");
  const starts = rover.log.filter(r => r.update?.state === "running" && !r.update.reason);
  assert.deepEqual(starts.map(r => r.update.taskId), [first, second]);
  await evidence("reorder-crossing");
});
