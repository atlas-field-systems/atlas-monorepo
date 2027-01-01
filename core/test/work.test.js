import { setImmediate } from "node:timers/promises";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { connect, ValidationError } from "@atlas-field-systems/client";
import { isEntry } from "@atlas-field-systems/api";
import { fixture } from "./fixture.js";
import { capture } from "./capture.js";

const northId = { kind: "gateway", name: "North" };
const deskId = { kind: "interface", name: "Secret desk", deviceId: "secret-device" };
const scout = {
  name: "Scout",
  description: {
    type: "rover",
    commands: ["move-to", "takeoff", "return-home", "land"],
    reports: [],
    settings: ["pause"],
    limits: { maxAltitude: 0 },
  },
  availableCommands: [],
};
function register(gateway, asset = scout) {
  return gateway.request({ type: "register", requestId: "register", asset });
}
function command(action, assetId = "A1") {
  return { type: "command", requestId: "work", assetId, action };
}
async function setup(t, asset = scout) {
  const { start, data, advance, restart: restartCore } = fixture(t);
  let core = await start();
  const clients = [];
  t.after(() => clients.forEach((client) => client.close()));
  async function restart() {
    core = await restartCore();
    for (const client of clients.splice(0)) client.close();
    return open(deskId);
  }
  async function open(identity) {
    const client = await connect(core.url, identity);
    clients.push(client);
    return client;
  }
  const north = await open(northId);
  assert.equal((await register(north, asset)).assetId, "A1");
  const desk = await open(deskId);
  const entries = () =>
    readFileSync(join(data, north.run + ".jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => {
        const entry = JSON.parse(line);
        assert.ok(isEntry(entry));
        return entry;
      });
  return {
    north,
    desk,
    open,
    entries,
    get url() {
      return core.url;
    },
    advance,
    restart,
  };
}

test("Unavailable Commands append pending Tasks atomically at or below the ceiling and with omitted altitude", async (t) => {
  const { desk, entries, open } = await setup(t);
  const position = { latitude: 0, longitude: 0 };
  const actions = [
    { command: "move-to", position: { ...position, altitude: 0 } },
    { command: "move-to", position },
    { command: "takeoff", altitude: 0 },
    { command: "takeoff" },
    { command: "takeoff", altitude: -1 },
    { command: "return-home" },
    { command: "land" },
  ];
  const orders = [];
  desk.watchAsset("A1", (asset) =>
    orders.push(asset.wantedQueue.map((id) => desk.task(id).action)),
  );
  const seen = [];
  desk.watchTask("T1", (task) => seen.push([task.id, desk.asset("A1").wantedQueue]));
  for (const [i, action] of actions.entries()) {
    const taskId = "T" + (i + 1);
    assert.deepEqual(await desk.request(command(action)), {
      type: "accepted",
      requestId: "work",
      taskId,
    });
    const entry = entries().findLast((e) => e.type === "taskRequested");
    assert.equal(entry.type, "taskRequested");
    assert.deepEqual(entry.actor, desk.session);
    assert.deepEqual(entry.task, desk.task(taskId));
    assert.deepEqual(entry.task, {
      id: taskId,
      assetId: "A1",
      action,
      attribution: { createdBy: deskId.deviceId, createdAt: entry.decidedAt },
      execution: { state: "pending", eventTime: entry.decidedAt, cancelRequested: false },
    });
    assert.deepEqual(orders[i], actions.slice(0, i + 1));
    assert.equal(desk.asset("A1").queue, undefined);
    assert.deepEqual(await desk.assetAt("A1", entry.decidedAt), desk.asset("A1"));
  }
  assert.deepEqual(seen, [["T1", ["T1"]]]);
  assert.deepEqual((await open({ ...deskId, deviceId: "other" })).picture(), desk.picture());
});

test("Core records refusals alongside accepted work without spending IDs or changing queues", async (t) => {
  const { desk, north, entries, url } = await setup(t);
  const assetId = (
    await register(north, { ...scout, description: { ...scout.description, commands: ["land"] } })
  ).assetId;
  const land = { command: "land" };
  await desk.request(command(land));
  const before = desk.picture();
  const bad = { command: "move-to", position: { latitude: 1 } };
  await assert.rejects(desk.request(command(bad)), ValidationError);
  const socket = new WebSocket(url.replace("https", "wss"));
  t.after(() => socket.close());
  async function exchange(message) {
    const response = new Promise((resolve) => {
      socket.onmessage = (e) => {
        const frame = JSON.parse(e.data);
        if (frame.type === "update") {
          assert.deepEqual(frame.records, { gateways: [], assets: [] });
          assert.equal(typeof frame.activityCount, "number");
        } else {
          socket.onmessage = null;
          resolve(frame);
        }
      };
    });
    socket.send(JSON.stringify(message));
    return response;
  }
  await new Promise((resolve) => (socket.onopen = resolve));
  await exchange({ ...deskId, type: "connect", version: 1 });
  for (const [sender, input, reason, attempt] of [
    [
      desk,
      command({ command: "move-to", position: { latitude: 0, longitude: 0, altitude: 0.1 } }),
      /limit is 0 m above sea level/,
    ],
    [desk, command({ command: "takeoff", altitude: 1 }), /limit is 0 m above sea level/],
    [desk, command({ command: "return-home" }, assetId), /cannot return home/],
    [north, command(land), /Interface/],
    [desk, command(land, "A99"), /Asset is not in this Run/],
    [null, command(bad), /longitude/],
    [null, command({ ...land, unexpected: "private" }), /extra input/, land],
    [
      null,
      command({ command: "move-to", position: { latitude: 91, longitude: 0 } }),
      /latitude between -90° and 90°/,
    ],
  ]) {
    const reply = await (sender ? sender.request(input) : exchange(input));
    assert.equal(reply.type, "refused");
    assert.match(reply.reason, reason);
    const entry = entries().at(-1);
    assert.deepEqual(entry, {
      type: "commandRefused",
      source: "core",
      actor: (sender ?? desk).session,
      decidedAt: entry.decidedAt,
      assetId: input.assetId,
      action: attempt ?? input.action,
      reason: reply.reason,
    });
    assert.equal((await desk.activity()).at(-1).reason, reply.reason);
    assert.deepEqual(desk.picture(), before);
  }
  assert.equal((await desk.request(command(land))).taskId, "T2");
  const history = await desk.workHistory("A1");
  assert.deepEqual(
    history.map((e) => e.type),
    ["accepted", "refused", "refused", "refused", "refused", "refused", "refused", "accepted"],
  );
  assert.deepEqual(history[0].task, desk.task("T1"));
  assert.deepEqual(history.at(-1).task, desk.task("T2"));
  assert.deepEqual(
    history.slice(1, -1),
    entries()
      .filter((e) => e.type === "commandRefused" && e.assetId === "A1")
      .map(({ action, reason, decidedAt, actor }) => ({
        type: "refused",
        action,
        reason,
        decidedAt,
        ...(actor.kind === "interface" && { requestedBy: deskId.deviceId }),
      })),
  );
  for (const decision of await north.workHistory("A1"))
    assert.equal(decision.requestedBy, undefined);
  assert.deepEqual(await desk.assetAt("A1", history[2].decidedAt), before.assets[0]);
  assert.equal((await desk.workHistory(assetId))[0].action.command, "return-home");
});

function setting(value, assetId = "A1") {
  return { type: "setting", requestId: "hold", assetId, setting: { setting: "pause", value } };
}
function applied(value, measuredAt) {
  return {
    type: "report",
    requestId: "applied",
    assetId: "A1",
    reportId: "setting",
    measurement: { report: "setting", setting: "pause", value, measuredAt },
  };
}
function changed(client, id = "A1") {
  return new Promise((resolve) => {
    const stop = client.watchAsset(id, (asset) => {
      stop();
      resolve(asset);
    });
  });
}
test("Pause and resume preserve work, independent of applied reports and registration switches", async (t) => {
  const { north, desk, open, entries } = await setup(t);
  const south = await open({ kind: "gateway", name: "South" });
  const { assetId } = await register(north, {
    ...scout,
    name: "Buddy",
    description: { ...scout.description, settings: [] },
  });
  assert.equal((await desk.request(setting(true, assetId))).type, "refused");
  assert.equal((await desk.request(setting(true, "A99"))).type, "refused");
  assert.equal((await north.request(setting(true))).type, "refused");
  await desk.request(command({ command: "land" }));
  const task = desk.task("T1");
  for (const value of [true, false]) {
    const past = desk.asset("A1").reports;
    assert.equal((await desk.request(setting(value))).type, "accepted");
    const request = entries().at(-1);
    assert.deepEqual(request, {
      type: "settingRequested",
      source: "core",
      actor: desk.session,
      assetId: "A1",
      setting: setting(value).setting,
      decidedAt: request.decidedAt,
    });
    const current = desk.asset("A1");
    assert.deepEqual(current.requestedSettings, { pause: value });
    assert.deepEqual(current.reports, past);
    assert.deepEqual(await desk.assetAt("A1", request.decidedAt), current);
    const report = applied(value, new Date(Date.parse(request.decidedAt) + 1).toISOString());
    assert.equal((await south.request(report)).type, "refused");
    assert.equal((await desk.request(report)).type, "refused");
    const updated = changed(desk);
    assert.equal((await north.request(report)).type, "accepted");
    assert.deepEqual((await updated).reports, [report.measurement]);
    assert.deepEqual(desk.asset("A1").wantedQueue, ["T1"]);
    assert.deepEqual(desk.task("T1"), task);
    assert.deepEqual(await desk.assetAt("A1", report.measurement.measuredAt), desk.asset("A1"));
  }
  for (const [gateway, id] of [
    [south, "A3"],
    [north, "A4"],
  ]) {
    assert.equal((await register(gateway)).assetId, id);
    assert.deepEqual(gateway.asset(id).wantedQueue, []);
    assert.deepEqual(gateway.asset(id).requestedSettings, {});
    assert.deepEqual(gateway.asset(id).reports, []);
    if (gateway === south) {
      assert.equal((await desk.request(setting(true, id))).type, "accepted");
      assert.equal((await desk.request(command({ command: "land" }, id))).taskId, "T2");
    }
  }
  assert.deepEqual(north.asset("A1").wantedQueue, ["T1"]);
  assert.deepEqual(north.asset("A3").wantedQueue, ["T2"]);
});

