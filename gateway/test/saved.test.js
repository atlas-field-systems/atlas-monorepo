import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { saved } from "./saved.js";
import { connect } from "@atlas-field-systems/client";
import { move } from "./work.js";
import { relay } from "./core-relay.js";
import { issue, launch } from "./fixture.js";

for (const mode of ["open", "normal"]) {
  test("A saved Gateway returns for waiting work (" + mode + " Run)", async t => {
    const { start, desk, scout, asset, command, instance, key } = await saved(t, mode === "normal");
    const first = await start();
    const rover = scout();
    await rover.wait("assigned");
    await first.wait("forwarded");
    first.child.kill();
    await first.closed;
    await asset(a => a.contact.status === "no");
    await rover.wait("looking");
    const id = await command();
    const waiting = desk.task(id);
    const next = await start();
    rover.child.stdin.write("step");
    const returned = await rover.wait(r => r.frame?.assetId);
    assert.equal(returned.frame.assetId, "A1");
    const confirmed = await asset(a => a.queue?.taskIds.includes(id));
    assert.deepEqual(desk.gateway("G1").assetIds, ["A1"]);
    assert.equal(desk.picture().gateways.length, 1);
    assert.equal(desk.task(id).execution.state, "queued");
    assert.equal(rover.log.filter(r => r.frame?.tasks?.some(t => t.id === id)).length, 1);
    assert.equal(statSync(instance).mode & 0o777, 0o700);
    const state = readFileSync(join(instance, "instance.json"), "utf8");
    for (const program of [first, next, rover]) {
      const output = JSON.stringify(program.log);
      assert.ok(!output.includes("rover-1"));
      if (key) assert.ok(!output.includes(key) && !state.includes(key));
    }
    if (key) assert.ok(!readFileSync("/proc/" + next.child.pid + "/cmdline", "utf8").includes(key));
    if (!key && process.env.ATLAS_EVIDENCE) {
      mkdirSync(process.env.ATLAS_EVIDENCE, { recursive: true });
      writeFileSync(join(process.env.ATLAS_EVIDENCE, "restart.json"),
        JSON.stringify({ run: desk.run, waiting, confirmed, task: desk.task(id), rover: rover.log }, null, 2));
      console.log("Scout returned as A1 and confirmed work queued while North was stopped. See restart.json");
    }
  });
}

test("A killed Gateway recovers acknowledged reports and handed work before Scout returns", async t => {
  const { start, desk, scout, asset, command, url, instance } = await saved(t);
  const network = await relay(t, url);
  const first = await start({ url: network.url });
  const rover = scout();
  await first.wait("forwarded");
  const id = await command();
  await asset(a => a.queue?.taskIds.includes(id));
  await first.wait("confirmed");
  network.stop();
  await first.wait("offline");
  rover.child.stdin.write("step");
  const progress = await rover.wait(r => r.update?.reason);
  const sent = await first.wait(r => r.frame?.reportId === progress.reportId);
  await rover.wait(r => r.frame?.received === sent.frame.sequence);
  first.child.kill("SIGKILL");
  await first.closed;
  await rover.wait("looking");
  const files = readdirSync(instance);
  assert.ok(files.length >= 4);
  for (const file of files) assert.equal(statSync(join(instance, file)).mode & 0o777, 0o600);
  writeFileSync(join(instance, "instance.json.tmp"), "{", { mode: 0o600 });
  writeFileSync(join(instance, "report-0000000000000004.json.tmp"), "", { mode: 0o600 });
  const copy = JSON.parse(readFileSync(join(instance, files.find(name => /^report-\d+\.json$/.test(name))), "utf8"));
  copy.report = { reportId: "invalid", measurement: { report: "position", measuredAt: copy.receivedAt, position: { latitude: 91, longitude: 0 } } };
  writeFileSync(join(instance, "report-0000000000000000.json"), JSON.stringify(copy));
  await desk.request({ type: "cancel", taskId: id, requestId: "stop" });
  const next = await start();
  await next.wait(r => r.event === "confirmed" && r.reportId === progress.reportId);
  assert.ok(next.log.some(r => r.event === "skipped" && r.reportId === "invalid"));
  await asset(a => !a.catchingUp && a.running?.reason);
  assert.equal(desk.asset("A1").contact.status, "no");
  assert.equal(desk.task(id).execution.cancelRequested, true);
  assert.deepEqual((await desk.trail("A1")).points.map(p => p.measurement),
    rover.log.filter(r => r.measurement).map(r => r.measurement));
  assert.deepEqual(readdirSync(instance), ["instance.json"]);
  rover.child.kill();
  scout();
  await asset(() => desk.task(id).cancellation?.confirmedBy === "A1");
  const events = await desk.workHistory("A1");
  assert.equal(events.filter(e => e.type === "handedOff").length, 1);
  assert.ok(!events.some(e => e.type === "confirmedUnsent"));
});

