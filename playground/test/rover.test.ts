import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Gateway, Report, Work } from "@atlas-field-systems/gateway/sdk";
import { isConfirmedQueue, isReport, isTaskUpdate, type Availability } from "@atlas-field-systems/protocol";
import { twoRovers, type AtRover, type Rover, type RoverMessage, type RoverRequest } from "../model.ts";
import { assetProcess, createRover, declaration } from "@atlas-field-systems/simulation/asset";

const [scout, mule] = twoRovers.rovers;
const assignment = { run: "first", assetId: "A1", lastThread: 0 };
const rover = scout.key;
const destination = { latitude: 35.001, longitude: -81.001 };
const move = { id: "T1", action: { command: "move-to", position: destination } } as const;
const home = { id: "T2", action: { command: "return-home" } } as const;
const work: Work = { tasks: [move, home], cancellations: [], requestedSettings: {} };

function manual(config = scout) {
  const reports: Report[] = [];
  let state: AtRover;
  let available = declaration(config).availableCommands;
  const link = {
    assignment,
    nextThread: () => assert.fail("Unexpected observation"),
    availability(commands: Availability) {
      assert.equal(config.type, "quadcopter");
      available = commands;
    },
  };
  const driver = createRover({ ...config, mode: "manual" }, link, (next, report) => {
    state = next;
    if (!report) return;
    if ("measurement" in report) assert.ok(isReport(report.measurement));
    if ("queue" in report) assert.ok(isConfirmedQueue(report.queue));
    if ("update" in report) assert.ok(isTaskUpdate(report.update));
    reports.push(report);
  });
  driver.measure();
  return { ...driver, reports, state: () => state, available: () => available };
}

const pilot: Rover = { ...mule, key: "pilot", name: "Pilot", type: "quadcopter", route: [{ ...mule.route[0], altitude: 100 }] };
const takeoff = { id: "T1", action: { command: "takeoff" } } as const;
const land = { id: "T2", action: { command: "land" } } as const;
const flying = ["move-to", "return-home", "land"];

function startTakeoff(tasks: Work["tasks"] = [takeoff]) {
  const driver = manual(pilot);
  const rover = pilot.key;
  driver.receive({ ...work, tasks });
  driver.step({ kind: "confirm", rover, order: tasks.map(t => t.id) });
  driver.step({ kind: "start", rover, task: "T1" });
  return driver;
}

test("Takeoff uses the requested altitude above sea level", () => {
  const { state, step } = startTakeoff([{ id: "T1", action: { command: "takeoff", altitude: 220 } }]);
  step({ kind: "finish", rover: pilot.key, task: "T1" });
  assert.equal(state().latest[0]?.state, "done");
  assert.equal(state().position.altitude, 220);
});

test("a Takeoff below ground fails without moving Pilot", () => {
  const { state, tick, available } = startTakeoff([{ id: "T1", action: { command: "takeoff", altitude: 50 } }]);
  tick();
  assert.equal(state().latest[0]?.state, "failed");
  assert.deepEqual(state().queue, []);
  assert.equal(state().position.altitude, 100);
  assert.deepEqual(available(), ["takeoff"]);
});

test("cancelling Takeoff during the climb leaves Pilot airborne", () => {
  const { state, receive, tick, available } = startTakeoff();
  tick();
  receive({ ...work, tasks: [], cancellations: ["T1"] });
  assert.equal(state().latest[0]?.state, "cancelled");
  assert.equal(state().position.altitude, 120);
  assert.equal(state().airborne, true);
  assert.deepEqual(available(), flying);
});

test("failing Takeoff at the default altitude leaves Pilot airborne", () => {
  const { state, step, tick, available } = startTakeoff();
  for (let i = 0; i < 3; i++) tick();
  step({ kind: "fail", rover: pilot.key, task: "T1", reason: "Motor warning" });
  assert.equal(state().latest[0]?.state, "failed");
  assert.equal(state().position.altitude, 160);
  assert.equal(state().airborne, true);
  assert.deepEqual(available(), flying);
});

