import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { connect, login, resume } from "@atlas-field-systems/client";
import { isGateway, isGatewayAdmin } from "@atlas-field-systems/protocol";
import { isEntry } from "@atlas-field-systems/api";
import example from "../../protocol/examples/gateway.json" with { type: "json" };
import { fixture } from "./fixture.js";
import { capture } from "./capture.js";

const desk = { kind: "interface", name: "Desk", deviceId: "private-desk" };
const north = { kind: "gateway", name: example.name };
const details = {
  health: example.health,
  settings: example.settings,
  fieldlink: {
    ...example.fieldlink,
    diagnostics: {
      ...example.fieldlink.diagnostics,
      busy: { description: "Channel busy", value: false },
    },
    settings: {
      ...example.fieldlink.settings,
      delay: { description: "Packet delay", value: 0, unit: "ms", requiresRestart: false },
    },
  },
};
const report = { type: "gatewayDetails", requestId: "details", details };

function compare(admin, peer, expected = details) {
  const full = admin.gateway("G1");
  assert.ok(isGatewayAdmin(full));
  assert.deepEqual(full.settings, expected.settings);
  assert.deepEqual(full.fieldlink, expected.fieldlink);
  const operational = peer.gateway("G1");
  assert.ok(isGateway(operational));
  const {
    settings,
    fieldlink: { settings: hidden, ...fieldlink },
    ...shared
  } = full;
  assert.deepEqual(operational, { ...shared, fieldlink });
}

test("Confirmed Gateway details reach live and joining clients and survive Core restart", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const f = fixture(t);
  const { url } = await f.start();
  const gateway = await connect(url, north);
  const admin = await connect(url, desk);
  t.after(gateway.close);
  t.after(admin.close);
  const received = new Promise((resolve) => admin.watchGateway("G1", resolve));
  assert.equal((await admin.request(report)).type, "refused");
  assert.equal((await gateway.request(report)).type, "accepted");
  await received;
  compare(admin, gateway);
  const edit = { type: "edit", target: "fieldlink", setting: "delay", value: "slow" };
  const refusal = await admin.request(manage(edit));
  assert.equal(refusal.reason, "Enter a number in ms for “Packet delay”.");
  assert.equal((await admin.activity()).at(-1).outcome.reason, refusal.reason);
  const peer = await connect(url, { kind: "gateway", name: "South" });
  t.after(peer.close);
  compare(admin, peer);
  gateway.close();
  admin.close();
  peer.close();
  const next = await f.restart();
  const restored = await connect(next.url, desk);
  const other = await connect(next.url, { kind: "gateway", name: "East" });
  t.after(restored.close);
  t.after(other.close);
  compare(restored, other);
  assert.equal(restored.gateway("G1").contact.status, "no");
});

const manage = (action) => ({
  type: "manageGateway",
  requestId: "private-admin-request",
  gatewayId: "G1",
  action,
});
const result = (managementId, outcome) => ({
  type: "managementResult",
  requestId: "result",
  managementId,
  outcome,
});

test("Only the target gets edits and only its confirmed value changes the Admin view", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const frames = capture(t);
  const f = fixture(t);
  const { url } = await f.start();
  const owner = await connect(url, north);
  const peer = await connect(url, { kind: "gateway", name: "South" });
  const admin = await connect(url, desk);
  for (const client of [owner, peer, admin]) t.after(client.close);
  const initial = new Promise((resolve) => admin.watchGateway("G1", resolve));
  await owner.request(report);
  await initial;
  compare(admin, peer);
  const expected = structuredClone(details);
  const changes = [];
  admin.watchGateway("G1", (g) => changes.push(g.settings.diagnosticInterval.value));
  for (const [target, setting, value, confirmed] of [
    ["gateway", "diagnosticInterval", 11, 10],
    ["fieldlink", "delay", 20, 15],
  ]) {
    const action = { type: "edit", target, setting, value };
    const next = new Promise((resolve) => owner.watchManagement(resolve));
    const { managementId } = await admin.request(manage(action));
    assert.ok(managementId);
    assert.deepEqual(await next, { type: "management", managementId, action });
    const confirmation = result(managementId, { status: "succeeded", value: confirmed });
    assert.equal((await peer.request(confirmation)).type, "refused");
    compare(admin, peer, expected);
    const changed = new Promise((resolve) => admin.watchGateway("G1", resolve));
    assert.equal((await owner.request(confirmation)).type, "accepted");
    await changed;
    assert.equal((await owner.request(confirmation)).type, "refused");
    (target === "gateway" ? expected : expected.fieldlink).settings[setting].value = confirmed;
    compare(admin, peer, expected);
    const events = (await admin.activity()).filter((e) => e.managementId === managementId);
    assert.deepEqual(
      events.map((e) => e.outcome),
      [{ status: "relayed" }, confirmation.outcome],
    );
    for (const event of events) {
      assert.deepEqual(event.actor, admin.session);
      assert.deepEqual(event.action, action);
      assert.equal(event.gatewayId, "G1");
      assert.ok(Date.parse(event.decidedAt));
    }
    assert.equal(events[1].source, "G1");
  }
  assert.deepEqual(changes, [10, 10]);
  const fresh = await connect(url, { ...desk, deviceId: "other" });
  t.after(fresh.close);
  compare(fresh, peer, expected);
  for (const connection of frames.slice(0, 2)) {
    const incoming = JSON.stringify(connection.map((frame) => frame.fromCore));
    assert.doesNotMatch(incoming, /private-|requiresRestart|Packet delay/);
  }
  assert.ok(!frames[1].some((frame) => frame.fromCore?.type === "management"));
  for (const client of [owner, peer, admin, fresh]) client.close();
  const next = await f.restart();
  const restored = await connect(next.url, desk);
  const resumed = await connect(next.url, { ...north, gatewayId: "G1" });
  t.after(restored.close);
  t.after(resumed.close);
  await restored.request({ type: "service", requestId: "sync" });
  compare(restored, resumed, expected);
  assert.equal((await restored.activity()).filter((e) => e.type === "management").length, 4);
});

