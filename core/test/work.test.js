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
async function setup(t) {
  const { start, data, advance } = fixture(t);
  const { url } = await start();
  async function open(identity) {
    const client = await connect(url, identity);
    t.after(client.close);
    return client;
  }
  const north = await open(northId);
  assert.equal((await register(north)).assetId, "A1");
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
  return { north, desk, open, entries, url, advance };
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
    const entry = entries().at(-1);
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
    const response = new Promise(
      (resolve) => (socket.onmessage = (e) => resolve(JSON.parse(e.data))),
    );
    socket.send(JSON.stringify(message));
    return response;
  }
  await new Promise((resolve) => (socket.onopen = resolve));
  await exchange({ ...deskId, type: "connect", version: 1 });
  for (const [sender, input, reason, attempt] of [
    [
      desk,
      command({ command: "move-to", position: { latitude: 0, longitude: 0, altitude: 0.1 } }),
      /maxAltitude/,
    ],
    [desk, command({ command: "takeoff", altitude: 1 }), /maxAltitude/],
    [desk, command({ command: "return-home" }, assetId), /not declared/],
    [north, command(land), /Interface/],
    [desk, command(land, "A99"), /Unknown Asset/],
    [null, command(bad), /longitude/],
    [null, command({ ...land, unexpected: "private" }), /unexpected/, land],
    [null, command({ command: "move-to", position: { latitude: 91, longitude: 0 } }), /latitude/],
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
      .map(({ action, reason, decidedAt }) => ({ type: "refused", action, reason, decidedAt })),
  );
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
  const frames = capture(t);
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
  const expected = [
    { type: "accepted", task: operational, decidedAt: operational.createdAt },
    history[1],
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
  const token = frames[1][1].fromCore.historyToken;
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