test("A new key leaves saved work behind and Scout brings only its unsent measurements", async t => {
  const { start, desk, scout, asset, command, url, instance, issueKey } = await saved(t, true);
  const network = await relay(t, url);
  const first = await start({ url: network.url });
  const rover = scout();
  await first.wait("forwarded");
  const id = await command();
  await command();
  await asset(a => a.queue?.taskIds.length === 2);
  const queued = await rover.wait(r => r.queue?.taskIds.length === 2);
  await first.wait(r => r.event === "confirmed" && r.reportId === queued.reportId);
  network.stop();
  await first.wait("offline");
  rover.child.stdin.write("step");
  const halfway = await rover.wait(r => r.update?.reason);
  const savedFrame = await first.wait(r => r.frame?.reportId === halfway.reportId);
  await rover.wait(r => r.frame?.received === savedFrame.frame.sequence);
  first.child.kill("SIGKILL");
  await first.closed;
  await rover.wait("looking");
  rover.child.stdin.write("step");
  await rover.wait(r => r.update?.state === "done");
  await rover.wait("queue");
  await issueKey();
  const next = await start();
  rover.child.stdin.write("step");
  const assignment = await rover.wait(r => r.frame?.assetId);
  assert.equal(assignment.frame.assetId, "A2");
  const empty = await rover.wait("queue");
  assert.deepEqual(empty.queue.taskIds, []);
  await next.wait(r => r.event === "confirmed" && r.reportId === empty.reportId);
  await asset(a => a.queue && !a.catchingUp, "A2");
  assert.equal(rover.log.filter(r => r.event === "dropped").length, 4);
  assert.equal(next.log.filter(r => r.event === "dropped").length, 3);
  assert.deepEqual((await desk.trail("A2")).points.map(p => p.measurement),
    rover.log.filter(r => r.measurement).slice(2).map(r => r.measurement));
  assert.equal(desk.task(id).execution.state, "queued");
  assert.deepEqual(desk.gateway("G1").assetIds, ["A1"]);
  assert.deepEqual(desk.gateway("G2").assetIds, ["A2"]);
  assert.ok(!next.log.some(r => r.frame?.update || r.frame?.queue?.taskIds.length));
  assert.deepEqual(readdirSync(instance), ["instance.json"]);
  rover.child.stdin.write("step");
  const fresh = await command("A2");
  await rover.wait(r => r.queue?.taskIds.includes(fresh));
  assert.equal(rover.log.filter(r => r.measurement).length, 4);
  rover.child.stdin.write("step");
  await asset(a => a.running?.taskId === fresh, "A2");
});

test("A kill after Core records the handoff leaves the rover in charge of cancellation", async t => {
  const { start, desk, scout, asset, command, url } = await saved(t);
  const network = await relay(t, url);
  const first = await start({ url: network.url });
  const rover = scout();
  await rover.wait("assigned");
  await first.wait("forwarded");
  const intercepted = network.loseNextReply();
  const id = await command();
  await intercepted;
  assert.ok((await desk.workHistory("A1")).some(e => e.type === "handedOff" && e.taskId === id));
  first.child.kill("SIGKILL");
  await first.closed;
  await rover.wait("looking");
  assert.ok(!rover.log.some(r => r.frame?.tasks?.length));
  await desk.request({ type: "cancel", taskId: id, requestId: "stop" });
  await start();
  rover.child.stdin.write("step");
  const { frame } = await rover.wait(r => r.frame?.tasks);
  assert.deepEqual(frame.tasks.map(t => t.id), [id]);
  assert.deepEqual(frame.cancellations, [id]);
  await asset(() => desk.task(id).cancellation?.confirmedBy === "A1");
  assert.ok(!(await desk.workHistory("A1")).some(e => e.type === "confirmedUnsent"));
});