test("Pilot can take off after Land fails on the ground", () => {
  const { state, step, tick, available } = startTakeoff([takeoff, land]);
  const rover = pilot.key;
  step({ kind: "finish", rover, task: "T1" });
  assert.deepEqual(available(), flying);
  step({ kind: "start", rover, task: "T2" });
  for (let i = 0; i < 3; i++) tick();
  step({ kind: "fail", rover, task: "T2", reason: "Gear fault" });
  assert.equal(state().latest[1]?.state, "failed");
  assert.equal(state().position.altitude, 100);
  assert.equal(state().airborne, false);
  assert.deepEqual(available(), ["takeoff"]);
});

test("a queued Move after Land changes flight status as Pilot climbs", () => {
  const { state, receive, step, tick, available } = manual(pilot);
  const rover = pilot.key;
  step({ kind: "mode", rover, mode: "auto" });
  const position = { ...destination, altitude: 210 };
  receive({ ...work, tasks: [takeoff, land, { id: "T3", action: { command: "move-to", position } }] });
  for (let i = 0; i < 6; i++) tick();
  assert.equal(state().position.altitude, 100);
  assert.deepEqual(available(), ["takeoff"]);
  tick();
  assert.equal(state().airborne, true);
  assert.deepEqual(available(), flying);
  tick();
  tick();
  assert.deepEqual(state().position, position);
});

test("moving Pilot directly in Playground updates the available commands", () => {
  const { state, step, available } = manual(pilot);
  const rover = pilot.key;
  step({ kind: "move", rover, position: { ...destination, altitude: 150 } });
  assert.equal(state().airborne, true);
  assert.deepEqual(available(), flying);
  step({ kind: "move", rover, position: { ...destination, altitude: 100 } });
  assert.equal(state().airborne, false);
  assert.deepEqual(available(), ["takeoff"]);
});

test("Pilot flies over lower terrain and returns above the launch point", () => {
  const { state, receive, step, tick, available, terrain } = manual(pilot);
  step({ kind: "mode", rover: pilot.key, mode: "auto" });
  const position = { ...destination, altitude: 80 };
  receive({ ...work, tasks: [takeoff, { id: "T2", action: { command: "move-to", position } },
    { id: "T3", action: home.action }] });
  for (let i = 0; i < 6; i++) tick();
  terrain(position, 50);
  assert.equal(state().airborne, true);
  assert.deepEqual(available(), flying);
  for (let i = 0; i < 3; i++) tick();
  assert.deepEqual(state().position, { ...pilot.route[0], altitude: 130 });
  assert.equal(state().airborne, true);
});

for (const longitude of [179.999, -179.999]) {
  test("Move crosses the date line directly from " + longitude, () => {
    const { state, step, receive, tick } = manual({ ...mule, route: [{ latitude: 0, longitude }] });
    step({ kind: "mode", rover: mule.key, mode: "auto" });
    const position = { latitude: 0, longitude: -longitude };
    receive({ ...work, tasks: [{ id: "T1", action: { command: "move-to", position } }] });
    for (let i = 0; i < 2; i++) {
      tick();
      assert.ok(Math.abs(state().position.longitude) > 179.999);
    }
    tick();
    assert.deepEqual(state().position, position);
  });
}

test("Scout yields patrol to manual work and holds the destination until Finish", () => {
  const { state, receive, step, tick } = manual();
  receive(work);
  step({ kind: "confirm", rover, order: ["T1", "T2"] });
  step({ kind: "start", rover, task: "T1" });
  tick();
  assert.ok(state().position.longitude < scout.route[0].longitude);
  for (let i = 0; i < 5; i++) tick();
  assert.deepEqual(state().position, destination);
  assert.equal(state().latest[0]?.state, "running");
  step({ kind: "finish", rover, task: "T1" });
  tick();
  assert.notDeepEqual(state().position, destination);
});