test("Every Gateway sees operational work on both transports, only its owner receives delivery work", async (t) => {
  let token;
  const frames = capture(t, (value) => {
    token ??= value;
  });
  const { north, desk, open, url } = await setup(t);
  const south = await open({ kind: "gateway", name: "South" });
  await register(south);
  const action = { command: "land" };
  const both = Promise.all([changed(north), changed(south)]);
  await desk.request(command(action));
  await both;
  await desk.request(command({ command: "takeoff", altitude: 1 }));
  const holding = Promise.all([changed(north), changed(south)]);
  await desk.request(setting(true));
  await holding;
  const { execution, attribution } = desk.task("T1");
  const operational = {
    id: "T1",
    assetId: "A1",
    action,
    execution,
    createdAt: attribution.createdAt,
  };
  const fresh = await open({ kind: "gateway", name: "East" });
  const history = await desk.workHistory("A1");
  const { requestedBy, ...refusal } = history[1];
  assert.equal(requestedBy, deskId.deviceId);
  const expected = [
    { type: "accepted", task: operational, decidedAt: operational.createdAt },
    refusal,
  ];
  for (const gateway of [north, south, fresh]) {
    assert.deepEqual(gateway.picture().tasks, [operational]);
    assert.deepEqual(gateway.asset("A1"), desk.asset("A1"));
    assert.deepEqual(await gateway.workHistory("A1"), expected);
    assert.deepEqual(await gateway.assetAt("A1", operational.createdAt), {
      ...desk.asset("A1"),
      requestedSettings: {},
    });
    assert.equal((await gateway.request(command(action))).type, "refused");
    expected.push((await desk.workHistory("A1")).at(-1));
  }
  for (const i of [0, 2, 3])
    assert.doesNotMatch(
      JSON.stringify(frames[i]),
      /secret-device|Secret desk|createdBy|attribution|historyToken|admin/,
    );
  assert.ok(token);
  const endpoint = url + "/runs/" + north.run + "/assets/A1/work";
  const response = await fetch(endpoint + "?kind=interface", {
    headers: { Authorization: "Bearer secret-device" },
  });
  assert.deepEqual((await response.json()).decisions, expected);
  assert.deepEqual(north.delivery("A1"), {
    tasks: [operational],
    requestedSettings: { pause: true },
  });
  assert.equal(south.delivery("A1"), undefined);
  assert.equal(desk.delivery("A1"), undefined);
  const untilClosed = frames[1].closed;
  desk.close();
  await untilClosed;

  const expired = await fetch(endpoint, { headers: { Authorization: "Bearer " + token } });
  assert.deepEqual((await expired.json()).decisions, expected);
  assert.equal(north.delivery("A2"), undefined);
  assert.deepEqual(south.delivery("A2"), { tasks: [], requestedSettings: {} });
});

test("A restarted Gateway waits for its saved ID and recovers each pending Task once", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const peers = capture(t);
  const { north, desk, open, entries, advance } = await setup(t);
  const gatewayId = north.session.id;
  const assetId = "A1";
  await north.request({
    type: "availability",
    assetId,
    requestId: "refresh",
    availableCommands: ["land"],
  });
  await north.request({
    type: "availability",
    assetId,
    requestId: "remove",
    availableCommands: [],
  });
  await north.request({ type: "contact", assetId, requestId: "out", status: "no" });
  assert.equal((await desk.request(command({ command: "land" }))).taskId, "T1");
  const restarted = open({ ...northId, gatewayId });

  assert.equal((await peers[2].closed).code, 4009);
  await setImmediate();
  t.mock.timers.tick(999);
  assert.equal(peers.length, 3);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.equal(peers.length, 4);
  assert.equal((await peers[3].closed).code, 4009);
  await setImmediate();
  assert.equal(
    (await north.request({ type: "health", requestId: "still", health: "healthy" })).type,
    "accepted",
  );
  const down = changed(desk);
  north.close();
  await down;
  assert.equal(desk.gateway(gatewayId).contact.status, "no");
  assert.equal((await desk.request(command({ command: "return-home" }))).taskId, "T2");
  await desk.request(setting(true));
  advance(365 * 24 * 60 * 60 * 1000);
  t.mock.timers.tick(1000);
  const back = await restarted;
  assert.deepEqual(back.session, north.session);
  assert.deepEqual(
    back.picture().gateways.map((g) => g.id),
    [gatewayId],
  );
  assert.deepEqual(back.gateway(gatewayId).assetIds, ["A1"]);
  assert.deepEqual(
    back.delivery("A1").tasks.map((t) => t.id),
    ["T1", "T2"],
  );
  assert.deepEqual(back.delivery("A1").requestedSettings, { pause: true });
  assert.equal(
    (await back.request({ type: "contact", assetId, requestId: "in", status: "yes" })).type,
    "accepted",
  );
  assert.deepEqual(back.asset(assetId).wantedQueue, ["T1", "T2"]);
  assert.deepEqual(
    back.picture().tasks.map((t) => t.execution.state),
    ["pending", "pending"],
  );
  assert.equal(entries().filter((e) => e.type === "registered").length, 1);
  assert.equal(entries().filter((e) => e.type === "taskRequested").length, 2);
  assert.equal(
    entries().filter((e) => e.type === "connected" && e.actor.kind === "gateway").length,
    2,
  );
});

function reorder(wantedQueue) {
  return { type: "reorder", requestId: "sort", assetId: "A1", wantedQueue };
}
test("Only an Interface can replace the complete wanted order without confirming work", async (t) => {
  const { north, desk, entries } = await setup(t);
  await register(north);
  for (const id of ["A1", "A1", "A2"]) await desk.request(command({ command: "land" }, id));
  const before = desk.picture();
  for (const ids of [["T1"], ["T1", "T3"], ["T1", "T2", "T9"]])
    assert.equal((await desk.request(reorder(ids))).type, "refused");
  await assert.rejects(desk.request(reorder(["T1", "T1"])), ValidationError);
  const wantedQueue = ["T2", "T1"];
  assert.equal((await north.request(reorder(wantedQueue))).type, "refused");
  assert.deepEqual(desk.picture(), before);
  assert.equal((await desk.request(reorder(wantedQueue))).type, "accepted");
  assert.deepEqual(desk.picture().tasks, before.tasks);
  const entry = entries().at(-1);
  assert.deepEqual(entry, {
    type: "reordered",
    source: "core",
    actor: desk.session,
    assetId: "A1",
    decidedAt: entry.decidedAt,
    wantedQueue,
  });
  assert.deepEqual(desk.asset("A1"), { ...before.assets[0], wantedQueue });
  assert.deepEqual(await desk.assetAt("A1", entry.decidedAt), desk.asset("A1"));
  const operational = { type: "reordered", decidedAt: entry.decidedAt, wantedQueue };
  assert.deepEqual((await north.workHistory("A1")).at(-1), operational);
  assert.deepEqual((await desk.workHistory("A1")).at(-1), {
    ...operational,
    requestedBy: deskId.deviceId,
  });
});

const atSecond = (second) =>
  new Date(Date.parse("2026-12-25T10:00:00Z") + second * 1000).toISOString();
function confirm(taskIds, second = 10) {
  return {
    type: "queue",
    assetId: "A1",
    requestId: "queue",
    reportId: "trace",
    queue: { taskIds, effectiveAt: atSecond(second) },
  };
}