test("Admin-only actions, results and failures have attributable, role-scoped history", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const frames = capture(t);
  const f = fixture(t);
  const password = "private-password";
  const { url } = await f.start(true, {
    mode: "normal",
    initialAdmin: { username: "Chief", password },
  });
  async function user(name) {
    const client = await resume(url, name, await login(url, name, password));
    t.after(client.close);
    return client;
  }
  const admin = await user("Chief");
  const { key } = await admin.request({
    type: "createKey",
    requestId: "key",
    kind: "gateway",
    label: "North fleet",
  });
  const gateway = await connect(url, { ...north, key });
  t.after(gateway.close);
  await gateway.request(report);
  const edit = { type: "edit", target: "fieldlink", setting: "listenPort", value: 7501 };
  const restart = { type: "restart", target: "gateway" };
  const denied = [gateway];
  for (const role of ["observer", "operator"]) {
    await admin.request({ type: "createAccount", requestId: role, username: role, role, password });
    const viewer = await user(role);
    denied.push(viewer);
    compare(admin, viewer);
  }
  for (const client of denied)
    for (const action of [edit, restart])
      assert.equal((await client.request(manage(action))).type, "refused");
  assert.equal((await admin.request(manage({ ...edit, setting: "coreAddress" }))).type, "refused");
  assert.equal((await admin.request(manage({ ...edit, value: "wrong" }))).type, "refused");
  const attempts = [
    [edit, { status: "failed", reason: "Port occupied" }],
    [restart, { status: "failed", reason: "Busy" }],
    [{ ...restart, target: "fieldlink" }, { status: "succeeded" }],
    [edit, { status: "succeeded", value: 7502 }],
  ];
  for (const [action, outcome] of attempts) {
    const next = new Promise((resolve) => gateway.watchManagement(resolve));
    const { managementId } = await admin.request(manage(action));
    assert.deepEqual(await next, { type: "management", action, managementId });
    if (action === edit)
      assert.equal(
        (await gateway.request(result(managementId, { status: "succeeded" }))).type,
        "refused",
      );
    assert.equal((await gateway.request(result(managementId, outcome))).type, "accepted");
    const event = (await admin.activity()).findLast((e) => e.managementId === managementId);
    assert.deepEqual(event.outcome, outcome);
    assert.equal(event.actor.username, "chief");
    assert.equal(event.source, "G1");
    assert.deepEqual(event.action, action);
    if (outcome.status === "failed") compare(admin, gateway);
  }
  const expected = structuredClone(details);
  expected.fieldlink.settings.listenPort.value = 7502;
  const events = (await admin.activity()).filter((e) => e.type === "management");
  assert.deepEqual(
    events.slice(0, 6).map((e) => [e.actor.id, e.outcome.status]),
    denied.flatMap((c) => [
      [c.session.id, "refused"],
      [c.session.id, "refused"],
    ]),
  );
  for (const viewer of denied.slice(1)) {
    compare(admin, viewer, expected);
    const activity = await viewer.activity();
    assert.doesNotMatch(JSON.stringify(activity), /listenPort|"value":750[12]|Port occupied/);
    assert.equal(activity.at(-1).actor.username, "chief");
    assert.equal(activity.at(-1).status, "succeeded");
  }
  assert.equal(
    (
      await fetch(url + "/runs/" + admin.run + "/activity", {
        headers: { authorization: "Bearer " + key },
      })
    ).status,
    403,
  );
  const incoming = frames[1].map((f) => f.fromCore);
  assert.equal(incoming.filter((m) => m?.type === "management").length, attempts.length);
  assert.doesNotMatch(
    JSON.stringify(incoming),
    /chief|Chief|observer|operator|requiresRestart|North fleet/,
  );
  const log = readFileSync(join(f.data, admin.run + ".jsonl"), "utf8");
  assert.ok(!log.includes(key) && !log.includes(password));
  const entries = log
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.ok(entries.every((e) => isEntry(e)));
  assert.deepEqual(
    entries.filter((e) => e.type === "management"),
    events,
  );
});