for (const mode of ["manual", "auto"] as const) {
  test("Mule only moves on command in " + mode + " mode", () => {
    const { state, receive, step, tick } = manual(mule);
    const rover = mule.key;
    step({ kind: "mode", rover, mode });
    tick();
    assert.deepEqual(state().position, mule.route[0]);
    receive({ ...work, tasks: [move] });
    if (mode === "manual") {
      step({ kind: "confirm", rover, order: ["T1"] });
      tick();
      assert.deepEqual(state().position, mule.route[0]);
      step({ kind: "start", rover, task: "T1" });
    }
    tick();
    assert.notDeepEqual(state().position, mule.route[0]);
    assert.notDeepEqual(state().position, destination);
    for (let i = 0; i < 4; i++) tick();
    assert.deepEqual(state().position, destination);
    if (mode === "manual") {
      assert.equal(state().latest[0]?.state, "running");
      step({ kind: "finish", rover, task: "T1" });
    }
    assert.equal(state().latest[0]?.state, "done");
    for (let i = 0; i < 12; i++) tick();
    assert.deepEqual(state().position, destination);
  });
}

test("manual patrol keeps requested work separate and pins a running Task across reorders", () => {
  const { state, receive, step, tick, reports } = manual();
  receive(work);
  tick();
  assert.notDeepEqual(state().position, scout.route[0]);
  assert.deepEqual(state().received, work);
  assert.deepEqual(state().queue, []);
  assert.ok(step({ kind: "start", rover, task: "T1" }));
  assert.ok(step({ kind: "confirm", rover, order: ["T1"] }));
  assert.ok(step({ kind: "confirm", rover: mule.key, order: ["T1", "T2"] }));
  assert.equal(reports.length, 2);
  assert.equal(step({ kind: "confirm", rover, order: ["T1", "T2"] }), undefined);
  assert.ok(step({ kind: "start", rover, task: "T2" }));
  assert.equal(step({ kind: "start", rover, task: "T1" }), undefined);
  receive({ ...work, tasks: [home, move] });
  assert.ok(step({ kind: "confirm", rover, order: ["T1", "T2"] }));
  assert.equal(step({ kind: "confirm", rover, order: ["T2", "T1"] }), undefined);
  assert.deepEqual(state().queue, ["T1", "T2"]);
  assert.ok(step({ kind: "start", rover, task: "T1" }));
  assert.ok(step({ kind: "finish", rover, task: "T2" }));
  assert.ok(step({ kind: "fail", rover, task: "T1", reason: " " }));
  assert.equal(step({ kind: "fail", rover, task: "T1", reason: "Wheel stuck" }), undefined);
  assert.deepEqual(state().queue, ["T2"]);
  assert.equal(state().latest[0]?.reason, "Wheel stuck");
  assert.ok(step({ kind: "finish", rover, task: "T1" }));
  receive(work);
  step({ kind: "mode", rover, mode: "auto" });
  assert.deepEqual(state().queue, ["T2"]);
});

test("pause and cancellation apply immediately in manual mode, including before confirmation", () => {
  const { state, receive, step, tick, reports } = manual();
  receive(work);
  step({ kind: "confirm", rover, order: ["T1", "T2"] });
  step({ kind: "start", rover, task: "T1" });
  const stop: Work = {
    tasks: [...work.tasks, { ...home, id: "T3" }],
    cancellations: ["T1", "T3"],
    requestedSettings: { pause: true },
  };
  receive(stop);
  receive(stop);
  tick();
  assert.deepEqual(state().position, scout.route[0]);
  assert.deepEqual(state().queue, ["T2"]);
  assert.deepEqual(state().latest.map(u => [u.taskId, u.state]), [["T1", "cancelled"], ["T3", "cancelled"]]);
  assert.equal(reports.filter(r => "update" in r && r.update.state === "cancelled").length, 2);
  assert.ok(step({ kind: "start", rover, task: "T2" }));
  assert.ok(step({ kind: "move", rover, position: destination }));
  receive({ ...work, tasks: [home], requestedSettings: { pause: false } });
  assert.equal(step({ kind: "start", rover, task: "T2" }), undefined);
  assert.equal(step({ kind: "finish", rover, task: "T2" }), undefined);
  assert.deepEqual(state().queue, []);
  assert.deepEqual(reports.flatMap(r =>
    "measurement" in r && r.measurement.report === "setting" ? [r.measurement.value] : []
  ), [true, false]);
});