test("Only the owning Gateway can confirm membership and only pending members advance", async (t) => {
  const frames = capture(t);
  const { north, desk, entries, open } = await setup(t);
  const south = await open({ kind: "gateway", name: "South" });
  await register(north);
  for (const id of ["A1", "A1", "A1", "A2"]) await desk.request(command({ command: "land" }, id));
  const before = await desk.workHistory("A1");
  const report = confirm(["T2", "T1"], 14);
  for (const [sender, input] of [
    [south, report],
    [desk, report],
    [north, confirm(["T1", "T4"])],
    [north, confirm(["T9"])],
  ])
    assert.equal((await sender.request(input)).type, "refused");
  assert.equal(north.asset("A1").queue, undefined);
  const seen = changed(south);
  assert.equal((await north.request(report)).type, "accepted");
  assert.deepEqual((await seen).queue, report.queue);
  const entry = entries().at(-1);
  assert.deepEqual(entry, {
    type: "queue",
    actor: north.session,
    source: "A1",
    receivedAt: entry.receivedAt,
    queue: report.queue,
  });
  const updates = frames[0].filter((f) => f.fromCore?.records?.assets[0]?.queue);
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0].fromCore.records.tasks.map((t) => t.id).sort(), ["T1", "T2"]);
  assert.equal(south.task("T3").execution.state, "pending");
  assert.deepEqual(await desk.workHistory("A1"), [
    ...before,
    { type: "queue", gatewayId: "G1", receivedAt: entry.receivedAt, queue: report.queue },
  ]);
  assert.equal((await desk.assetAt("A1", atSecond(13))).queue, undefined);
  assert.deepEqual(await desk.assetAt("A1", atSecond(14)), north.asset("A1"));
  await north.request(confirm(["T1"], 16));
  assert.equal(north.task("T1").execution.eventTime, atSecond(14));
  assert.equal(north.task("T2").execution.state, "queued");
  assert.deepEqual(
    north.delivery("A1").tasks.map((task) => task.id),
    ["T1", "T2", "T3"],
  );
});

function execution(taskId, state, second, reason) {
  return {
    type: "task",
    assetId: "A1",
    requestId: "execute",
    reportId: "trace",
    update: {
      taskId,
      state,
      eventTime: atSecond(second),
      ...(reason === undefined ? {} : { reason }),
    },
  };
}

test("Only a change of running Task moves the route origin while a return awaits its outcome", async (t) => {
  const { desk, north, restart } = await setup(t);
  await desk.request(command({ command: "return-home" }));
  await desk.request(command({ command: "move-to", position: { latitude: 1, longitude: 2 } }));
  await north.request(execution("T1", "running", 10));
  await north.request(execution("T2", "running", 10));
  await north.request(execution("T2", "running", 20));
  assert.equal(north.asset("A1").routeOriginSince, atSecond(10));

  // A late report shows that the Move actually resumed after an interruption.
  await north.request(execution("T1", "running", 15));
  assert.equal(north.asset("A1").routeOriginSince, atSecond(20));
  await north.request(execution("T2", "failed", 25, "Wheel stuck"));
  await north.request(execution("T1", "cancelled", 30));
  assert.equal(north.asset("A1").routeOriginSince, atSecond(25));
  assert.equal((await desk.assetAt("A1", atSecond(22))).routeOriginSince, atSecond(20));
  assert.equal((await restart()).asset("A1").routeOriginSince, atSecond(25));
});

test("A queue omission ends the return for routing before its cancellation arrives", async (t) => {
  const { desk, north } = await setup(t);
  await desk.request(command({ command: "return-home" }));
  await north.request(execution("T1", "running", 10));
  await north.request(confirm([], 12));
  assert.equal(north.asset("A1").routeOriginSince, atSecond(12));
  await north.request(execution("T1", "cancelled", 15));
  assert.equal(north.asset("A1").routeOriginSince, atSecond(12));
});

test("A return without a start report needs a new Position on completion or during catch-up", async (t) => {
  const { desk, north } = await setup(t);
  const backlog = (gatewayPending) =>
    north.request({
      type: "backlog",
      requestId: "gap",
      assetId: "A1",
      gatewayPending,
      fieldlinkPending: false,
    });
  await desk.request(command({ command: "return-home" }));
  await backlog(true);
  await north.request(execution("T1", "failed", 10, "No home"));
  assert.equal(north.asset("A1").routeOriginSince, atSecond(10));
  await backlog(false);
  assert.equal(north.asset("A1").routeOriginSince, undefined);
  await north.request(execution("T1", "running", 8));
  assert.equal(north.asset("A1").routeOriginSince, atSecond(10));
  await desk.request(command({ command: "return-home" }));
  await north.request(execution("T2", "done", 20));
  assert.equal(north.asset("A1").routeOriginSince, atSecond(20));
});

test("Running pins both heads, waiting work can move, and outcomes preserve the original Task and raw queue", async (t) => {
  const frames = capture(t);
  const { north, desk, open, entries, advance } = await setup(t);
  const south = await open({ kind: "gateway", name: "South" });
  await register(north);
  for (const id of ["A1", "A1", "A1", "A2"]) await desk.request(command({ command: "land" }, id));
  const original = desk.task("T2");
  const report = confirm(["T1", "T2"], 10);
  advance(2000);
  await north.request(report);
  const running = execution("T2", "running", 12, "moving");
  for (const [sender, input] of [
    [desk, running],
    [south, running],
    [north, execution("T4", "running", 12)],
    [north, execution("T9", "running", 12)],
  ])
    assert.equal((await sender.request(input)).type, "refused");
  for (const input of [
    execution("T2", "queued", 12),
    execution("T2", "failed", 12),
    execution("T2", "failed", 12, " \t\n"),
  ])
    await assert.rejects(north.request(input), ValidationError);
  const started = changed(desk);
  assert.equal((await north.request(running)).type, "accepted");
  const asset = await started;
  assert.deepEqual(asset.running, running.update);
  assert.deepEqual(asset.wantedQueue, ["T2", "T1", "T3"]);
  assert.deepEqual(asset.queue, { effectiveAt: atSecond(10), taskIds: ["T2", "T1"] });
  assert.deepEqual(desk.task("T2").execution, {
    state: "running",
    eventTime: atSecond(12),
    reason: "moving",
    cancelRequested: false,
  });
  assert.equal((await desk.request(reorder(["T1", "T2", "T3"]))).type, "refused");
  assert.equal((await desk.request(reorder(["T2", "T3", "T1"]))).type, "accepted");
  advance(3000);
  const reason = execution("T2", "running", 16, "waiting for clearance");
  await north.request(reason);
  assert.equal(north.task("T2").execution.reason, reason.update.reason);
  assert.deepEqual(north.asset("A1").running, reason.update);
  const raw = confirm(["T1", "T2", "T3"], 17);
  await north.request(raw);
  assert.deepEqual(north.asset("A1").queue, {
    effectiveAt: atSecond(17),
    taskIds: ["T2", "T1", "T3"],
  });
  assert.equal(north.task("T2").execution.state, "running");
  const done = execution("T2", "done", 18);
  await north.request(done);
  assert.deepEqual(north.task("T2").execution, {
    state: "done",
    eventTime: atSecond(18),
    cancelRequested: false,
  });
  assert.equal(north.asset("A1").running, undefined);
  assert.deepEqual(north.asset("A1").queue.taskIds, ["T1", "T3"]);
  assert.deepEqual(north.asset("A1").wantedQueue, ["T3", "T1"]);
  const failed = execution("T1", "failed", 19, "blocked");
  const cancelled = execution("T3", "cancelled", 20);
  await north.request(failed);
  await north.request(cancelled);
  assert.deepEqual(north.task("T1").execution, {
    state: "failed",
    eventTime: atSecond(19),
    reason: "blocked",
    cancelRequested: false,
  });
  assert.equal(north.task("T3").execution.state, "cancelled");
  assert.deepEqual(north.asset("A1").wantedQueue, []);
  assert.deepEqual(north.asset("A1").queue, { taskIds: [], effectiveAt: atSecond(17) });
  const fresh = await open({ ...deskId, deviceId: "new" });
  assert.deepEqual(fresh.picture().tasks, desk.picture().tasks);
  assert.deepEqual(fresh.asset("A1"), north.asset("A1"));
  assert.deepEqual(fresh.task("T2").attribution, original.attribution);
  assert.deepEqual(await desk.assetAt("A1", atSecond(12)), asset);
  assert.deepEqual(await desk.assetAt("A1", atSecond(20)), north.asset("A1"));
  const history = await desk.workHistory("A1");
  assert.deepEqual(history[1].task, original);
  assert.deepEqual(
    history.filter((e) => e.type === "queue").map((e) => e.queue),
    [report.queue, raw.queue],
  );
  const events = entries().filter((e) => e.type === "task");
  assert.deepEqual(
    events.map((e) => e.update),
    [running.update, reason.update, done.update, failed.update, cancelled.update],
  );
  for (const event of events) {
    assert.deepEqual(event.actor, north.session);
    assert.equal(event.source, "A1");
  }
  assert.deepEqual(
    history.filter((e) => e.type === "task"),
    events.map(({ receivedAt, update }) => ({ type: "task", receivedAt, update, gatewayId: "G1" })),
  );
  const operational = await south.workHistory("A1");
  assert.deepEqual(
    operational.filter((e) => e.type === "task"),
    history.filter((e) => e.type === "task"),
  );
  assert.doesNotMatch(
    JSON.stringify([frames[0], frames[2], operational]),
    /Secret desk|secret-device|attribution|createdBy|requestedBy|historyToken|admin/,
  );
});

test("Historical Tasks show the execution at the selected instant with the reader's attribution", async (t) => {
  const { north, desk, advance } = await setup(t);
  await desk.request(command({ command: "land" }));
  const original = desk.task("T1");
  advance(7000);
  await north.request(confirm(["T1"], 10));
  await north.request(execution("T1", "running", 11, "lifting"));
  await north.request(execution("T1", "done", 12));
  for (const [second, state] of [
    [9, "pending"],
    [10, "queued"],
    [11, "running"],
    [12, "done"],
  ]) {
    const { asset, tasks } = await desk.stateAt("A1", atSecond(second));
    const execution = {
      state,
      eventTime: second === 9 ? original.attribution.createdAt : atSecond(second),
      cancelRequested: false,
    };
    if (state === "running") execution.reason = "lifting";
    assert.deepEqual(tasks, [{ ...original, execution }]);
    const { attribution, ...task } = original;
    assert.deepEqual(await north.stateAt("A1", atSecond(second)), {
      asset,
      tasks: [{ ...task, createdAt: attribution.createdAt, execution }],
    });
  }
  assert.equal(desk.task("T1").execution.state, "done");
});