test("Two saved Gateways keep their own mappings across simultaneous restarts", async t => {
  const { dir, start, scout, instance, file, desk } = await saved(t);
  const south = { name: "South", folder: join(dir, "south"), trust: join(dir, "south.trust") };
  const other = join(dir, "second");
  issue(south.trust, other, "rover-2");
  const north = await start();
  const first = scout();
  await north.wait("forwarded");
  const southern = await start(south);
  const second = scout(other);
  await southern.wait("forwarded");
  const programs = [first, second, north, southern];
  for (const p of programs) p.child.kill("SIGKILL");
  await Promise.all(programs.map(p => p.closed));
  const [a, b] = await Promise.all([start(), start(south)]);
  const rovers = [scout(file), scout(other)];
  await Promise.all([a.wait("forwarded"), b.wait("forwarded")]);
  for (const [index, folder] of [instance, south.folder].entries()) {
    const state = JSON.parse(readFileSync(join(folder, "instance.json"), "utf8"));
    assert.equal(state.gatewayId, "G" + (index + 1));
    assert.deepEqual(state.assets.map(([id]) => id), ["rover-" + (index + 1)]);
    const assigned = await rovers[index].wait("assigned");
    assert.equal(assigned.assetId, "A" + (index + 1));
    assert.deepEqual(desk.gateway(state.gatewayId).assetIds, [assigned.assetId]);
  }
});

test("Scout moves North to South and back without taking old work along", async t => {
  const { url, dir, start, scout, trust, asset, command, desk } = await saved(t);
  const south = { name: "South", trust: join(dir, "south.trust"), folder: join(dir, "south") };
  copyFileSync(trust, south.trust);
  const north = await start();
  const rover = scout();
  await rover.wait("assigned");
  await north.wait("forwarded");
  const other = await start(south);
  const first = await command();
  await asset(a => a.queue?.taskIds.includes(first));
  rover.child.stdin.write("step");
  await asset(a => a.running?.reason);

  async function switchTo(from, assetId) {
    from.child.kill("SIGKILL");
    await from.closed;
    const returned = await rover.wait(r => r.frame?.assetId);
    assert.equal(returned.frame.assetId, assetId);
    const order = await rover.wait(r => r.frame?.tasks);
    assert.deepEqual(order.frame, { tasks: [], cancellations: [], requestedSettings: {} });
    await asset(a => a.queue?.taskIds.length === 0, assetId);
    const count = rover.log.filter(r => r.measurement).length;
    rover.child.stdin.write("step");
    const id = await command(assetId);
    await asset(a => a.queue?.taskIds.includes(id), assetId);
    assert.equal(rover.log.filter(r => r.measurement).length, count);
    return id;
  }

  const second = await switchTo(north, "A2");
  const back = await start();
  // North receives these Tasks while Scout is on South.
  const cancelOnline = await command("A1");
  const cancelOffline = await command("A1");
  await desk.request({ type: "setting", assetId: "A2", requestId: "pause", setting: { setting: "pause", value: true } });
  await rover.wait("setting");
  rover.child.stdin.write("step");
  await rover.wait("held");
  const third = await switchTo(other, "A3");
  await desk.request({ type: "cancel", requestId: "old", taskId: cancelOnline });
  await asset(() => desk.task(cancelOnline).execution.state === "cancelled");
  assert.equal(desk.task(cancelOnline).cancellation.confirmedBy, "G1");
  assert.equal(desk.task(first).execution.state, "running");
  assert.equal(desk.task(second).execution.state, "queued");
  back.child.kill("SIGKILL");
  await back.closed;
  await rover.wait("looking");
  await desk.request({ type: "cancel", requestId: "offline", taskId: cancelOffline });
  const restored = await start();
  await asset(() => desk.task(cancelOffline).execution.state === "cancelled");
  assert.equal(desk.task(cancelOffline).cancellation.confirmedBy, "G1");
  rover.child.stdin.write("step");
  assert.equal((await rover.wait(r => r.frame?.assetId)).frame.assetId, "A3");
  assert.deepEqual((await rover.wait(r => r.frame?.tasks)).frame.tasks, [{ id: third, action: move }]);
  await asset(a => a.running?.taskId === third, "A3");
  const orders = rover.log.filter(r => r.frame?.tasks).map(r => r.frame);
  for (const id of [cancelOnline, cancelOffline]) {
    assert.ok(!orders.some(order => order.tasks.some(task => task.id === id) || order.cancellations.includes(id)));
  }
  assert.equal(desk.picture().assets.length, 3);
  assert.deepEqual(desk.gateway("G1").assetIds, ["A1", "A3"]);
  assert.deepEqual(desk.gateway("G2").assetIds, ["A2"]);
  if (process.env.ATLAS_EVIDENCE) {
    mkdirSync(process.env.ATLAS_EVIDENCE, { recursive: true });
    writeFileSync(join(process.env.ATLAS_EVIDENCE, "switch.json"),
      JSON.stringify({ rover: rover.log, picture: desk.picture() }, null, 2));
    console.log("Scout moved North to South and back as A1, A2 and A3. See switch.json");
  }

  restored.child.kill();
  await restored.closed;
  for (const [gatewayId, name, mine] of [["G1", "North", "A3"], ["G2", "South", "A2"]]) {
    const view = await connect(url, { kind: "gateway", name, gatewayId, previousRun: desk.run });
    t.after(() => view.close());
    assert.deepEqual(view.picture().tasks.map(t => t.id), [first, second, cancelOnline, cancelOffline, third]);
    assert.doesNotMatch(JSON.stringify(view.picture().tasks), /east|createdBy|attribution/);
    const theirs = mine === "A3" ? "A2" : "A3";
    assert.ok(view.delivery(mine));
    assert.equal(view.delivery(theirs), undefined);
    const reply = await view.request({ type: "report", assetId: theirs, requestId: "not-mine", reportId: "fix",
      measurement: rover.log.find(r => r.measurement).measurement });
    assert.equal(reply.type, "refused");
  }
});