test("Scout keeps its readings but drops work while waiting for the next Run's assignment", () => {
  const { state, receive, step, reassign } = manual();
  step({ kind: "battery", rover, percentage: 57 });
  receive(work);
  step({ kind: "confirm", rover, order: ["T1", "T2"] });
  step({ kind: "start", rover, task: "T1" });
  assert.equal(state().latest[0]?.state, "running");
  reassign(undefined);
  receive(work);
  assert.equal(state().received, undefined);
  assert.deepEqual(state().queue, []);
  assert.deepEqual(state().latest, []);
  assert.equal(state().battery, 57);
  assert.equal(step({ kind: "move", rover, position: destination }), undefined);
  reassign({ ...assignment, run: "second" });
  assert.deepEqual(state().position, destination);
  assert.equal(state().battery, 57);
  assert.ok(step({ kind: "finish", rover, task: "T1" }));
});

test("automatic responses suspend in place, finish both destinations and clear work on reassignment", () => {
  const { state, receive, step, tick, reassign } = manual();
  receive(work);
  step({ kind: "mode", rover, mode: "auto" });
  tick();
  const held = state().position;
  receive({ ...work, requestedSettings: { pause: true } });
  for (let i = 0; i < 5; i++) tick();
  assert.deepEqual(state().position, held);
  assert.equal(state().latest[0]?.state, "running");
  receive({ ...work, requestedSettings: { pause: false } });
  tick();
  tick();
  assert.deepEqual(state().position, destination);
  assert.deepEqual(state().queue, ["T2"]);
  for (let i = 0; i < 3; i++) tick();
  assert.deepEqual(state().position, scout.route[0]);
  assert.deepEqual(state().latest.map(u => u.state), ["done", "done"]);
  assert.deepEqual(state().queue, []);
  receive({ ...work, tasks: [{ ...move, id: "T3" }] });
  tick();
  reassign({ ...assignment, run: "second", assetId: "A2" });
  assert.equal(state().received, undefined);
  assert.deepEqual(state().queue, []);
  assert.deepEqual(state().latest, []);
  assert.ok(step({ kind: "finish", rover, task: "T3" }));
  receive(work);
  assert.deepEqual(state().queue, ["T1", "T2"]);
});