test("Queue differences follow confirmation, reorder and completion", async (t) => {
  const { north, desk } = await setup(t);
  assert.equal(desk.queueDiffers("A1"), false);
  for (let i = 0; i < 2; i++) await desk.request(command({ command: "land" }));
  assert.equal(desk.queueDiffers("A1"), true);
  await north.request(confirm(["T1", "T2"]));
  assert.equal(north.queueDiffers("A1"), false);
  await desk.request(reorder(["T2", "T1"]));
  assert.equal(desk.queueDiffers("A1"), true);
  await north.request(execution("T1", "done", 12));
  assert.equal(north.queueDiffers("A1"), false);
});

test("Core refuses blank failures on the wire and accepts a correction on the same connection", async (t) => {
  const { north, desk, url, entries } = await setup(t);
  await desk.request(command({ command: "land" }));
  const down = changed(desk);
  north.close();
  await down;
  const socket = new WebSocket(url.replace("https", "wss"));
  t.after(() => socket.close());
  await new Promise((resolve) => (socket.onopen = resolve));
  function exchange(input) {
    return new Promise((resolve) => {
      socket.onmessage = (event) => {
        const reply = JSON.parse(event.data);
        if (reply.type === "snapshot" || reply.requestId === input.requestId) resolve(reply);
      };
      socket.send(JSON.stringify(input));
    });
  }
  await exchange({ ...northId, gatewayId: "G1", type: "connect", version: 1 });
  for (const reason of [undefined, "", " \t\n"]) {
    const reply = await exchange(execution("T1", "failed", 10, reason));
    assert.equal(reply.type, "refused");
    assert.match(reply.reason, /reason/);
  }
  assert.equal(entries().filter((e) => e.type === "task").length, 0);
  assert.equal((await exchange(execution("T1", "failed", 11, "obstacle"))).type, "accepted");
  assert.equal(entries().at(-1).update.reason, "obstacle");
});

async function disconnectOwner(desk, gateway) {
  const down = new Promise((resolve) => {
    const stop = desk.watchGateway(gateway.session.id, (record) => {
      if (record.contact.status === "no") {
        stop();
        resolve();
      }
    });
  });
  gateway.close();
  await down;
}

function cancel(taskId) {
  return { type: "cancel", requestId: "stop", taskId };
}

test("Only work never sent to its owner is cancelled by Core, even with another Gateway online", async (t) => {
  const { north, desk, open, entries } = await setup(t);
  const other = await open({ kind: "gateway", name: "Other" });
  const operator = await open({ ...deskId, deviceId: "stop-device" });
  const down = changed(desk);
  north.close();
  await down;
  await desk.request(command({ command: "land" }));
  const accepted = desk.task("T1");
  assert.equal((await other.request(cancel("T1"))).type, "refused");
  assert.equal((await operator.request(cancel("T1"))).type, "accepted");
  const entry = entries().at(-1);
  assert.equal(entry.type, "cancelRequested");
  assert.deepEqual(entry.actor, operator.session);
  assert.deepEqual(entry.targets, [{ taskId: "T1", confirmedBy: "core" }]);
  const at = entry.decidedAt;
  const task = operator.task("T1");
  assert.deepEqual(task.execution, { state: "cancelled", eventTime: at, cancelRequested: false });
  assert.deepEqual(task.cancellation, {
    requestedBy: "stop-device",
    requestedAt: at,
    confirmedBy: "core",
    confirmedAt: at,
  });
  assert.deepEqual((await operator.stateAt("A1", at)).tasks, [task]);
  assert.deepEqual((await operator.stateAt("A1", accepted.attribution.createdAt)).tasks, [
    accepted,
  ]);
  const history = await operator.workHistory("A1");
  assert.deepEqual(history[0].task, accepted);
  assert.deepEqual(history[1], {
    type: "cancelRequested",
    requestedBy: "stop-device",
    decidedAt: at,
    targets: entry.targets,
  });
  const back = await open({ ...northId, gatewayId: "G1" });
  assert.deepEqual(back.delivery("A1"), { tasks: [], requestedSettings: {} });
  assert.equal(back.task("T1").cancellation.confirmedBy, "core");
  for (const gateway of [back, other]) {
    const views = [
      gateway.picture(),
      await gateway.workHistory("A1"),
      await gateway.stateAt("A1", at),
    ];
    assert.doesNotMatch(JSON.stringify(views), /secret-device|stop-device|requestedBy|attribution/);
  }
  assert.equal((await operator.request(cancel("T1"))).type, "refused");
});

function confirmUnsent(taskId) {
  return { type: "confirmUnsent", requestId: "drop", assetId: "A1", taskId };
}

test("A pending Task sent by update or snapshot survives disconnect until its Gateway confirms no Fieldlink handoff", async (t) => {
  const { north, desk, open, entries } = await setup(t);
  const other = await open({ kind: "gateway", name: "Other" });
  await desk.request(command({ command: "land" }));
  assert.equal((await north.request(confirmUnsent("T1"))).type, "refused");
  await disconnectOwner(desk, north);
  await desk.request(command({ command: "land" }));
  await desk.request(cancel("T1"));
  assert.equal(desk.task("T1").execution.state, "pending");
  assert.equal(desk.task("T1").execution.cancelRequested, true);
  const back = await open({ ...northId, gatewayId: "G1" });
  assert.deepEqual(back.delivery("A1").cancellations, ["T1"]);
  await disconnectOwner(desk, back);
  await desk.request(cancel("T2"));
  const pending = desk.task("T2");
  assert.deepEqual(desk.outstandingCancellations("A1"), ["T1", "T2"]);
  assert.deepEqual((await desk.stateAt("A1", pending.cancellation.requestedAt)).tasks[1], pending);
  const owner = await open({ ...northId, gatewayId: "G1" });
  assert.deepEqual(owner.delivery("A1").cancellations, ["T1", "T2"]);
  assert.equal((await desk.request(confirmUnsent("T2"))).type, "refused");
  assert.equal((await other.request(confirmUnsent("T2"))).type, "refused");
  const confirmed = new Promise((resolve) => desk.watchTask("T2", resolve));
  assert.equal((await owner.request(confirmUnsent("T2"))).type, "accepted");
  await confirmed;
  const entry = entries().at(-1);
  assert.equal(entry.type, "confirmedUnsent");
  assert.deepEqual(entry.actor, owner.session);
  assert.equal(entry.taskId, "T2");
  assert.deepEqual(desk.task("T2").cancellation, {
    ...pending.cancellation,
    confirmedBy: "G1",
    confirmedAt: entry.receivedAt,
  });
  assert.equal(desk.task("T2").execution.state, "cancelled");
  assert.deepEqual(desk.asset("A1").wantedQueue, ["T1"]);
  assert.deepEqual(owner.delivery("A1").cancellations, ["T1"]);
  assert.deepEqual((await desk.stateAt("A1", entry.receivedAt)).tasks, desk.picture().tasks);
  assert.deepEqual((await other.workHistory("A1")).at(-1), {
    type: "confirmedUnsent",
    taskId: "T2",
    gatewayId: "G1",
    receivedAt: entry.receivedAt,
  });
});

test("Fieldlink handoff or Asset evidence prevents Gateway confirmation until the actual Asset outcome", async (t) => {
  const { north, desk, open, entries } = await setup(t);
  const other = await open({ kind: "gateway", name: "Other" });
  for (let i = 0; i < 3; i++) await desk.request(command({ command: "land" }));
  const handoff = { type: "handoff", requestId: "sent", assetId: "A1", taskId: "T1" };
  assert.equal((await other.request(handoff)).type, "refused");
  assert.equal((await desk.request(handoff)).type, "refused");
  assert.equal((await north.request(handoff)).type, "accepted");
  assert.equal(entries().at(-1).type, "handedOff");
  assert.deepEqual((await desk.activity()).find(e => e.type === "handedOff"), entries().at(-1));
  await north.request(confirm(["T2", "T3"], 12));
  await north.request(execution("T2", "running", 13));
  for (const id of ["T1", "T2", "T3"]) {
    assert.equal((await desk.request(cancel(id))).type, "accepted");
    assert.equal((await north.request(confirmUnsent(id))).type, "refused");
  }
  assert.equal(north.task("T1").execution.state, "pending");
  assert.deepEqual(north.delivery("A1").cancellations, ["T1", "T2", "T3"]);
  await north.request(execution("T2", "running", 20, "stopping"));
  assert.equal(north.task("T2").execution.cancelRequested, true);
  const fresh = await open({ ...deskId, deviceId: "joining" });
  assert.deepEqual(fresh.outstandingCancellations("A1"), ["T1", "T2", "T3"]);
  assert.deepEqual(fresh.task("T2").cancellation, desk.task("T2").cancellation);
  for (const [i, state] of ["cancelled", "done", "failed"].entries()) {
    const id = "T" + (i + 1);
    const report = execution(id, state, 30 + i, state === "failed" ? "stuck" : undefined);
    const before = north.task(id);
    assert.equal((await other.request(report)).type, "refused");
    assert.equal((await north.request(report)).type, "accepted");
    const after = north.task(id);
    assert.equal(after.execution.state, state);
    assert.equal(after.execution.cancelRequested, false);
    assert.deepEqual(after.cancellation, {
      ...before.cancellation,
      confirmedBy: "A1",
      confirmedAt: report.update.eventTime,
    });
    assert.deepEqual((await north.stateAt("A1", report.update.eventTime)).tasks[i], after);
    const entry = entries().at(-1);
    assert.equal(entry.source, "A1");
    assert.deepEqual(entry.update, report.update);
  }
  assert.deepEqual(north.delivery("A1"), { tasks: [], requestedSettings: {} });
  const history = await desk.workHistory("A1");
  assert.equal(history[3].type, "handedOff");
  assert.deepEqual(
    history.slice(-3).map((d) => d.update.state),
    ["cancelled", "done", "failed"],
  );
  assert.deepEqual(
    history.slice(0, 3).map((d) => d.task.execution.state),
    ["pending", "pending", "pending"],
  );
});

