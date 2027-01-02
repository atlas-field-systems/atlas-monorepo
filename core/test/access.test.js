import { createHash } from "node:crypto";
import { capture } from "./capture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import * as client from "@atlas-field-systems/client";
import { fixture, readEntries, accept, ask } from "./fixture.js";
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

async function environment(t) {
  const f = fixture(t);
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
  assert.equal((await ask(a.device, "listAccounts")).type, "refused");
  await accept(admin, "changeRole", { username, role: "observer" });
  assert.deepEqual((await accept(admin, "listAccounts")).accounts, [
    { username: "admin", role: "admin" }, { username: "pat", role: "observer" },
  ]);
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
  assert.deepEqual((await accept(admin, "listAccounts")).accounts, [{ username: "admin", role: "admin" }]);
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

const rover = {
  name: "Scout",
  description: {
    type: "rover",
    commands: ["land"],
    reports: ["position"],
    settings: ["pause"],
    limits: {},
  },
  availableCommands: [],
};
async function withRover(t) {
  const env = await environment(t);
  const { key, metadata } = await accept(env.admin, "createKey", {
    kind: "gateway",
    label: "North private",
  });
  const north = await client.connect(env.url, { kind: "gateway", name: "North", key });
  t.after(north.close);
  assert.equal((await accept(north, "register", { asset: rover })).assetId, "A1");
  return { ...env, north, key, metadata };
}
test("Observers inspect, Operators manage work, only Admins govern. Historical credit survives deletion and restart", async (t) => {
  const { data, admin, sign, restart, north, key } = await withRover(t);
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
  for (const device of [admin, op, viewer]) {
    const result = await accept(device, "service");
    assert.deepEqual(result.status.connected, { interfaces: 3, gateways: 1, plugins: 0, assets: 0 });
  }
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
  const log = readEntries(data, admin.run);
  for (const type of ["taskRequested", "settingRequested", "reordered", "cancelRequested"])
    assert.deepEqual(log.find((e) => e.type === type).actor, op.session);
  assert.deepEqual(log.find((e) => e.type === "commandRefused").actor, viewer.session);
  const activity = await viewer.activity();
  assert.deepEqual(
    activity,
    log.filter((e) => e.type !== "dispatched"),
  );
  assert.deepEqual(await admin.activity(), activity);
  assert.equal(activity.at(-1).session.username, "operator");
  assert.equal(activity.find((e) => e.type === "taskRequested").task.execution.state, "pending");
  for (const secret of [
    password,
    key,
    "North private",
    "password",
    "hash",
    "salt",
    "ticket",
    "token",
    "createAccount",
    "deleteAccount",
  ])
    assert.ok(!JSON.stringify(activity).includes(secret));
  await assert.rejects(north.activity(), /403/);
  await assert.rejects(op.activity(), /401/);
  north.close();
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
  assert.deepEqual((await fresh.activity()).slice(0, activity.length), activity);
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
  assert.equal((await ask(west, "listKeys")).type, "refused");
  assert.equal((await ask(west, "listAccounts")).type, "refused");
  assert.equal((await ask(west, "createKey", { kind: "gateway", label: "Local" })).type, "refused");
  assert.equal((await ask(gateway, "devices")).type, "refused");
  assert.equal((await ask(gateway, "disconnectDevice", { deviceId: "east" })).type, "refused");
  await accept(west, "disconnectDevice", { deviceId: "east" });
  await closed(east);
  const entries = readEntries(f.data, west.run);
  assert.deepEqual(entries.at(-1).actor, west.session);
  assert.deepEqual(entries.at(-1).session, east.session);
  assert.equal(west.status(), "live");
});
test("A normal Run cannot restart as open", async (t) => {
  const f = fixture(t);
  await f.start(true, normal);
  await assert.rejects(f.restart({ mode: "open" }), /changing modes/);
});
test("An open Run ends the previous signed-in Interface's retries", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { core, admin, restart, url } = await environment(t);
  const lost = new Promise((resolve) => admin.watchStatus(resolve));
  await core.endRun(admin.run, { stop: true });
  assert.equal(await lost, "stale");
  await restart({ mode: "open", port: Number(new URL(url).port) });
  t.mock.timers.tick(1000);
  await closed(admin);
});
test("Concurrent signed-in devices see the same accepted order, even across overlapping connections", async (t) => {
  const { admin, sign, url, data } = await withRover(t);
  const { device, token } = await sign("Second");
  const second = await client.resume(url, "Second", token);
  t.after(second.close);
  const assetId = "A1",
    action = { command: "land" };
  const replies = await Promise.all(
    [admin, second].map((c) => accept(c, "command", { assetId, action })),
  );
  const entries = readEntries(data, admin.run)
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

test("Only signed-in Admins issue one-time program keys and list metadata across Runs", async (t) => {
  const { admin, sign, url, data } = await environment(t);
  const label = "Private fleet";
  const issued = [];
  for (const kind of ["gateway", "plugin"]) {
    const { key, metadata } = await accept(admin, "createKey", { kind, label });
    assert.ok(key && metadata.id);
    assert.deepEqual(metadata, {
      id: metadata.id,
      kind,
      label,
      createdAt: new Date(metadata.createdAt).toISOString(),
    });
    issued.push({ key, metadata });
  }
  assert.notEqual(issued[0].key, issued[1].key);
  await assert.rejects(
    ask(admin, "createKey", { kind: "gateway", label: "  " }),
    client.ValidationError,
  );
  for (const role of ["operator", "observer"]) {
    await accept(admin, "createAccount", { username: role, password, role });
    const { device } = await sign(role, role);
    for (const [type, fields] of [
      ["createKey", { kind: "gateway", label }],
      ["listKeys"],
      ["revokeKey", { keyId: issued[0].metadata.id }],
    ])
      assert.equal((await ask(device, type, fields)).type, "refused");
  }
  const north = await client.connect(url, { kind: "gateway", name: "North", key: issued[0].key });
  t.after(north.close);
  assert.deepEqual((await accept(admin, "listKeys")).keys, [
    { ...issued[0].metadata, programId: north.session.id }, issued[1].metadata,
  ]);
  north.close();
  await accept(admin, "endRun", { run: admin.run });
  const { device } = await sign("Next");
  assert.deepEqual(
    (await accept(device, "listKeys")).keys,
    issued.map((i) => i.metadata),
  );
  const stored = readFileSync(join(data, "atlas.sqlite"));
  for (const { key } of issued) {
    assert.ok(!stored.includes(key));
    assert.ok(stored.includes(createHash("sha256").update(key).digest()));
  }
  await accept(device, "revokeKey", { keyId: issued[0].metadata.id });
  assert.deepEqual((await accept(device, "listKeys")).keys, [issued[1].metadata]);
});

test("A normal Gateway authenticates both transports by kind and resumes work by key after restart", async (t) => {
  const { admin, north, url, key, restart } = await withRover(t);
  const identity = { kind: "gateway", name: "South" };
  const plugin = await accept(admin, "createKey", { kind: "plugin", label: "Analysis" });
  const action = { command: "land" },
    assetId = "A1";
  await accept(admin, "command", { assetId, action });
  for (const invalid of [plugin.key, "z".repeat(43)]) {
    await assert.rejects(
      client.connect(url, { ...identity, key: invalid }),
      client.AuthenticationError,
    );
    assert.equal(
      (
        await fetch(url + "/runs/" + admin.run + "/assets/A1/work", {
          headers: { authorization: "Bearer " + invalid },
        })
      ).status,
      401,
    );
  }
  for (const path of ["/ticket", "/logout"])
    assert.equal(
      (await fetch(url + path, { method: "POST", headers: { authorization: "Bearer " + key } }))
        .status,
      401,
    );
  assert.deepEqual(await north.trail(assetId), { run: admin.run, assetId, points: [] });
  assert.deepEqual((await north.workHistory(assetId))[0].task, north.task("T1"));
  north.close();
  admin.close();
  const next = await restart({ mode: "normal" });
  const back = await client.connect(next.url, { ...identity, key });
  t.after(back.close);
  assert.equal(back.session.id, "G1");
  assert.deepEqual(back.gateway("G1").assetIds, ["A1"]);
  assert.deepEqual(back.delivery("A1").tasks, [north.task("T1")]);
  assert.equal(back.picture().gateways.length, 1);
});

test("Revocation ends Gateway access immediately and blocks replacement work even after restart", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { admin, north, key, metadata, url, data, restart } = await withRover(t);
  const assetId = "A1",
    action = { command: "land" };
  await accept(north, "contact", { assetId, status: "yes" });
  await accept(admin, "command", { assetId, action });
  const statuses = [];
  north.watchStatus((status) => statuses.push(status));
  await accept(admin, "revokeKey", { keyId: metadata.id });
  assert.equal(admin.asset(assetId).contact.status, "no");
  await closed(north);
  assert.equal(north.delivery(assetId), undefined);
  t.mock.timers.tick(3000);
  assert.deepEqual(statuses, ["closed"]);
  await assert.rejects(
    client.connect(url, { kind: "gateway", name: "North", key }),
    client.AuthenticationError,
  );
  for (const request of [
    north.trail(assetId),
    north.workHistory(assetId),
    north.stateAt(assetId, admin.run),
  ])
    await assert.rejects(request, /401/);
  for (const fields of [
    { assetId, action },
    { assetId, action, doItNow: true },
  ])
    assert.equal((await ask(admin, "command", fields)).type, "refused");
  assert.equal(admin.task("T1").execution.cancelRequested, false);
  assert.deepEqual(admin.asset(assetId).wantedQueue, ["T1"]);
  const log = readEntries(data, admin.run);
  const loss = log.find((e) => e.type === "disconnected" && e.session.id === "G1");
  assert.deepEqual(loss.actor, admin.session);
  assert.deepEqual(loss.session, north.session);
  assert.equal(log.filter((e) => e.type === "commandRefused").length, 2);
  admin.close();
  const next = await restart({ mode: "normal" });
  const owner = await client.resume(
    next.url,
    "Control",
    await client.login(next.url, "admin", password),
  );
  t.after(owner.close);
  assert.equal((await ask(owner, "command", { assetId, action })).type, "refused");
  const fresh = await accept(owner, "createKey", { kind: "gateway", label: metadata.label });
  const other = await client.connect(next.url, { kind: "gateway", name: "North", key: fresh.key });
  t.after(other.close);
  assert.equal(other.session.id, "G2");
  assert.equal(other.delivery(assetId), undefined);
  assert.doesNotMatch(
    JSON.stringify(await other.workHistory(assetId)),
    /revoked|key|admin|Control|requestedBy|createdBy/i,
  );
  assert.equal((await ask(owner, "command", { assetId, action })).type, "refused");
});

test("A keyed Gateway joins the next Run automatically with a fresh registration", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { north, admin } = await withRover(t);
  const first = north.run;
  const change = () =>
    new Promise((resolve) => {
      const stop = north.watchStatus((status) => {
        stop();
        resolve(status);
      });
    });
  const lost = change();
  await accept(admin, "endRun", { run: first });
  assert.equal(await lost, "stale");
  const resumed = change();
  t.mock.timers.tick(1000);
  assert.equal(await resumed, "live");
  assert.notEqual(north.run, first);
  assert.equal(north.session.id, "G2");
  assert.deepEqual(north.picture().assets, []);
  assert.equal((await accept(north, "register", { asset: rover })).assetId, "A2");
});

