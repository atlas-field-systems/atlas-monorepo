import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import * as client from "@atlas-field-systems/client";
import { fixture } from "./fixture.js";
import WebSocket from "ws";
import { once } from "node:events";
import { isEntry } from "@atlas-field-systems/api";

const password = "secret Admin password";
const normal = { mode: "normal", initialAdmin: { username: "Admin", password } };
const desk = { kind: "interface", name: "Desk", deviceId: "west" };
test("Normal Runs require login on both transports and retain accounts across restart", async (t) => {
  const f = fixture(t);
  const core = await f.start(true, normal);
  const { url } = core;
  await assert.rejects(client.connect(url, desk));
  await assert.rejects(client.connect(url, { kind: "gateway", name: "North" }));
  const run = core.inspectRun().run;
  for (const resource of ["work", "state", "trail"])
    assert.equal((await fetch(url + "/runs/" + run + "/assets/A1/" + resource)).status, 401);
  await assert.rejects(client.login(url, "admin", "wrong"), client.AuthenticationError);
  const token = await client.login(url, "ADMIN", password);
  f.advance(365 * 86400000);
  const first = await client.resume(url, "Desk", token);
  t.after(first.close);
  assert.equal(first.mode, "normal");
  assert.equal(first.session.username, "admin");
  assert.equal(first.session.role, "admin");
  assert.equal(
    (await first.request({ type: "inspectRun", requestId: "inspection" })).type,
    "accepted",
  );
  first.close();
  const next = await f.restart({ mode: "normal" });
  await assert.rejects(client.resume(next.url, "Desk", token), client.AuthenticationError);
  await client.login(next.url, "admin", password);
  const logs = readdirSync(f.data)
    .filter((name) => /\.(jsonl|log)$/.test(name))
    .map((name) => readFileSync(join(f.data, name), "utf8"))
    .join("\n");
  for (const secret of [token, password, "wrong", "password", "salt", "hash"])
    assert.ok(!logs.includes(secret));
});

test("Both transports restrict browser origins and a live ticket expires at 30 seconds or first use", async (t) => {
  const f = fixture(t);
  let time = Date.parse("2026-12-27T00:00:00Z");
  const local = "https://atlas.local";
  const { url } = await f.start(true, {
    ...normal,
    localInterface: local,
    now: () => new Date(time),
  });
  const hosted = "https://atlasinterface.com";
  const foreign = "https://atlasinterface.com.other.test";
  const denied = await fetch(url + "/login", {
    method: "POST",
    headers: { origin: foreign },
    body: JSON.stringify({ username: "admin", password }),
  });
  assert.equal(denied.status, 403);
  const token = await client.login(url, "admin", password);
  const issue = (origin) =>
    fetch(url + "/ticket", {
      method: "POST",
      headers: { origin, authorization: "Bearer " + token },
    });
  for (const origin of [foreign, "http://atlasinterface.com", "null"])
    assert.equal((await issue(origin)).status, 403);
  for (const origin of [local, hosted, url]) {
    const preflight = await fetch(url + "/login", {
      method: "OPTIONS",
      headers: {
        origin,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type",
      },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), origin);
    const response = await issue(origin);
    assert.equal(response.headers.get("access-control-allow-origin"), origin);
    const { ticket } = await response.json();
    async function use(origin) {
      const peer = new WebSocket(url.replace("https:", "wss:"), { origin });
      await once(peer, "open");
      peer.send(
        JSON.stringify({ type: "connect", kind: "interface", name: "Tablet", ticket, version: 1 }),
      );
      return new Promise((resolve) => {
        peer.once("message", (data) => {
          resolve(JSON.parse(data).type);
          peer.close();
        });
        peer.once("close", resolve);
      });
    }
    await assert.rejects(use(foreign), /401/);
    time += 29999;
    assert.equal(await use(origin), "snapshot");
    assert.equal(await use(origin), 4001);
    assert.ok(
      !readFileSync(join(f.data, "2026-12-27T00:00:00.000Z.jsonl"), "utf8").includes(ticket),
    );
  }
  const { ticket } = await (await issue(local)).json();
  time += 30000;
  const peer = new WebSocket(url.replace("https:", "wss:"), { origin: local });
  await once(peer, "open");
  peer.send(
    JSON.stringify({ type: "connect", kind: "interface", name: "Tablet", ticket, version: 1 }),
  );
  assert.equal((await once(peer, "close"))[0], 4001);
});

