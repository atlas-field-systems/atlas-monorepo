import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { connect, TransportError, ValidationError } from "@atlas-field-systems/client";
import { fixture } from "./fixture.js";

const identity = { kind: "gateway", name: "North" };
const desk = { kind: "interface", name: "Desk", deviceId: "west" };
async function setup(t) {
  const { start, data } = fixture(t);
  const { url } = await start();
  async function open(who) {
    const client = await connect(url, who);
    t.after(client.close);
    return client;
  }
  const north = await open(identity);
  for (const name of ["Scout", "Buddy"]) {
    const asset = {
      name,
      description: {
        type: "rover",
        commands: ["land"],
        reports: ["position"],
        settings: [],
        limits: {},
      },
      availableCommands: ["land"],
    };
    assert.equal(
      (await north.request({ type: "register", requestId: name, asset })).type,
      "accepted",
    );
  }
  const entries = () =>
    readFileSync(join(data, north.run + ".jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  return { north, open, entries };
}
const contact = { type: "contact", assetId: "A1", requestId: "verdict", status: "yes" };
const health = { type: "health", requestId: "radio", health: "radio unavailable" };
function report(assetId, second) {
  return {
    type: "report",
    assetId,
    requestId: "fix",
    reportId: "trace",
    measurement: {
      report: "position",
      measuredAt: `2026-12-25T10:00:0${second}.000Z`,
      position: { latitude: second, longitude: 0 },
    },
  };
}
test("Only the owner reports contact, independently of measurements and radio health", async (t) => {
  const { north, open, entries } = await setup(t);
  const initial = north.gateway("G1").contact;
  assert.deepEqual(initial, { status: "yes", lastContactAt: "2026-12-25T10:00:02.000Z" });
  const other = await open({ kind: "gateway", name: "South" });
  const west = await open(desk);
  for (const client of [other, west]) assert.equal((await client.request(contact)).type, "refused");
  assert.equal((await west.request(health)).type, "refused");
  await assert.rejects(north.request({ ...contact, status: "unknown" }), ValidationError);
  await north.request(report("A1", 4));
  assert.equal(north.asset("A1").contact.status, "unknown");
  for (const request of [health, contact, contact, { ...contact, status: "no" }, report("A1", 5)])
    assert.equal((await north.request(request)).type, "accepted");
  assert.deepEqual(north.gateway("G1").contact, initial);
  assert.equal(north.gateway("G1").health, health.health);
  assert.equal(north.asset("A1").contact.status, "no");
  const changes = entries().filter((e) => e.type === "contact");
  assert.deepEqual(
    changes.map((e) => [e.source, e.actor, e.status]),
    [
      ["A1", north.session, "yes"],
      ["A1", north.session, "no"],
    ],
  );
  assert.deepEqual(entries().find((e) => e.type === "health").actor, north.session);
  assert.equal((await other.assetAt("A1", changes[0].receivedAt)).contact.status, "yes");
  assert.deepEqual(await west.assetAt("A1", changes[1].receivedAt), north.asset("A1"));
});

const backlog = (assetId, gatewayPending, fieldlinkPending) => ({
  type: "backlog",
  requestId: "backlog",
  assetId,
  gatewayPending,
  fieldlinkPending,
});
test("Two trails fill newest first and each waits for both backlogs", async (t) => {
  const { north: original, open, entries } = await setup(t);
  const west = await open(desk);
  const lost = nextAsset(west);
  original.close();
  await lost;
  const north = await open({ ...identity, gatewayId: original.session.id });
  const south = await open({ kind: "gateway", name: "South" });
  for (const client of [west, south])
    assert.equal((await client.request(backlog("A1", true, true))).type, "refused");
  await assert.rejects(
    north.request({ type: "backlog", requestId: "partial", assetId: "A1", gatewayPending: false }),
    ValidationError,
  );
  const pending = async (id, g, f) =>
    assert.equal((await north.request(backlog(id, g, f))).type, "accepted");
  for (const id of ["A1", "A2"]) {
    await pending(id, true, true);
    await north.request(report(id, 8));
  }
  await pending("A1", true, false);
  await pending("A2", false, true);
  assert.deepEqual(
    north.picture().assets.map((a) => a.catchingUp),
    [true, true],
  );
  for (const id of ["A1", "A2"]) {
    await north.request(report(id, 6));
    assert.equal(north.asset(id).catchingUp, true);
    await pending(id, false, false);
    assert.deepEqual(
      north.picture().assets.map((a) => a.catchingUp),
      [false, id === "A1"],
    );
    assert.equal(north.asset(id).reports[0].position.latitude, 8);
    assert.deepEqual(
      (await west.trail(id)).points.map((p) => p.measurement.position.latitude),
      [6, 8],
    );
    const changes = entries().filter((e) => e.type === "backlog" && e.source === id);
    assert.deepEqual(changes[0].actor, north.session);
    assert.equal((await south.assetAt(id, changes[0].receivedAt)).catchingUp, true);
    assert.deepEqual(await west.assetAt(id, changes.at(-1).receivedAt), north.asset(id));
  }
});

function nextAsset(client, id = "A1") {
  return new Promise((resolve) => {
    const stop = client.watchAsset(id, (value) => {
      stop();
      resolve(value);
    });
  });
}
test("An open Gateway resumes its registration and saved verdicts across a recorded outage", async (t) => {
  const { north, open, entries } = await setup(t);
  await north.request(contact);
  await north.request(backlog("A1", false, true));
  const west = await open(desk);
  const resume = { ...identity, gatewayId: "G1" };
  await assert.rejects(open({ ...identity, gatewayId: "G99" }), TransportError);
  assert.equal((await north.request(health)).type, "accepted");
  const lost = nextAsset(west);
  north.close();
  assert.equal((await lost).contact.status, "no");
  assert.equal(west.gateway("G1").contact.status, "no");
  assert.equal(west.asset("A2").contact.status, "no");
  const restored = nextAsset(west);
  const back = await open(resume);
  assert.deepEqual(back.session, north.session);
  assert.deepEqual(await restored, back.asset("A1"));
  assert.equal(back.asset("A1").contact.status, "yes");
  assert.equal(back.asset("A2").contact.status, "unknown");
  assert.equal(back.asset("A1").catchingUp, true);
  assert.equal(back.gateway("G1").health, health.health);
  assert.equal(back.picture().gateways.length, 1);
  const [loss, returning] = entries().slice(-2);
  assert.equal(loss.type, "disconnected");
  assert.deepEqual(loss.session, north.session);
  assert.equal(loss.actor, "core");
  assert.equal(returning.type, "connected");
  assert.deepEqual(await west.assetAt("A1", returning.decidedAt), back.asset("A1"));
  for (const id of ["A1", "A2"])
    assert.equal((await back.assetAt(id, loss.decidedAt)).contact.status, "no");
});

// Drop only one direction after observing two real exchanges.
test("Both roles answer every second and either end detects five seconds of silence", async (t) => {
  const Original = globalThis.WebSocket;
  const peers = [];
  globalThis.WebSocket = class extends Original {
    beats = [];
    answers = [];
    drop = "";
    constructor(url) {
      super(url);
      peers.push(this);
      // Hide transport loss too, so only the client's own silence timer can mark it stale.
      for (const type of ["close", "error"])
        this.addEventListener(type, (event) => {
          if (this.drop === "incoming") event.stopImmediatePropagation();
        });
      this.addEventListener("message", (event) => {
        if (this.drop === "incoming") return event.stopImmediatePropagation();
        if (JSON.parse(event.data).type === "heartbeat") this.beats.push(performance.now());
      });
    }
    send(data) {
      if (this.drop === "outgoing") return;
      if (JSON.parse(data).type === "heartbeat") this.answers.push(performance.now());
      super.send(data);
    }
  };
  t.after(() => {
    globalThis.WebSocket = Original;
  });
  const { open, entries, north } = await setup(t);
  const west = await open(desk);
  const observer = await open({ ...desk, deviceId: "east" });
  const started = north.gateway("G1").contact.lastContactAt;
  const [gateway, browser] = peers;
  const lost = nextAsset(observer);
  const stale = new Promise((resolve) =>
    west.watchStatus((status) => {
      if (status === "stale") resolve(performance.now());
    }),
  );
  await Promise.all(
    [gateway, browser].map(
      (peer) =>
        new Promise((resolve) => {
          peer.addEventListener("message", () => {
            if (peer.answers.length === 2) {
              peer.drop = peer === gateway ? "outgoing" : "incoming";
              resolve();
            }
          });
        }),
    ),
  );
  const coreLoss = lost.then(() => performance.now());
  const [coreAt, clientAt] = await Promise.all([coreLoss, stale]);
  for (const [peer, end] of [
    [gateway, coreAt],
    [browser, clientAt],
  ]) {
    const interval = peer.answers[1] - peer.answers[0];
    assert.ok(interval >= 900 && interval < 1250, interval);
    const silence = end - peer.answers[1];
    assert.ok(silence >= 4900 && silence < 5500, silence);
  }
  assert.equal(gateway.answers.length, 2);
  assert.ok(gateway.beats.length >= 6);
  assert.equal(browser.beats.length, 2);
  assert.equal(west.status(), "stale");
  assert.equal(observer.gateway("G1").contact.status, "no");
  assert.ok(observer.gateway("G1").contact.lastContactAt > started);
  assert.deepEqual(
    entries()
      .filter((e) => e.type !== "disconnected")
      .map((e) => e.type),
    ["started", "connected", "registered", "registered", "connected", "connected"],
  );
  assert.equal(
    entries().filter((e) => e.type === "disconnected" && e.session.id === "G1").length,
    1,
  );
});

test("The client retries by ID while the original connection survives and never replays work", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const Original = globalThis.WebSocket;
  const peers = [];
  const frames = [];
  globalThis.WebSocket = class extends Original {
    constructor(url) {
      super(url);
      peers.push(this);
    }
    send(data) {
      frames.push(JSON.parse(data));
      super.send(data);
    }
  };
  t.after(() => {
    globalThis.WebSocket = Original;
  });
  const { north, open, entries } = await setup(t);
  await north.request(contact);
  const observer = await open(desk);
  const first = peers[0];
  const statuses = [];
  const watched = [];
  north.watchAsset("A1", (asset) => watched.push(asset.contact.status));
  north.watchStatus((status) => statuses.push(status));
  const before = north.picture();
  // The client loses its return path before Core detects the interruption.
  first.close = () => {};
  const accepted = nextAsset(observer);
  const interrupted = north.request(report("A1", 6));
  first.dispatchEvent(new Event("error"));
  await assert.rejects(interrupted, { outcome: "unknown", requestId: "fix" });
  assert.deepEqual((await accepted).reports, [report("A1", 6).measurement]);
  assert.equal(north.status(), "stale");
  await assert.rejects(north.request(health), { outcome: "unsent" });
  t.mock.timers.tick(999);
  assert.equal(peers.length, 2);
  t.mock.timers.tick(1);
  assert.equal(peers.length, 3);
  const busy = await new Promise((resolve) => peers[2].addEventListener("close", resolve));
  assert.equal(busy.code, 4009);
  assert.equal(observer.gateway("G1").contact.status, "yes");
  assert.deepEqual(north.picture(), before);
  assert.deepEqual(watched, []);
  const lost = nextAsset(observer);
  Original.prototype.close.call(first);
  await lost;
  const waiting = [];
  north.watchTask("T1", (task) => waiting.push([task.id, north.asset("A1").wantedQueue]));
  assert.equal(
    (
      await observer.request({
        type: "command",
        requestId: "wait",
        assetId: "A1",
        action: { command: "land" },
      })
    ).taskId,
    "T1",
  );
  assert.equal(north.delivery("A1"), undefined);
  const recovered = nextAsset(north);
  t.mock.timers.tick(1000);
  assert.deepEqual((await recovered).reports, [report("A1", 6).measurement]);
  assert.deepEqual(waiting, [["T1", ["T1"]]]);
  assert.deepEqual(north.delivery("A1").tasks, [north.task("T1")]);
  assert.deepEqual(statuses, ["stale", "live"]);
  assert.deepEqual(watched, ["yes"]);
  assert.equal(north.session.id, "G1");
  assert.deepEqual(
    frames.filter((f) => f.type === "connect" && f.kind === "gateway").map((f) => f.gatewayId),
    [undefined, "G1", "G1"],
  );
  await north.request({
    type: "availability",
    requestId: "refresh",
    assetId: "A1",
    availableCommands: [],
  });
  assert.deepEqual(north.asset("A1").availability, []);
  assert.deepEqual(watched, ["yes", "yes"]);
  assert.equal(entries().filter((e) => e.type === "measured").length, 1);
  assert.equal(frames.filter((f) => f.type === "report").length, 1);
  assert.equal(frames.filter((f) => f.type === "health").length, 0);
  const stale = new Promise((resolve) => north.watchStatus(resolve));
  peers.at(-1).close();
  assert.equal(await stale, "stale");
  north.close();
  t.mock.timers.tick(3000);
  assert.equal(peers.length, 4);
  assert.equal(north.status(), "closed");
});