test("Malformed reports are receipted but never saved during a Core outage", async t => {
  const { start, spawn, instance, file, dir, trust, stopCore, restartCore, openDesk } = await saved(t);
  const north = await start();
  const other = join(dir, "other");
  issue(trust, other, "other");
  const sensors = [];
  for (const rover of [file, other]) {
    const sensor = launch(t, "--import", "./test/wire.js", "test/sensor.js", rover, "test/sensor.js");
    await sensor.wait("work");
    sensors.push(sensor);
  }
  await stopCore();
  await north.wait("offline");
  async function send(sensor, sequence, report) {
    sensor.child.stdin.write(JSON.stringify(report) + "\n");
    await sensor.wait(r => r.frame?.received === sequence);
  }
  const invalid = [
    { reportId: "missing" }, { reportId: "empty", measurement: null },
    { reportId: "queue", queue: null }, { reportId: "task", update: {} },
    { reportId: "file", upload: { name: null } },
    { reportId: "mixed", measurement: null, queue: { effectiveAt: new Date().toISOString(), taskIds: [] } },
  ];
  for (const [index, report] of invalid.entries()) {
    await send(sensors[0], index + 1, report);
    assert.deepEqual(readdirSync(instance), ["instance.json"]);
    const skip = await north.wait("skipped");
    assert.deepEqual([skip.assetId, skip.reportId, skip.source], ["A1", report.reportId, "client"]);
    assert.ok(skip.reason);
  }
  const measurement = { report: "position", measuredAt: new Date().toISOString(), position: { latitude: 35, longitude: -81 } };
  await send(sensors[0], invalid.length + 1, { reportId: "one", measurement });
  await send(sensors[1], 1, { reportId: "two", measurement });
  north.child.kill();
  await north.closed;
  await restartCore();
  const desk = await openDesk("west");
  // Saved reports can reach Core before the Fieldlink starts listening.
  const back = spawn();
  const arrivals = [];
  let listening = false;
  await back.wait(({ event, reportId }) => {
    if (event === "forwarded") arrivals.push(reportId);
    if (event === "listening") listening = true;
    return listening && arrivals.length >= 2;
  });
  assert.deepEqual(arrivals.sort(), ["one", "two"]);
  for (const id of ["A1", "A2"]) assert.deepEqual((await desk.trail(id)).points.map(p => p.measurement), [measurement]);
});