async function environment(t, seed) {
  const f = fixture(t);
  seed?.(f.data);
  const core = await f.start(true, normal);
  const { url } = core;
  async function sign(name, username = "admin", secret = password) {
    const token = await client.login(url, username, secret);
    const device = await client.resume(url, name, token);
    t.after(device.close);
    return { device, token };
  }
  const { device: admin } = await sign("Control");
  return { ...f, core, admin, sign, url };
}
function ask(device, type, fields = {}) {
  return device.request({ type, requestId: type, ...fields });
}
async function accept(device, type, fields) {
  const result = await ask(device, type, fields);
  assert.equal(result.type, "accepted", result.reason);
  return result;
}
function closed(device) {
  if (device.status() === "closed") return Promise.resolve();
  return new Promise((resolve) =>
    device.watchStatus((status) => {
      if (status === "closed") resolve();
    }),
  );
}
test("A role change, reset, own password change or deletion ends only the affected user's sessions", async (t) => {
  const { admin, sign, url, core, data } = await environment(t);
  const username = "Pat",
    secret = "Pat private";
  const account = { username, password: secret, role: "operator" };
  await accept(admin, "createAccount", account);
  await assert.rejects(
    ask(admin, "resetPassword", { username, password: "" }),
    client.ValidationError,
  );
  assert.equal(
    (await ask(admin, "createAccount", { ...account, username: "PAT" })).type,
    "refused",
  );
  const a = await sign("West", "pAt", secret),
    b = await sign("East", username, secret);
  assert.equal(a.device.session.role, "operator");
  assert.equal((await ask(a.device, "deleteAccount", { username: "Admin" })).type, "refused");
  await accept(admin, "changeRole", { username, role: "observer" });
  for (const { device, token } of [a, b]) {
    await closed(device);
    await assert.rejects(client.resume(url, "West", token), client.AuthenticationError);
  }
  const c = await sign("East", username, secret);
  assert.equal(c.device.session.role, "observer");
  await accept(admin, "resetPassword", { username, password: "reset private" });
  await closed(c.device);
  await assert.rejects(client.login(url, username, secret), client.AuthenticationError);
  const d = await sign("East", username, "reset private");
  await accept(d.device, "changePassword", { password: "new private" });
  await closed(d.device);
  await assert.rejects(client.login(url, username, "reset private"), client.AuthenticationError);
  const e = await sign("East", username, "new private");
  await accept(admin, "deleteAccount", { username });
  await closed(e.device);
  await assert.rejects(client.login(url, username, "new private"), client.AuthenticationError);
  assert.equal(admin.status(), "live");
  const entries = readFileSync(join(data, core.inspectRun().run + ".jsonl"), "utf8");
  assert.doesNotMatch(
    entries,
    /private|password|createAccount|deleteAccount|changeRole|hash|salt/i,
  );
});

test("Admin disconnect and logout revoke one device including pending tickets while the other stays live", async (t) => {
  const { admin, url, sign, core } = await environment(t);
  const a = await sign("Tablet"),
    b = await sign("Tablet");
  const headers = { authorization: "Bearer " + a.token };
  const { ticket } = await (await fetch(url + "/ticket", { method: "POST", headers })).json();
  const { devices } = await accept(admin, "devices");
  assert.equal(devices.length, 3);
  const tablet = devices.find((d) => d.id === a.device.session.id);
  assert.equal(tablet.username, "admin");
  assert.equal(tablet.contact.status, "yes");
  assert.ok(tablet.contact.lastContactAt);
  await accept(admin, "disconnectDevice", { deviceId: tablet.id });
  await closed(a.device);
  assert.equal(
    (await fetch(url + "/runs/" + admin.run + "/assets/A1/trail", { headers })).status,
    401,
  );
  await assert.rejects(client.resume(url, "Tablet", a.token), client.AuthenticationError);
  const peer = new WebSocket(url.replace("https:", "wss:"));
  await once(peer, "open");
  peer.send(
    JSON.stringify({ type: "connect", kind: "interface", name: "Tablet", ticket, version: 1 }),
  );
  assert.equal((await once(peer, "close"))[0], 4001);
  const after = await accept(b.device, "devices");
  assert.equal(after.devices.find((d) => d.id === tablet.id).contact.status, "no");
  await client.logout(url, b.token);
  await closed(b.device);
  await assert.rejects(client.resume(url, "Tablet", b.token), client.AuthenticationError);
  const last = await sign("Control");
  await accept(admin, "endRun", { run: admin.run });
  await closed(last.device);
  await assert.rejects(client.resume(url, "Control", last.token), client.AuthenticationError);
  const next = await sign("New");
  assert.notEqual(next.device.run, admin.run);
  assert.equal(next.device.run, core.inspectRun().run);
});