test("forked rovers patrol over IP, then deliver a manual failure after reconnecting and finish automatic work", async t => {
  process.env.ATLAS_IP_INTERFACE = "127.0.0.1";
  const { default: ip } = await import("@atlas-field-systems/gateway/ip");
  const folder = mkdtempSync(join(tmpdir(), "playground-rover-"));
  const trust = join(folder, "trust");
  const records = [scout, mule].map(({ key }) => {
    const record = JSON.stringify({ localId: key, key: randomBytes(32).toString("hex") });
    writeFileSync(join(folder, key), record, { mode: 0o600 });
    return record;
  });
  writeFileSync(trust, records.join("\n"), { mode: 0o600 });
  const link = ip({ trust });
  const received: { key: string; report: Report }[] = [];
  const gateway: Gateway = {
    async register(key) { return { ...assignment, assetId: key === rover ? "A1" : "A2" }; },
    async report(key, report) { received.push({ key, report }); },
    async availability() {},
    async contact() {},
    async backlog() {},
    async health() {},
  };
  await link.start(gateway);
  const children = [scout, mule].map((config, i) => {
    const child = fork(assetProcess, [
      join(folder, config.key), JSON.stringify(config),
    ], { env: { ...process.env, ATLAS_IP_INTERFACE: "127.0.0." + (i + 2) } });
    const messages: RoverMessage[] = [];
    child.on("message", (message: RoverMessage) => messages.push(message));
    return { child, messages };
  });
  t.after(async () => {
    await Promise.all(children.map(async ({ child }) => {
      if (child.kill()) await once(child, "exit");
    }));
    await link.stop();
    rmSync(folder, { recursive: true });
  });
  const wait = (check: () => void) => t.waitFor(check, { timeout: 8000 });
  await wait(() => {
    for (const { messages } of children) {
      const first = messages[0];
      assert.ok(first && "state" in first && first.state.enabled && first.report);
      assert.ok(received.some(({ key, report }) =>
        key === first.state.key && report.reportId === first.report?.reportId &&
        "measurement" in report && report.measurement.report === "position"));
      const fixes = messages.filter(m => "state" in m && m.report?.position);
      assert.ok(fixes.length >= 2);
      assert.equal(fixes.some(m => "state" in m && m.state.position.longitude !== first.state.position.longitude),
        first.state.key === scout.key);
    }
  });
  const { child, messages } = children[0]!;
  async function act(request: RoverRequest) {
    child.send(request);
    await wait(() => assert.deepEqual(messages.find(m => "id" in m && m.id === request.id), { id: request.id }));
  }
  await act({ id: 1, action: { kind: "mode", rover, mode: "manual" } });
  link.send(rover, { ...work, tasks: [home] });
  link.send(mule.key, { ...work, tasks: [move] });
  await wait(() => {
    assert.ok(messages.some(m => "state" in m && m.state.received?.tasks[0]?.id === "T2"));
    assert.ok(children[1]?.messages.some(m => "state" in m && m.state.queue[0] === "T1"));
  });
  await act({ id: 2, action: { kind: "confirm", rover, order: ["T2"] } });
  await act({ id: 3, action: { kind: "start", rover, task: "T2" } });
  await wait(() => assert.ok(received.some(({ key, report }) =>
    key === rover && "update" in report && report.update.state === "running")));
  await link.stop();
  try {
    await act({ id: 4, action: { kind: "move", rover, position: destination } });
    await act({ id: 5, action: { kind: "fail", rover, task: "T2", reason: "Wheel stuck" } });
    assert.ok(!received.some(({ report }) => "update" in report && report.update.state === "failed"));
  } finally {
    await link.start(gateway);
  }
  const reply = messages.findIndex(m => "id" in m && m.id === 5);
  const before = messages[reply - 1];
  assert.ok(before && "state" in before && !before.state.queue.length && before.state.latest[0]?.state === "failed");
  const failure = messages.find(m => "state" in m && m.report?.update?.state === "failed");
  assert.ok(failure && "state" in failure && failure.report);
  const failureId = failure.report.reportId;
  await wait(() => {
    assert.ok(received.some(({ key, report }) =>
      key === rover && report.reportId === failureId && "update" in report && report.update.reason === "Wheel stuck"));
    assert.ok(received.some(({ key, report }) =>
      key === rover && "measurement" in report && report.measurement.report === "position" &&
      report.measurement.position.longitude === destination.longitude));
    for (const key of [rover, mule.key]) {
      const reports = received.filter(item => item.key === key).map(item => item.report);
      const updates = reports.flatMap(r => "update" in r ? [r.update.state] : []);
      assert.deepEqual(updates, ["running", key === rover ? "failed" : "done"]);
      const last = reports.findLast(r => "queue" in r);
      assert.ok(last && "queue" in last && !last.queue.taskIds.length);
    }
  });
});

test("explicit readings hold Task, cancellation and setting reports until requested", () => {
  const reports: Report[] = [];
  const driver = createRover({ ...scout, mode: "manual", explicit: true }, {
    assignment, nextThread: () => 1, availability() {},
  }, (_, report) => { if (report) reports.push(report); });
  driver.receive(work);
  driver.step({ kind: "confirm", rover, order: ["T1", "T2"] });
  driver.step({ kind: "start", rover, task: "T1" });
  driver.receive({ ...work, cancellations: ["T1"], requestedSettings: { pause: true } });
  assert.equal(reports.length, 2);
  driver.step({ kind: "apply", rover });
  driver.step({ kind: "cancel", rover });
  assert.deepEqual(reports.map(r => "queue" in r ? r.queue.taskIds : "update" in r ? r.update.state :
    "measurement" in r ? r.measurement.report : null), [["T1", "T2"], "running", "setting", "cancelled", ["T2"]]);
});