const restartGateway = { type: "restart", target: "gateway" };

async function relay(admin, gateway, action) {
  const delivered = new Promise((resolve) => gateway.watchManagement(resolve));
  const { managementId } = await admin.request(manage(action));
  assert.ok(managementId);
  assert.deepEqual(await delivered, { type: "management", managementId, action });
  return managementId;
}

async function disconnect(admin, gateway) {
  const offline = new Promise((resolve) =>
    admin.watchGateway("G1", (g) => {
      if (g.contact.status === "no") resolve();
    }),
  );
  gateway.close();
  await offline;
}

for (const mode of ["open", "normal"]) {
  test(`Only the returning Gateway can confirm its restart once (${mode} Run)`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const frames = capture(t);
    const f = fixture(t);
    const initialAdmin = { username: "chief", password: "private-password" };
    const { url } = await f.start(true, { mode, initialAdmin });
    const admin =
      mode === "normal"
        ? await resume(url, "Desk", await login(url, initialAdmin.username, initialAdmin.password))
        : await connect(url, desk);
    t.after(admin.close);
    async function identity(name) {
      const gateway = { kind: "gateway", name };
      if (mode === "open") return gateway;
      const { key } = await admin.request({
        type: "createKey",
        kind: "gateway",
        requestId: name,
        label: name,
      });
      return { ...gateway, key };
    }
    const owner = await identity("North");
    let gateway = await connect(url, owner);
    t.after(gateway.close);
    const peer = await connect(url, await identity("South"));
    t.after(peer.close);
    for (const outcome of [
      { status: "succeeded" },
      { status: "failed", reason: "Startup failed" },
    ]) {
      const id = await relay(admin, gateway, restartGateway);
      await disconnect(admin, gateway);
      const events = async () => (await admin.activity()).filter((e) => e.managementId === id);
      assert.deepEqual(
        (await events()).map((e) => e.outcome),
        [{ status: "relayed" }],
      );
      gateway = await connect(url, mode === "normal" ? owner : { ...owner, gatewayId: "G1" });
      t.after(gateway.close);
      const confirmation = result(id, outcome);
      assert.equal((await peer.request(confirmation)).type, "refused");
      assert.equal((await gateway.request(confirmation)).type, "accepted");
      assert.equal((await gateway.request(confirmation)).type, "refused");
      assert.ok(!frames.at(-1).some((frame) => frame.fromCore?.type === "management"));
      const activity = await events();
      assert.deepEqual(
        activity.map((e) => e.outcome),
        [{ status: "relayed" }, outcome],
      );
      assert.deepEqual(
        activity.map((e) => e.source),
        ["core", "G1"],
      );
      for (const event of activity) assert.deepEqual(event.actor, admin.session);
    }
  });
}

test("One Gateway restart answers all its pending restarts and no other requests", async (t) => {
  const f = fixture(t);
  const { url } = await f.start();
  const admin = await connect(url, desk);
  const gateway = await connect(url, north);
  const south = await connect(url, { kind: "gateway", name: "South" });
  for (const client of [admin, gateway, south]) t.after(client.close);
  const other = await admin.request({ ...manage(restartGateway), gatewayId: "G2" });
  const link = await relay(admin, gateway, { type: "restart", target: "fieldlink" });
  for (const outcome of [{ status: "succeeded" }, { status: "failed", reason: "Startup failed" }]) {
    const first = await relay(admin, gateway, restartGateway);
    const second = await relay(admin, gateway, restartGateway);
    assert.equal((await gateway.request(result(first, outcome))).type, "accepted");
    assert.equal((await gateway.request(result(second, outcome))).type, "refused");
    const events = await admin.activity();
    for (const id of [first, second]) {
      assert.deepEqual(
        events.filter((e) => e.managementId === id).map((e) => e.outcome),
        [{ status: "relayed" }, outcome],
      );
    }
  }
  assert.equal((await gateway.request(result(link, { status: "succeeded" }))).type, "accepted");
  const answer = result(other.managementId, { status: "succeeded" });
  assert.equal((await south.request(answer)).type, "accepted");
});