function replace(action, assetId = "A1") {
  return { ...command(action, assetId), doItNow: true };
}

test("Refused Do it now preserves both queues and every Task without sending cancellation", async (t) => {
  const frames = capture(t);
  const { north, desk, entries, advance } = await setup(t);
  await register(north, {
    ...scout,
    description: { ...scout.description, commands: ["land", "takeoff"] },
  });
  await desk.request(command({ command: "land" }, "A2"));
  await desk.request(command({ command: "land" }, "A2"));
  advance(3000);
  const seen = changed(desk, "A2");
  await north.request({ ...confirm(["T1"]), assetId: "A2" });
  await seen;
  const before = desk.picture();
  const count = frames[0].length;
  for (const [caller, input, reason] of [
    [desk, replace({ command: "return-home" }, "A2"), /cannot return home/],
    [desk, replace({ command: "takeoff", altitude: 1 }, "A2"), /limit is 0 m above sea level/],
    [north, replace({ command: "land" }, "A2"), /Interface/],
    [desk, replace({ command: "land" }, "A99"), /Asset is not in this Run/],
  ]) {
    const reply = await caller.request(input);
    assert.equal(reply.type, "refused");
    assert.match(reply.reason, reason);
    const entry = entries().at(-1);
    assert.equal(entry.type, "commandRefused");
    assert.equal(entry.doItNow, true);
    assert.deepEqual(entry.actor, caller.session);
    assert.equal(entry.reason, reply.reason);
  }
  assert.deepEqual(desk.picture(), before);
  assert.deepEqual(north.asset("A2"), desk.asset("A2"));
  assert.deepEqual(north.outstandingCancellations("A2"), []);
  assert.equal(frames[0].slice(count).filter((f) => f.fromCore?.records?.tasks).length, 0);
  assert.deepEqual(
    (await desk.workHistory("A2")).slice(-3).map((d) => d.doItNow),
    [true, true, true],
  );
  assert.equal((await desk.request(command({ command: "land" }, "A2"))).taskId, "T3");
});

test("Do it now publishes one decision for all unfinished Tasks including displaced and unsent work", async (t) => {
  const frames = capture(t);
  const { north, desk, open, entries } = await setup(t);
  const other = await open({ kind: "gateway", name: "Other" });
  const operator = await open({ ...deskId, deviceId: "replace-device" });
  await register(north);
  for (const id of ["A1", "A1", "A1", "A1", "A2"])
    await desk.request(command({ command: "land" }, id));
  await north.request(execution("T1", "done", 12));
  await north.request(confirm(["T2", "T3", "T4"], 13));
  await north.request(execution("T2", "running", 14));
  await north.request(execution("T3", "running", 15));
  await disconnectOwner(desk, north);
  const unsentSeen = new Promise((resolve) => other.watchTask("T6", resolve));
  await operator.request(command({ command: "land" }));
  await unsentSeen;
  assert.deepEqual(operator.asset("A1").wantedQueue, ["T3", "T4", "T6"]);
  const before = operator.picture();
  const count = entries().length;
  const offsets = frames.map((wire) => wire.length);
  const observed = [];
  operator.watchTask("T2", () => observed.push(operator.picture()));
  const seen = new Promise((resolve) => other.watchTask("T7", resolve));
  assert.deepEqual(await operator.request(replace({ command: "return-home" })), {
    type: "accepted",
    requestId: "work",
    taskId: "T7",
  });
  await seen;
  const [entry] = entries().slice(count);
  assert.equal(entries().length, count + 1);
  assert.deepEqual(entry.actor, operator.session);
  assert.equal(entry.type, "taskRequested");
  assert.deepEqual(entry.task, operator.task("T7"));
  assert.deepEqual(entry.targets, [
    { taskId: "T2" },
    { taskId: "T3" },
    { taskId: "T4" },
    { taskId: "T6", confirmedBy: "core" },
  ]);
  assert.deepEqual(observed, [operator.picture()]);
  assert.deepEqual(operator.asset("A1").wantedQueue, ["T3", "T4", "T7"]);
  assert.deepEqual(operator.asset("A1").queue.taskIds, ["T3", "T4"]);
  assert.equal(operator.task("T7").execution.state, "pending");
  assert.equal(operator.task("T6").execution.state, "cancelled");
  assert.deepEqual(operator.outstandingCancellations("A1"), ["T2", "T3", "T4"]);
  for (const id of ["T2", "T3", "T4"])
    assert.deepEqual(operator.task(id).cancellation, {
      requestedBy: "replace-device",
      requestedAt: entry.decidedAt,
    });
  for (const id of ["T1", "T5"])
    assert.deepEqual(
      operator.task(id),
      before.tasks.find((t) => t.id === id),
    );
  for (const index of [2, 3]) {
    const updates = frames[index]
      .slice(offsets[index])
      .flatMap(({ fromCore }) =>
        fromCore?.type === "update" &&
        (fromCore.records.tasks?.length || fromCore.records.assets.length)
          ? [fromCore.records]
          : [],
      );
    assert.equal(updates.length, 1);
    assert.deepEqual(
      updates[0].tasks.map((t) => t.id),
      ["T2", "T3", "T4", "T6", "T7"],
    );
    assert.deepEqual(updates[0].assets, [operator.asset("A1")]);
  }
  const history = await operator.workHistory("A1");
  assert.deepEqual(history.at(-1), {
    type: "accepted",
    task: entry.task,
    decidedAt: entry.decidedAt,
    targets: entry.targets,
  });
  assert.equal(history[1].task.execution.state, "pending");
  assert.equal(history[1].task.cancellation, undefined);
  const past = await operator.stateAt("A1", entry.decidedAt);
  assert.deepEqual(
    past.tasks,
    operator.picture().tasks.filter((t) => t.assetId === "A1"),
  );
  assert.deepEqual(past.asset, operator.asset("A1"));
  const owner = await open({ ...northId, gatewayId: "G1" });
  assert.deepEqual(owner.delivery("A1").cancellations, ["T2", "T3", "T4"]);
  assert.deepEqual(
    owner.delivery("A1").tasks.map((t) => t.id),
    ["T3", "T4", "T7"],
  );
  assert.doesNotMatch(
    JSON.stringify([
      frames[2],
      frames[4],
      await owner.workHistory("A1"),
      await other.stateAt("A1", entry.decidedAt),
    ]),
    /replace-device|secret-device|requestedBy|attribution/,
  );
  assert.equal((await owner.request(confirmUnsent("T3"))).type, "refused");
  await owner.request(execution("T3", "done", 40));
  assert.equal(owner.task("T3").cancellation.confirmedBy, "A1");
  assert.deepEqual(owner.delivery("A1").cancellations, ["T2", "T4"]);
});

test("Late running and queue reports fill history without rolling back the head or queue time", async (t) => {
  const { north, desk, entries, advance } = await setup(t);
  await desk.request(command({ command: "land" }));
  advance(20000);
  const first = execution("T1", "running", 11, "moving");
  const latest = execution("T1", "running", 12, "landing");
  await north.request(latest);
  assert.deepEqual(north.asset("A1").queue, { taskIds: ["T1"], effectiveAt: atSecond(12) });
  assert.deepEqual(north.asset("A1").wantedQueue, ["T1"]);
  await north.request(first);
  assert.deepEqual(north.asset("A1").running, latest.update);
  assert.equal(north.task("T1").execution.reason, "landing");
  const done = execution("T1", "done", 14);
  const empty = confirm([], 15);
  const queued = confirm(["T1"], 10);
  for (const report of [done, empty, queued, execution("T1", "running", 13)])
    assert.equal((await north.request(report)).type, "accepted");
  assert.deepEqual(north.asset("A1").queue, empty.queue);
  assert.deepEqual(north.asset("A1").wantedQueue, []);
  assert.equal(north.asset("A1").running, undefined);
  assert.equal(north.task("T1").execution.state, "done");
  for (const [second, state] of [
    [10, "queued"],
    [11, "running"],
    [13, "running"],
    [14, "done"],
  ]) {
    const past = await desk.stateAt("A1", atSecond(second));
    assert.equal(past.tasks[0].execution.state, state);
    assert.equal(past.asset.queue.effectiveAt, atSecond(10));
  }
  const raw = entries().filter((e) => e.type === "task" || e.type === "queue");
  assert.deepEqual(
    raw.map((e) => e.queue ?? e.update),
    [
      latest.update,
      first.update,
      done.update,
      empty.queue,
      queued.queue,
      execution("T1", "running", 13).update,
    ],
  );
  const history = (await desk.workHistory("A1")).slice(1);
  assert.deepEqual(
    history.map((e) => e.receivedAt),
    [4, 1, 0, 5, 2, 3].map((i) => raw[i].receivedAt),
  );
});

