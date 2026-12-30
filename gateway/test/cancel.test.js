import assert from "node:assert/strict";
import test from "node:test";
import { work, move, home } from "./work.js";

test("Cancellation before Fieldlink handoff stays off the wire, including on return", async t => {
  const { command, asset, send, state, wire, east, rover, start, evidence } = await work(t);
  rover.child.kill();
  await asset(a => a.contact.status === "no");
  const id = await command(move);
  await send("cancel", { taskId: id });
  const result = await state(id, "cancelled");
  assert.equal(result.cancellation.confirmedBy, "G1");
  const returned = await start();
  await returned.wait("queue");
  assert.deepEqual(wire("rover").filter(f => f.tasks), Array(2).fill({
    tasks: [], cancellations: [], requestedSettings: {},
  }));
  assert.ok(!JSON.stringify([wire("rover"), wire("gateway")]).includes('"' + id + '"'));
  const events = await east.workHistory("A1");
  assert.deepEqual(events.filter(e => e.taskId === id).map(e => e.type), ["confirmedUnsent"]);
  await evidence("unsent");
  if (process.env.ATLAS_EVIDENCE)
    console.log(`In a separate Run, the Gateway cancelled ${id} before it crossed the link. See unsent.json`);
});

test("After handoff a running Task stays requested until Scout confirms cancellation", async t => {
  const { command, send, asset, state, rover, wire, east, evidence } = await work(t);
  const id = await command(move);
  await state(id, "queued");
  const frame = await rover.wait(row => row.frame?.tasks?.length);
  const handoff = (await east.workHistory("A1")).find(e => e.type === "handedOff");
  assert.equal(handoff?.taskId, id);
  assert.ok(handoff.receivedAt <= frame.at);
  rover.child.stdin.write("step");
  await asset(a => a.running?.reason);
  const inspect = async () => {
    const { inspection } = await east.request({ type: "inspectRun", requestId: crypto.randomUUID() });
    assert.equal(inspection.run, east.run);
    return inspection.unfinished;
  };
  assert.deepEqual(await inspect(), [east.task(id)]);
  rover.child.stdin.write("hold");
  await rover.wait("holding");
  await send("cancel", { taskId: id });
  await rover.wait(row => row.frame?.cancellations?.includes(id));
  assert.equal(east.task(id).execution.state, "running");
  assert.equal(east.task(id).execution.cancelRequested, true);
  assert.deepEqual(await inspect(), [east.task(id)]);
  assert.ok(!wire("gateway").some(r => r.update?.state === "cancelled"));
  await evidence("requested");
  rover.child.stdin.write("release");
  const result = await state(id, "cancelled");
  assert.equal(result.cancellation.confirmedBy, "A1");
  await asset(a => !a.queue.taskIds.length);
  assert.ok(wire("gateway").some(r => r.update?.taskId === id && r.update.state === "cancelled"));
  assert.deepEqual(await inspect(), []);
  await evidence("after-handoff");
});

test("A lost confirmation brings the Task and cancellation together on first receipt", async t => {
  const { command, asset, send, state, wire, east, rover, start, evidence } = await work(t);
  rover.child.stdin.write("hold");
  await rover.wait("holding");
  const id = await command(move);
  await rover.wait(row => row.frame?.tasks?.length);
  rover.child.kill("SIGKILL");
  await asset(a => a.contact.status === "no");
  assert.equal(east.task(id).execution.state, "pending");
  assert.ok(!wire("gateway").some(r => r.queue?.taskIds.includes(id)));
  await send("cancel", { taskId: id });
  assert.equal(east.task(id).execution.cancelRequested, true);
  const returned = await start();
  const first = await returned.wait(row => row.frame?.tasks);
  assert.deepEqual(first.frame, {
    tasks: [{ id, action: move }], cancellations: [id], requestedSettings: {},
  });
  assert.equal((await state(id, "cancelled")).cancellation.confirmedBy, "A1");
  await returned.wait("queue");
  assert.deepEqual(returned.log.filter(r => r.update).map(r => r.update.state), ["cancelled"]);
  assert.ok(!wire("gateway").some(r => r.queue?.taskIds.includes(id)));
  await evidence("together");
});