// Replay an offline registration through the public Run format. No Gateway key admission yet.
function offlineRover(data) {
  const decidedAt = "2026-12-25T09:00:00.000Z";
  const actor = { kind: "gateway", name: "North", id: "G1" };
  const asset = {
    id: "A1",
    name: "Scout",
    description: {
      type: "rover",
      commands: ["land"],
      reports: ["position"],
      settings: ["pause"],
      limits: {},
    },
    availability: [],
    contact: { status: "unknown" },
    catchingUp: false,
    requestedSettings: {},
    reports: [],
    wantedQueue: [],
  };
  const entries = [
    { type: "started", source: "core", actor: "core", mode: "normal", decidedAt },
    { type: "connected", source: "core", actor, decidedAt },
    { type: "registered", source: "G1", actor, asset, decidedAt },
  ];
  assert.ok(entries.every(isEntry));
  writeFileSync(
    join(data, decidedAt + ".jsonl"),
    entries.map((e) => JSON.stringify(e) + "\n").join(""),
  );
}
test("Observers inspect, Operators manage work, only Admins govern. Historical credit survives deletion and restart", async (t) => {
  const { data, admin, sign, restart } = await environment(t, offlineRover);
  for (const role of ["operator", "observer"])
    await accept(admin, "createAccount", { username: role, password, role });
  const { device: op } = await sign("West", "OPERATOR");
  const { device: viewer } = await sign("East", "Observer");
  const assetId = "A1",
    action = { command: "land" },
    at = "2026-12-26T00:00:00.000Z";
  for (const desk of [op, viewer]) {
    for (const [type, fields] of [
      ["inspectRun"],
      ["endRun", { run: admin.run }],
      ["disconnectDevice", { deviceId: admin.session.id }],
      ["changeRole", { username: "admin", role: "observer" }],
    ])
      assert.equal((await ask(desk, type, fields)).type, "refused");
  }
  assert.equal((await ask(viewer, "devices")).type, "refused");
  assert.equal((await accept(op, "devices")).devices.length, 3);
  assert.equal((await accept(op, "command", { assetId, action })).taskId, "T1");
  assert.equal(op.task("T1").attribution.createdBy, "operator");
  const setting = { setting: "pause", value: true };
  for (const [type, fields] of [
    ["command", { assetId, action, doItNow: true }],
    ["reorder", { assetId, wantedQueue: ["T1"] }],
    ["setting", { assetId, setting }],
    ["cancel", { taskId: "T1" }],
  ]) {
    const refusal = await ask(viewer, type, fields);
    assert.equal(refusal.type, "refused");
    assert.match(refusal.reason, /Operator/);
  }
  await accept(op, "setting", { assetId, setting });
  await accept(op, "reorder", { assetId, wantedQueue: ["T1"] });
  await accept(op, "cancel", { taskId: "T1" });
  await accept(admin, "deleteAccount", { username: "Operator" });
  await closed(op);
  await assert.rejects(op.workHistory(assetId), /401/);
  const history = await viewer.workHistory(assetId);
  assert.deepEqual(
    history.map((d) => d.type),
    ["accepted", "refused", "reordered", "cancelRequested"],
  );
  assert.equal(history[0].task.attribution.createdBy, "operator");
  assert.equal(history[1].requestedBy, "observer");
  assert.equal(history[2].requestedBy, "operator");
  assert.equal(history[3].requestedBy, "operator");
  assert.deepEqual((await viewer.trail(assetId)).points, []);
  const past = await viewer.stateAt(assetId, at);
  assert.deepEqual(past.tasks, [viewer.task("T1")]);
  assert.equal(past.tasks[0].cancellation.requestedBy, "operator");
  assert.equal(past.asset.requestedSettings.pause, true);
  const log = readFileSync(join(data, admin.run + ".jsonl"), "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.ok(log.every(isEntry));
  for (const type of ["taskRequested", "settingRequested", "reordered", "cancelRequested"])
    assert.deepEqual(log.find((e) => e.type === type).actor, op.session);
  assert.deepEqual(log.find((e) => e.type === "commandRefused").actor, viewer.session);
  viewer.close();
  admin.close();
  const next = await restart({ mode: "normal" });
  const fresh = await client.resume(
    next.url,
    "North",
    await client.login(next.url, "observer", password),
  );
  t.after(fresh.close);
  assert.deepEqual(fresh.task("T1"), past.tasks[0]);
  assert.deepEqual(await fresh.workHistory(assetId), history);
  await assert.rejects(client.login(next.url, "operator", password), client.AuthenticationError);
});

test("Open devices retain local Admin rights but cannot edit accounts. A disconnect credits its requester", async (t) => {
  const f = fixture(t);
  const { url } = await f.start();
  const west = await client.connect(url, desk);
  const east = await client.connect(url, { ...desk, deviceId: "east" });
  const gateway = await client.connect(url, { kind: "gateway", name: "North" });
  for (const c of [west, east, gateway]) t.after(c.close);
  assert.equal(
    (await ask(west, "createAccount", { username: "local", role: "admin", password })).type,
    "refused",
  );
  assert.equal((await ask(gateway, "devices")).type, "refused");
  assert.equal((await ask(gateway, "disconnectDevice", { deviceId: "east" })).type, "refused");
  await accept(west, "disconnectDevice", { deviceId: "east" });
  await closed(east);
  const entries = readFileSync(join(f.data, west.run + ".jsonl"), "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.deepEqual(entries.at(-1).actor, west.session);
  assert.deepEqual(entries.at(-1).session, east.session);
  assert.equal(west.status(), "live");
});
test("A normal Run cannot restart as open", async (t) => {
  const f = fixture(t);
  await f.start(true, normal);
  await assert.rejects(f.restart({ mode: "open" }), /changing modes/);
});
test("Concurrent signed-in devices see the same accepted order, even across overlapping connections", async (t) => {
  const { admin, sign, url, data } = await environment(t, offlineRover);
  const { device, token } = await sign("Second");
  const second = await client.resume(url, "Second", token);
  t.after(second.close);
  const assetId = "A1",
    action = { command: "land" };
  const replies = await Promise.all(
    [admin, second].map((c) => accept(c, "command", { assetId, action })),
  );
  const entries = readFileSync(join(data, admin.run + ".jsonl"), "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse)
    .filter((e) => e.type === "taskRequested");
  assert.deepEqual(
    entries.map((e) => e.task.id),
    ["T1", "T2"],
  );
  for (const [i, c] of [admin, second].entries()) {
    assert.deepEqual(entries.find((e) => e.task.id === replies[i].taskId).actor, c.session);
    await accept(c, "inspectRun");
    assert.deepEqual(c.asset(assetId).wantedQueue, ["T1", "T2"]);
  }
  device.close();
  await accept(second, "inspectRun");
  const list = await accept(admin, "devices");
  assert.equal(list.devices.find((d) => d.id === second.session.id).contact.status, "yes");
});

test("Repeating local startup cannot recreate a deleted initial Admin", async (t) => {
  const { admin, restart } = await environment(t);
  await accept(admin, "deleteAccount", { username: "ADMIN" });
  await closed(admin);
  const { url } = await restart(normal);
  await assert.rejects(client.login(url, "admin", password), client.AuthenticationError);
});

test("A missing initial Admin cannot begin a normal Run", async (t) => {
  const f = fixture(t);
  await assert.rejects(f.start(true, { mode: "normal" }), /initial Admin/);
  const core = await f.start();
  assert.ok(core.inspectRun().run);
});