async function checkViews(live, fresh, at) {
  const expected = { asset: live.asset("A1"), tasks: live.picture().tasks };
  assert.deepEqual(fresh.asset("A1"), expected.asset);
  assert.deepEqual(fresh.picture().tasks, expected.tasks);
  assert.deepEqual(await live.stateAt("A1", at), expected);
}

test("A completion one millisecond before creation applies from creation with its raw time", async (t) => {
  const { north, desk, entries, open, restart } = await setup(t);
  await desk.request(command({ command: "land" }));
  const { createdAt } = desk.task("T1").attribution;
  const before = new Date(Date.parse(createdAt) - 1).toISOString();
  const report = execution("T1", "done", 0);
  report.update.eventTime = before;
  const seen = changed(desk);
  await north.request(report);
  await seen;
  assert.deepEqual((await desk.stateAt("A1", before)).tasks, []);
  assert.deepEqual(desk.task("T1").execution, {
    state: "done",
    eventTime: before,
    cancelRequested: false,
  });
  assert.deepEqual(desk.asset("A1").wantedQueue, []);
  const entry = entries().at(-1);
  assert.deepEqual(entry.update, report.update);
  assert.ok(entry.receivedAt > createdAt);
  assert.deepEqual(
    (await desk.workHistory("A1")).find((e) => e.type === "task"),
    {
      type: "task",
      update: report.update,
      receivedAt: entry.receivedAt,
      gatewayId: "G1",
    },
  );
  await checkViews(desk, await open({ ...deskId, deviceId: "fresh" }), createdAt);
  const resumed = await restart();
  assert.deepEqual((await resumed.stateAt("A1", before)).tasks, []);
  assert.deepEqual((await resumed.stateAt("A1", createdAt)).tasks, [resumed.task("T1")]);
  assert.deepEqual(resumed.task("T1"), desk.task("T1"));
  assert.deepEqual(resumed.asset("A1").wantedQueue, []);
  assert.deepEqual((await resumed.workHistory("A1"))[0].update, report.update);
});

function permutations(items) {
  if (!items.length) return [[]];
  return items.flatMap((item) =>
    permutations(items.filter((other) => other !== item)).map((tail) => [item, ...tail]),
  );
}

async function displace({ desk, north, advance }, order) {
  for (let i = 0; i < 2; i++) await desk.request(command({ command: "land" }));
  advance(20000);
  const reports = [
    execution("T1", "running", 10),
    execution("T2", "running", 12),
    execution("T2", "done", 13),
    confirm([], 14),
  ];
  for (const i of order) {
    const seen = changed(desk);
    assert.equal((await north.request(reports[i])).type, "accepted");
    await seen;
  }
}

function checkDisplaced(client) {
  const asset = client.asset("A1");
  assert.equal(asset.running, undefined);
  assert.deepEqual(asset.wantedQueue, []);
  assert.deepEqual(asset.queue, { taskIds: [], effectiveAt: atSecond(14) });
  assert.equal(client.task("T1").execution.state, "running");
  assert.equal(client.task("T2").execution.state, "done");
}

test("Delayed T1 outcome never promotes a displaced head", async (t) => {
  const orders = permutations([0, 1, 2, 3]);
  assert.equal(orders.length, 24);
  for (const order of orders) {
    await t.test(order.join(", "), async (t) => {
      const context = await setup(t);
      const { north, desk, open } = context;
      await north.request({ type: "contact", requestId: "radio", status: "yes", assetId: "A1" });
      await displace(context, order);
      checkDisplaced(desk);
      checkDisplaced(north);
      await checkViews(desk, await open({ ...deskId, deviceId: "fresh" }), atSecond(14));
      assert.equal((await desk.assetAt("A1", atSecond(10))).running.taskId, "T1");
      assert.equal((await desk.assetAt("A1", atSecond(12))).running.taskId, "T2");
      assert.equal((await desk.assetAt("A1", atSecond(13))).running, undefined);
      const historical = await desk.stateAt("A1", atSecond(14));
      const resumed = await context.restart();
      checkDisplaced(resumed);
      assert.deepEqual(await resumed.stateAt("A1", atSecond(14)), historical);
      const stale = { queues: true, taskIds: ["T1"] };
      assert.deepEqual(resumed.asset("A1").staleWork, stale);
      await resumed.request(cancel("T1"));
      checkDisplaced(resumed);
      assert.deepEqual(resumed.asset("A1").staleWork, stale);
      assert.deepEqual(resumed.outstandingCancellations("A1"), ["T1"]);
      const requestedAt = resumed.task("T1").cancellation.requestedAt;
      await checkViews(resumed, await open(deskId), requestedAt);
      const stillOffline = await context.restart();
      assert.deepEqual(stillOffline.asset("A1"), resumed.asset("A1"));
      assert.deepEqual(stillOffline.task("T1"), resumed.task("T1"));
      const owner = await open({ ...northId, gatewayId: "G1" });
      assert.deepEqual(owner.delivery("A1").cancellations, ["T1"]);
      assert.equal(owner.asset("A1").staleWork, undefined);
      await owner.request(execution("T1", "done", 11));
      assert.equal(owner.task("T1").execution.state, "done");
      assert.deepEqual(owner.asset("A1"), await owner.assetAt("A1", atSecond(14)));
      assert.equal(owner.asset("A1").running, undefined);
    });
  }
});

test("Contact loss marks both queues and every unfinished Task stale through cancellation", async (t) => {
  const frames = capture(t);
  const context = await setup(t);
  const { north, desk, open, entries } = context;
  const other = await open({ kind: "gateway", name: "South" });
  const contact = { type: "contact", requestId: "radio", status: "yes", assetId: "A1" };
  await north.request(contact);
  await displace(context, [2, 3, 1, 0]);
  const lost = changed(desk);
  await north.request({ ...contact, status: "no" });
  await lost;
  const stale = { queues: true, taskIds: ["T1"] };
  assert.deepEqual(desk.asset("A1").staleWork, stale);
  checkDisplaced(desk);
  assert.equal((await other.request(cancel("T1"))).type, "refused");
  assert.equal((await desk.request(cancel("T1"))).type, "accepted");
  const requestedAt = entries().at(-1).decidedAt;
  const pending = desk.task("T1");
  assert.deepEqual(pending.cancellation, { requestedAt, requestedBy: deskId.deviceId });
  assert.equal(pending.execution.cancelRequested, true);
  assert.deepEqual(desk.asset("A1").staleWork, stale);
  await checkViews(desk, await open({ ...deskId, deviceId: "fresh" }), requestedAt);
  assert.deepEqual(north.delivery("A1").cancellations, ["T1"]);
  assert.equal((await north.request(confirmUnsent("T1"))).type, "refused");
  assert.deepEqual(other.asset("A1").staleWork, stale);
  assert.deepEqual((await other.stateAt("A1", requestedAt)).asset.staleWork, stale);
  assert.equal(other.delivery("A1"), undefined);
  const restored = changed(desk);
  await north.request(contact);
  assert.equal((await restored).staleWork, undefined);
  assert.deepEqual(desk.task("T1"), pending);
  checkDisplaced(desk);
  const done = execution("T1", "done", 11);
  for (const sender of [other, desk]) assert.equal((await sender.request(done)).type, "refused");
  const settled = changed(desk);
  await north.request(done);
  await settled;
  const entry = entries().at(-1);
  assert.deepEqual(entry.update, done.update);
  assert.deepEqual(entry.actor, north.session);
  assert.equal(entry.source, "A1");
  assert.deepEqual(desk.task("T1").cancellation, {
    ...pending.cancellation,
    confirmedBy: "A1",
    confirmedAt: atSecond(11),
  });
  assert.equal(desk.task("T1").execution.state, "done");
  assert.deepEqual(desk.outstandingCancellations("A1"), []);
  const past = await desk.stateAt("A1", requestedAt);
  assert.deepEqual(past.asset.staleWork, { queues: true, taskIds: [] });
  assert.deepEqual(past.tasks[0], desk.task("T1"));
  await checkViews(desk, await open({ ...deskId, deviceId: "final" }), entry.receivedAt);
  const fresh = await open({ kind: "gateway", name: "East" });
  await checkViews(other, fresh, entry.receivedAt);
  assert.deepEqual(other.task("T1").cancellation, {
    requestedAt,
    confirmedBy: "A1",
    confirmedAt: atSecond(11),
  });
  assert.doesNotMatch(
    JSON.stringify([
      frames[0],
      frames[2],
      fresh.picture(),
      await other.workHistory("A1"),
      await other.stateAt("A1", entry.receivedAt),
    ]),
    /secret-device|Secret desk|requestedBy|attribution|createdBy|historyToken|admin/,
  );
});