test("Do it now separates a handed Task from a held Task and runs only the replacement", async t => {
  const { command, asset, state, wire, east, rover, start, evidence } = await work(t);
  const sent = await command(move);
  await state(sent, "queued");
  rover.child.kill();
  await asset(a => a.contact.status === "no");
  const held = await command(home);
  const replacement = await command(move, true);
  assert.equal((await state(held, "cancelled")).cancellation.confirmedBy, "G1");
  assert.equal(east.task(sent).execution.cancelRequested, true);
  const returned = await start();
  // The cancellation goes ahead of the replacement, which waits for its handoff.
  const stop = await returned.wait(r => r.frame?.tasks);
  const stops = { cancellations: [sent], requestedSettings: {} };
  assert.deepEqual(stop.frame, { tasks: [{ id: sent, action: move }], ...stops });
  const order = await returned.wait(r => r.frame?.tasks);
  assert.deepEqual(order.frame, { tasks: [{ id: sent, action: move }, { id: replacement, action: move }], ...stops });
  assert.equal((await state(sent, "cancelled")).cancellation.confirmedBy, "A1");
  await state(replacement, "queued");
  returned.child.stdin.write("step");
  await asset(a => a.running?.reason && a.running.taskId === replacement);
  returned.child.stdin.write("step");
  await state(replacement, "done");
  assert.ok(!JSON.stringify([wire("rover"), wire("gateway")]).includes('"' + held + '"'));
  const starts = [...rover.log, ...returned.log].filter(r => r.update?.state === "running" && !r.update.reason);
  assert.deepEqual(starts.map(r => r.update.taskId), [replacement]);
  await evidence("replace");
});

test("A refused replacement leaves both queues untouched and sends nothing", async t => {
  const { command, asset, wire, east, send, evidence } = await work(t);
  const first = await command(move);
  const second = await command(home);
  const before = await asset(a => a.queue.taskIds.length === 2);
  const prior = wire("rover");
  const reply = await east.request({
    type: "command", requestId: "replace", assetId: "A1", action: { command: "land" }, doItNow: true,
  });
  assert.equal(reply.type, "refused");
  const after = east.asset("A1");
  assert.deepEqual(after.wantedQueue, before.wantedQueue);
  assert.deepEqual(after.queue, before.queue);
  assert.deepEqual(east.outstandingCancellations("A1"), []);
  await evidence("refused");
  // A later reorder passes over the same ordered connection and bounds the wire check.
  await send("reorder", { wantedQueue: [second, first] });
  await asset(a => a.queue.taskIds[0] === second);
  assert.deepEqual(wire("rover").slice(prior.length).filter(r => r.tasks), [{
    tasks: [{ id: second, action: home }, { id: first, action: move }],
    cancellations: [], requestedSettings: {},
  }]);
});

test("Core confirms cancellation before dispatch when the Gateway is away", async t => {
  const { command, send, asset, gateway, state, wire, east, evidence } = await work(t);
  gateway.child.kill();
  await gateway.closed;
  await asset(a => a.contact.status === "no");
  const id = await command(move);
  await send("cancel", { taskId: id });
  assert.equal((await state(id, "cancelled")).cancellation.confirmedBy, "core");
  assert.ok(!JSON.stringify([wire("rover"), wire("gateway")]).includes('"' + id + '"'));
  assert.deepEqual(east.asset("A1").wantedQueue, []);
  await evidence("before-dispatch");
});

test("Scout can finish while a cancellation is still in transit", async t => {
  const { command, send, asset, state, rover, wire, east, evidence } = await work(t);
  const id = await command(move);
  await state(id, "queued");
  rover.child.stdin.write("step");
  await asset(a => a.running?.reason);
  rover.child.stdin.write("hold");
  await rover.wait("holding");
  await send("cancel", { taskId: id });
  await rover.wait(r => r.frame?.cancellations?.includes(id));
  assert.equal(east.task(id).execution.cancelRequested, true);
  rover.child.stdin.write("step");
  assert.equal((await state(id, "done")).cancellation.confirmedBy, "A1");
  await rover.wait(r => r.frame?.tasks?.length === 0);
  rover.child.stdin.write("release");
  await rover.wait("queue");
  assert.deepEqual(rover.log.filter(r => r.update && r.update.state !== "running").map(r => r.update.state), ["done"]);
  assert.ok(wire("gateway").some(r => r.update?.state === "done"));
  await evidence("finished");
});