test("Disconnect closes edits and Fieldlink restarts and Core refuses new offline requests", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const frames = capture(t);
  const f = fixture(t);
  const { url } = await f.start();
  const gateway = await connect(url, north);
  const admin = await connect(url, desk);
  t.after(admin.close);
  t.after(gateway.close);
  await gateway.request(report);
  const edit = { type: "edit", target: "gateway", setting: "diagnosticInterval", value: 99 };
  const actions = [
    edit,
    { ...edit, target: "fieldlink", setting: "delay" },
    { type: "restart", target: "fieldlink" },
  ];
  const ids = [];
  for (const action of actions) ids.push(await relay(admin, gateway, action));
  await disconnect(admin, gateway);
  for (const action of [...actions, restartGateway]) {
    const reply = await admin.request(manage(action));
    assert.equal(reply.type, "refused");
    assert.match(reply.reason, /offline/);
  }
  const resumed = await connect(url, { ...north, gatewayId: "G1" });
  t.after(resumed.close);
  for (const id of ids) {
    const late = result(id, { status: "failed", reason: "Interrupted" });
    assert.equal((await resumed.request(late)).type, "refused");
  }
  assert.ok(!frames[2].some((frame) => frame.fromCore?.type === "management"));
  compare(admin, resumed);
  const events = (await admin.activity()).filter((e) => e.type === "management");
  for (const id of ids) {
    assert.deepEqual(
      events.filter((e) => e.managementId === id).map((e) => e.outcome),
      [{ status: "relayed" }, { status: "unknown", reason: "Gateway disconnected" }],
    );
  }
  assert.deepEqual(
    events.filter((e) => e.outcome.status === "refused").map((e) => e.action),
    [...actions, restartGateway],
  );
  assert.ok(events.every((e) => e.actor.id === desk.deviceId && e.source === "core"));
});

function archivedEntries(data, run) {
  return readFileSync(join(data, "archives", run, run + ".jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

for (const reason of ["Core restarted", "Run ended"]) {
  test(`An absent Gateway's restart closes as unknown (${reason})`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const f = fixture(t);
    const { url } = await f.start();
    const gateway = await connect(url, north);
    const admin = await connect(url, desk);
    const run = admin.run;
    const id = await relay(admin, gateway, restartGateway);
    await disconnect(admin, gateway);
    let events;
    if (reason === "Run ended") {
      await admin.request({ type: "endRun", requestId: "end", run });
      admin.close();
      events = archivedEntries(f.data, run);
    } else {
      admin.close();
      const next = await f.restart();
      const restored = await connect(next.url, desk);
      const resumed = await connect(next.url, { ...north, gatewayId: "G1" });
      t.after(restored.close);
      t.after(resumed.close);
      assert.equal((await resumed.request(result(id, { status: "succeeded" }))).type, "refused");
      events = await restored.activity();
    }
    assert.deepEqual(
      events.filter((e) => e.managementId === id).map((e) => e.outcome),
      [{ status: "relayed" }, { status: "unknown", reason }],
    );
  });
}

test("A management watch follows the Gateway to a new Run without replaying the old action", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const f = fixture(t);
  const { url } = await f.start();
  const owner = await connect(url, north);
  const admin = await connect(url, desk);
  t.after(owner.close);
  t.after(admin.close);
  const seen = [];
  owner.watchManagement((message) => seen.push(message.managementId));
  const first = await admin.request(manage(restartGateway));
  await owner.request(report);
  assert.deepEqual(seen, [first.managementId]);
  const stale = new Promise((resolve) => owner.watchStatus(resolve));
  const run = admin.run;
  await admin.request({ type: "endRun", requestId: "end", run });
  admin.close();
  await stale;
  const live = new Promise((resolve) => owner.watchStatus(resolve));
  t.mock.timers.tick(1000);
  assert.equal(await live, "live");
  const next = await connect(url, desk);
  t.after(next.close);
  assert.equal(next.gateway("G2").settings, undefined);
  const late = result(first.managementId, { status: "succeeded" });
  assert.equal((await owner.request(late)).type, "refused");
  const second = await next.request({ ...manage(restartGateway), gatewayId: "G2" });
  await owner.request(report);
  assert.deepEqual(seen, [first.managementId, second.managementId]);
  const entries = archivedEntries(f.data, run);
  assert.deepEqual(
    entries.filter((e) => e.managementId === first.managementId).map((e) => e.outcome),
    [{ status: "relayed" }, { status: "unknown", reason: "Run ended" }],
  );
});