test("Losing the Gateway marks displaced and waiting work stale until its saved contact returns", async (t) => {
  const context = await setup(t);
  const { desk, north, open, entries } = context;
  await north.request({ type: "contact", requestId: "radio", assetId: "A1", status: "yes" });
  await displace(context, [0, 1, 2, 3]);
  await desk.request(command({ command: "land" }));
  await north.request(confirm(["T3"], 15));
  await disconnectOwner(desk, north);
  const at = entries().at(-1).decidedAt;
  assert.deepEqual(desk.asset("A1").staleWork, { queues: true, taskIds: ["T1", "T3"] });
  await checkViews(desk, await open({ ...deskId, deviceId: "offline" }), at);
  await desk.request(command({ command: "land" }));
  assert.deepEqual(desk.asset("A1").staleWork.taskIds, ["T1", "T3", "T4"]);
  await desk.request(cancel("T4"));
  assert.deepEqual(desk.asset("A1").staleWork.taskIds, ["T1", "T3"]);
  const back = await open({ ...northId, gatewayId: "G1" });
  assert.equal(back.asset("A1").staleWork, undefined);
  assert.deepEqual(
    back.delivery("A1").tasks.map((task) => task.id),
    ["T3"],
  );
  assert.equal(back.task("T1").execution.state, "running");
  assert.equal(back.task("T4").cancellation.confirmedBy, "core");
});

test("A late conflicting outcome stays in history without replacing the confirmed outcome", async (t) => {
  const { desk, north } = await setup(t);
  await desk.request(command({ command: "land" }));
  await north.request(execution("T1", "done", 12));
  const done = north.task("T1");
  await north.request(execution("T1", "failed", 10, "blocked"));
  assert.deepEqual(north.task("T1"), done);
  assert.deepEqual((await north.stateAt("A1", atSecond(12))).tasks, [done]);
  assert.deepEqual(
    (await north.workHistory("A1")).slice(1).map((e) => e.update.state),
    ["failed", "done"],
  );
});

test("Restart preserves owner updates, snapshots and Fieldlink handoffs separately from unsent work", async (t) => {
  const { north, desk, open, restart, entries } = await setup(t);
  await open({ kind: "gateway", name: "Other" });
  await desk.request(command({ command: "land" }));
  await north.request({ type: "handoff", requestId: "sent", assetId: "A1", taskId: "T1" });
  await disconnectOwner(desk, north);
  await desk.request(command({ command: "land" }));
  const owner = await open({ ...northId, gatewayId: "G1" });
  assert.deepEqual(owner.asset("A1").wantedQueue, ["T1", "T2"]);
  await disconnectOwner(desk, owner);
  await desk.request(command({ command: "land" }));
  const back = await restart();
  for (const id of ["T1", "T2", "T3"]) await back.request(cancel(id));
  assert.deepEqual(back.outstandingCancellations("A1"), ["T1", "T2"]);
  assert.equal(back.task("T3").cancellation.confirmedBy, "core");
  const again = await open({ ...northId, gatewayId: "G1" });
  assert.deepEqual(again.delivery("A1").cancellations, ["T1", "T2"]);
  assert.equal((await again.request(confirmUnsent("T1"))).type, "refused");
  assert.equal((await again.request(confirmUnsent("T2"))).type, "accepted");
  const last = await restart();
  assert.deepEqual(last.outstandingCancellations("A1"), ["T1"]);
  assert.equal(last.task("T2").cancellation.confirmedBy, "G1");
  assert.deepEqual(
    entries()
      .filter((e) => e.type === "dispatched")
      .map((e) => [e.gatewayId, e.taskId]),
    [
      ["G1", "T1"],
      ["G1", "T2"],
    ],
  );
});

test("A running rover fills the maintenance gap and confirms cancellation under the same IDs", async (t) => {
  let oldToken;
  const frames = capture(t, (value) => {
    oldToken ??= value;
  });
  const context = await setup(t, {
    ...scout,
    description: { ...scout.description, reports: ["position"] },
  });
  const { north, desk, open, entries, restart, advance } = context;
  function fix(second) {
    return {
      type: "report",
      requestId: "fix",
      assetId: "A1",
      reportId: "trace",
      measurement: {
        report: "position",
        measuredAt: atSecond(second),
        position: { latitude: second, longitude: 0 },
      },
    };
  }
  for (const request of [
    { type: "contact", requestId: "radio", status: "yes", assetId: "A1" },
    { type: "health", requestId: "health", health: "healthy" },
    { type: "availability", requestId: "available", assetId: "A1", availableCommands: ["land"] },
    {
      type: "backlog",
      requestId: "gap",
      assetId: "A1",
      gatewayPending: true,
      fieldlinkPending: false,
    },
    fix(8),
    applied(false, atSecond(9)),
  ])
    assert.equal((await north.request(request)).type, "accepted");
  await desk.request(setting(true));
  await desk.request(command({ command: "land" }));
  await desk.request(command({ command: "return-home" }));
  await desk.request(reorder(["T2", "T1"]));
  const refused = await desk.request(replace({ command: "takeoff", altitude: 1 }));
  assert.equal(refused.type, "refused");
  advance(10000);
  await north.request(confirm(["T2", "T1"], 20));
  await north.request(execution("T2", "running", 21));
  const history = await desk.workHistory("A1");
  const trail = await desk.trail("A1");
  const before = await desk.stateAt("A1", atSecond(25));
  assert.equal(before.asset.running.taskId, "T2");
  assert.equal(history.find((e) => e.type === "refused").reason, refused.reason);
  const restored = await restart();
  assert.equal(restored.run, north.run);
  const starts = entries().filter((e) => e.type === "started");
  assert.equal(starts.length, 2);
  assert.equal(starts[0].decidedAt, north.run);
  assert.ok(starts[1].decidedAt > atSecond(60));
  assert.equal(restored.gateway("G1").contact.status, "no");
  assert.equal(restored.gateway("G1").health, "healthy");
  assert.deepEqual(restored.asset("A1"), {
    ...before.asset,
    contact: { status: "no" },
    staleWork: { queues: true, taskIds: ["T1", "T2"] },
  });
  assert.deepEqual(restored.picture().tasks, before.tasks);
  assert.deepEqual(await restored.stateAt("A1", atSecond(25)), before);
  assert.deepEqual(await restored.assetAt("A1", atSecond(50)), restored.asset("A1"));
  assert.deepEqual(await restored.workHistory("A1"), history);
  assert.deepEqual(await restored.trail("A1"), trail);
  assert.ok(oldToken);
  const expired = await fetch(context.url + "/runs/" + restored.run + "/assets/A1/work", {
    headers: { Authorization: "Bearer " + oldToken },
  });
  const other = await open({ kind: "gateway", name: "Other" });
  assert.deepEqual((await expired.json()).decisions, await other.workHistory("A1"));
  const owner = await open({ ...northId, gatewayId: "G1" });
  assert.equal(owner.run, north.run);
  assert.deepEqual(owner.asset("A1"), before.asset);
  assert.equal(other.delivery("A1"), undefined);
  for (const client of [other, restored]) {
    assert.equal((await client.request(fix(50))).type, "refused");
    assert.equal((await client.request(execution("T2", "cancelled", 55))).type, "refused");
  }
  for (const second of [60, 50]) await owner.request(fix(second));
  assert.deepEqual(
    (await restored.trail("A1")).points.map((p) => p.measurement),
    [8, 50, 60].map((n) => fix(n).measurement),
  );
  assert.equal((await restored.assetAt("A1", atSecond(50))).contact.status, "no");
  assert.deepEqual((await restored.assetAt("A1", atSecond(50))).reports[0], fix(50).measurement);
  assert.deepEqual(owner.asset("A1").reports[0], fix(60).measurement);
  assert.equal((await owner.request(cancel("T2"))).type, "refused");
  await restored.request(cancel("T2"));
  assert.equal(restored.task("T2").execution.state, "running");
  assert.deepEqual(restored.outstandingCancellations("A1"), ["T2"]);
  const done = changed(restored);
  await owner.request(execution("T2", "cancelled", 98));
  await done;
  assert.equal(restored.task("T2").execution.state, "cancelled");
  assert.equal(restored.task("T2").cancellation.confirmedBy, "A1");
  assert.equal(restored.task("T2").cancellation.requestedBy, deskId.deviceId);
  const log = entries();
  assert.equal(log.filter((e) => e.type === "taskRequested").length, 2);
  assert.equal(log.filter((e) => e.type === "registered").length, 1);
  assert.equal(log.filter((e) => e.type === "dispatched").length, 2);
  assert.deepEqual(log.find((e) => e.type === "commandRefused").actor, desk.session);
  assert.deepEqual(log.find((e) => e.type === "cancelRequested").actor, restored.session);
  assert.deepEqual(log.at(-1).actor, owner.session);
  assert.doesNotMatch(JSON.stringify(log), /historyToken|Bearer|trace|password/);
  assert.ok(!JSON.stringify(log).includes(oldToken));
  for (const gateway of [owner, other]) {
    assert.doesNotMatch(
      JSON.stringify([
        await gateway.workHistory("A1"),
        await gateway.stateAt("A1", atSecond(120)),
        await gateway.trail("A1"),
        ...frames.slice(3),
      ]),
      /secret-device|Secret desk|requestedBy|createdBy|attribution|historyToken|admin/,
    );
  }
});