test("Authenticated Gateway views share queues and reports without administrative data or cross-registration writes", async (t) => {
  const frames = capture(t);
  const { admin, north, key, url, data } = await withRover(t);
  const secrets = [key, password];
  async function gateway(name) {
    const issued = await accept(admin, "createKey", { kind: "gateway", label: "Hidden " + name });
    secrets.push(issued.key);
    const peer = await client.connect(url, { kind: "gateway", name, key: issued.key });
    t.after(peer.close);
    return peer;
  }
  const south = await gateway("South");
  await accept(south, "register", { asset: rover });
  const assetId = "A1",
    taskId = "T1",
    action = { command: "land" },
    reportId = "trace";
  const at = "2026-12-26T00:00:00.000Z";
  await accept(admin, "command", { assetId, action });
  await accept(admin, "reorder", { assetId, wantedQueue: [taskId] });
  await ask(admin, "command", { assetId, action: { command: "takeoff" } });
  const queue = { taskIds: [taskId], effectiveAt: at };
  const measurement = {
    report: "position",
    position: { latitude: 0, longitude: 1 },
    measuredAt: at,
  };
  const update = { taskId, state: "running", eventTime: at };
  for (const [type, fields] of [
    ["availability", { availableCommands: ["land"] }],
    ["backlog", { gatewayPending: true, fieldlinkPending: false }],
    ["contact", { status: "yes" }],
    ["report", { reportId, measurement }],
    ["handoff", { taskId }],
    ["queue", { reportId, queue }],
    ["task", { reportId, update }],
    ["confirmUnsent", { taskId }],
  ]) {
    assert.equal((await ask(south, type, { assetId, ...fields })).type, "refused");
    if (["queue", "task", "handoff", "confirmUnsent"].includes(type))
      assert.equal((await ask(south, type, { assetId: "A2", ...fields })).type, "refused");
  }
  assert.deepEqual(await north.trail(assetId), { assetId, run: admin.run, points: [] });
  assert.equal(north.task(taskId).execution.state, "pending");
  await accept(north, "report", { assetId, reportId, measurement });
  await accept(north, "queue", { assetId, reportId, queue });
  await accept(admin, "cancel", { taskId });
  const fresh = await gateway("East");
  for (const peer of [north, south, fresh]) {
    for (const [type, fields] of [
      ["listKeys"],
      ["createKey", { label: "More", kind: "gateway" }],
      ["revokeKey", { keyId: "other" }],
      ["devices"],
      ["service"],
      ["inspectRun"],
      ["endRun", { run: admin.run }],
      ["disconnectDevice", { deviceId: admin.session.id }],
      ["setting", { assetId, setting: { setting: "pause", value: true } }],
      ["reorder", { assetId, wantedQueue: [taskId] }],
      ["cancel", { taskId }],
    ])
      assert.equal((await ask(peer, type, fields)).type, "refused");
    assert.deepEqual(peer.asset(assetId), admin.asset(assetId));
    assert.deepEqual(peer.asset(assetId).queue, queue);
    assert.deepEqual(peer.asset(assetId).wantedQueue, [taskId]);
    assert.equal(peer.task(taskId).execution.cancelRequested, true);
    assert.deepEqual(
      peer.delivery(assetId)?.tasks,
      peer === north ? [peer.task(taskId)] : undefined,
    );
    const state = await peer.stateAt(assetId, at);
    assert.deepEqual(state.tasks, [peer.task(taskId)]);
    const decisions = await peer.workHistory(assetId);
    assert.deepEqual(
      decisions.map((d) => d.type),
      ["accepted", "reordered", "refused", "cancelRequested", "queue"],
    );
    assert.deepEqual(decisions.at(-1).queue, queue);
    const trail = await peer.trail(assetId);
    assert.deepEqual(trail.points[0].measurement, measurement);
    const wire = frames.find((f) => f[1].fromCore.session.id === peer.session.id);
    assert.ok(wire);
    for (const { fromCore } of wire) {
      if (!fromCore) continue;
      for (const field of [
        "devices",
        "keys",
        "key",
        "metadata",
        "inspection",
        "historyToken",
        "activityCount",
        "status",
      ])
        assert.ok(!(field in fromCore));
    }
    assert.doesNotMatch(
      JSON.stringify([wire, state, decisions, trail]),
      /Control|admin|Hidden|private|createdBy|requestedBy|attribution|username|historyToken|inspection|metadata/,
    );
  }
  const entries = readFileSync(join(data, admin.run + ".jsonl"), "utf8");
  const log = entries.trim().split("\n").map(JSON.parse);
  assert.ok(log.every(isEntry));
  for (const type of ["measured", "queue"])
    assert.deepEqual(log.find((e) => e.type === type).actor, north.session);
  assert.equal(log.filter((e) => e.type === "registered").length, 2);
  const evidence =
    entries + readFileSync(join(data, "diagnostics.log"), "utf8") + JSON.stringify(frames);
  for (const secret of secrets) assert.ok(!evidence.includes(secret));
});

test("A second process waits for the live key holder, then stops retrying on rejection", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const frames = capture(t);
  const { admin, north, url, key, metadata } = await withRover(t);
  const waiting = client.connect(url, { kind: "gateway", name: "New process", key });
  const rejected = assert.rejects(waiting, client.AuthenticationError);
  assert.equal((await frames.at(-1).closed).code, 4009);
  assert.deepEqual(
    admin.picture().gateways.map((g) => g.id),
    ["G1"],
  );
  assert.equal(north.status(), "live");
  await accept(admin, "revokeKey", { keyId: metadata.id });
  await closed(north);
  t.mock.timers.tick(1000);
  await rejected;
  assert.equal((await frames.at(-1).closed).code, 4001);
  t.mock.timers.tick(4000);
  assert.equal(frames.length, 4);
});