for (const start of [13, 13.001]) {
  test(`T1 finishes at :13 and T2 keeps running from :${start} in every arrival order`, async (t) => {
    const reports = [
      confirm(["T1", "T2"], 9),
      execution("T1", "running", 10),
      execution("T1", "done", 13),
      execution("T2", "running", start),
    ];
    for (const order of permutations([0, 1, 2, 3])) {
      await t.test(order.join(", "), async (t) => {
        const { desk, north, advance, open, restart } = await setup(t);
        for (let i = 0; i < 2; i++) await desk.request(command({ command: "land" }));
        advance(20000);
        for (const i of order) {
          const seen = changed(desk);
          assert.equal((await north.request(reports[i])).type, "accepted");
          await seen;
        }
        function check(client) {
          const asset = client.asset("A1");
          assert.deepEqual(asset.running, reports[3].update);
          assert.deepEqual(asset.queue.taskIds, ["T2"]);
          assert.equal(client.task("T1").execution.state, "done");
          assert.equal(client.task("T2").execution.state, "running");
        }
        check(desk);
        check(north);
        await checkViews(desk, await open({ ...deskId, deviceId: "fresh" }), atSecond(start));
        check(await restart());
      });
    }
  });
}

async function reportWork(t, count, reports) {
  const context = await setup(t);
  const { desk, north, advance } = context;
  for (let i = 0; i < count; i++) await desk.request(command({ command: "land" }));
  advance(20000);
  for (const report of reports) {
    const seen = changed(desk);
    assert.equal((await north.request(report)).type, "accepted");
    await seen;
  }
  return context;
}

for (const ids of [[], ["T2", "T3"]]) {
  const wanted = ["T1", ...ids];
  const running = execution("T1", "running", 10);
  for (const second of [10, 14]) {
    const queue = confirm(ids, second);
    for (const order of permutations([running, queue])) {
      test(`T1 running at :10 and queue [${ids}] at :${second}, ${order[0].type} first`, async (t) => {
        const { desk, north, open, restart } = await reportWork(t, wanted.length, order);
        function check(client) {
          const asset = client.asset("A1");
          assert.deepEqual(asset.running, second === 10 ? running.update : undefined);
          assert.deepEqual(asset.queue, second === 10 ? confirm(wanted).queue : queue.queue);
          assert.deepEqual(asset.wantedQueue, wanted);
          assert.equal(client.task("T1").execution.state, "running");
        }
        check(desk);
        check(north);
        const delivery = (gateway) => gateway.delivery("A1").tasks.map((task) => task.id);
        assert.deepEqual(delivery(north), second === 10 ? wanted : ids);
        await checkViews(desk, await open({ ...deskId, deviceId: "fresh" }), atSecond(14));
        check(await restart());
        const owner = await open({ ...northId, gatewayId: "G1" });
        assert.deepEqual(delivery(owner), second === 10 ? wanted : ids);
        await owner.request(execution("T1", "done", 13));
        assert.equal(owner.task("T1").execution.state, "done");
        assert.deepEqual(owner.asset("A1").wantedQueue, ids);
        assert.deepEqual(owner.asset("A1").queue, queue.queue);
      });
    }
  }
}

for (const [action, request, wanted] of [
  ["Cancel T3", cancel("T3"), ["T1", "T3"]],
  ["Do it now", replace({ command: "land" }), ["T1", "T3", "T4"]],
]) {
  test(`${action} keeps T1 wanted after T2 finishes`, async (t) => {
    const { desk, open, restart } = await reportWork(t, 3, [
      execution("T1", "running", 10),
      execution("T2", "done", 13),
    ]);
    assert.deepEqual(desk.asset("A1").wantedQueue, ["T1", "T3"]);
    assert.equal((await desk.request(request)).type, "accepted");
    assert.deepEqual(desk.asset("A1").wantedQueue, wanted);
    await checkViews(desk, await open(deskId), desk.task("T3").cancellation.requestedAt);
    assert.deepEqual((await restart()).asset("A1").wantedQueue, wanted);
  });
}

for (const [start, late] of [[12, false], [12, true], [14, false], [14, true]]) {
  test(`T2 starts at :${start}, T1 omission arrives ${late ? "after" : "before"} a reorder`, async (t) => {
    const omission = confirm(["T2", "T3", "T4"], 12);
    const { desk, north, restart, entries } = await reportWork(t, 4, [
      execution("T1", "running", 10),
      ...(late ? [] : [omission]),
      confirm(["T2", "T3", "T4"], 15),
      execution("T2", "running", start),
    ]);
    const wanted = late ? ["T2", "T4", "T3"] : ["T2", "T1", "T4", "T3"];
    const moved = changed(north);
    assert.equal((await desk.request(reorder(wanted))).type, "accepted");
    await moved;
    const reorderedAt = entries().at(-1).decidedAt;
    if (late) await north.request(omission);
    assert.deepEqual(north.asset("A1").wantedQueue, ["T2", "T1", "T4", "T3"]);
    assert.deepEqual(await north.assetAt("A1", reorderedAt), north.asset("A1"));
    assert.deepEqual(
      north.delivery("A1").tasks.map((task) => task.id),
      ["T2", "T4", "T3"],
    );
    await north.request(execution("T2", "done", 16));
    assert.deepEqual((await restart()).asset("A1").wantedQueue, ["T1", "T4", "T3"]);
  });
}

test("Newest-first catch-up keeps the confirmed queue while T1 awaits its outcome", async (t) => {
  const reports = [
    confirm(["T3"], 14),
    execution("T2", "done", 13),
    execution("T1", "running", 10),
  ];
  for (const count of [1, 2, 3]) {
    await t.test("after " + count + " reports", async (t) => {
      const { desk, north, advance, open, restart } = await setup(t);
      for (let i = 0; i < 3; i++) await desk.request(command({ command: "land" }));
      advance(20000);
      for (const report of reports.slice(0, count)) {
        const seen = changed(desk);
        assert.equal((await north.request(report)).type, "accepted");
        await seen;
      }
      function check(client) {
        const asset = client.asset("A1");
        assert.equal(asset.running, undefined);
        assert.deepEqual(asset.queue, reports[0].queue);
        assert.equal(client.task("T1").execution.state, count === 3 ? "running" : "pending");
        assert.equal(client.task("T2").execution.state, count >= 2 ? "done" : "pending");
      }
      check(desk);
      check(north);
      await checkViews(desk, await open({ ...deskId, deviceId: "fresh" }), atSecond(14));
      assert.deepEqual(
        north.delivery("A1").tasks.map((task) => task.id),
        count === 3 ? ["T3"] : north.asset("A1").wantedQueue,
      );
      const past = await desk.stateAt("A1", atSecond(14));
      const resumed = await restart();
      check(resumed);
      assert.deepEqual(await resumed.stateAt("A1", atSecond(14)), past);
      if (count === 3) {
        assert.equal((await resumed.request(reorder(["T3", "T1"]))).type, "refused");
        assert.deepEqual(resumed.asset("A1").wantedQueue, ["T1", "T3"]);
      } else if (count === 2) {
        assert.equal((await resumed.request(reorder(["T3", "T1"]))).type, "accepted");
        const reordered = await restart();
        assert.deepEqual(reordered.asset("A1").wantedQueue, ["T3", "T1"]);
        check(reordered);
      }
    });
  }
});

test("A replacement receives the latest cancellation credit and keeps the earlier request", async (t) => {
  const { desk, open, restart } = await setup(t);
  const bob = await open({ ...deskId, deviceId: "bob" });
  await desk.request(command({ command: "land" }));
  await desk.request(cancel("T1"));
  const first = desk.task("T1").cancellation;
  assert.equal(first.requestedBy, deskId.deviceId);
  await bob.request(replace({ command: "land" }));
  const resumed = await restart();
  const [, earlier, replacement] = await resumed.workHistory("A1");
  assert.equal(earlier.requestedBy, first.requestedBy);
  assert.equal(earlier.decidedAt, first.requestedAt);
  assert.deepEqual(resumed.task("T1").cancellation, {
    requestedBy: "bob",
    requestedAt: replacement.decidedAt,
  });
});

test("The operator sees the same limit in the reply, work history and activity", async (t) => {
  const { desk } = await setup(t, {
    ...scout,
    description: { ...scout.description, settings: [], limits: { maxAltitude: 1900 } },
  });
  const action = { command: "takeoff", altitude: 1900 };
  assert.equal((await desk.request(command(action))).taskId, "T1");
  const before = desk.picture();
  const reason = "Too high. The limit is 1,900 m above sea level.";
  const reply = await desk.request(replace({ ...action, altitude: 1900.1 }));
  assert.deepEqual(reply, { type: "refused", requestId: "work", reason });
  const history = await desk.workHistory("A1");
  const activity = await desk.activity();
  assert.equal(history.at(-1).reason, reason);
  assert.equal(activity.at(-1).reason, reason);
  assert.equal((await desk.request(setting(true))).reason, "This Asset cannot pause.");
  assert.equal((await desk.request(reorder([]))).reason, "Include each Task in the queue once.");
  assert.deepEqual(await desk.workHistory("A1"), history);
  assert.deepEqual(await desk.activity(), activity);
  assert.deepEqual(desk.picture(), before);
});
