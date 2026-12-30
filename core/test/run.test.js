import { appendFileSync, readFileSync, writeFileSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { isEntry } from "@atlas-field-systems/api";
import test from "node:test";
import assert from "node:assert/strict";
import { connect } from "@atlas-field-systems/client";
import { capture } from "./capture.js";
import { fixture } from "./fixture.js";

const device = { kind: "interface", deviceId: "private-device", name: "Private desk" };
const asset = {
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
const register = { type: "register", requestId: "register", asset };
const command = { type: "command", requestId: "work", assetId: "A1", action: { command: "land" } };
const inspect = { type: "inspectRun", requestId: "inspect" };
async function setup(t) {
  const env = fixture(t);
  const core = await env.start();
  async function open(identity, url = core.url) {
    const client = await connect(url, identity);
    t.after(() => client.close());
    return client;
  }
  const gateway = await open({ kind: "gateway", name: "North" });
  const admin = await open(device);
  assert.equal((await gateway.request(register)).assetId, "A1");
  assert.equal((await admin.request(command)).taskId, "T1");
  return { ...env, core, gateway, admin, open };
}

test("Admin inspection follows displaced work and cancellation through actual outcome", async (t) => {
  const { admin, gateway, core } = await setup(t);
  const report = async (taskId, state, second) => {
    const update = { taskId, state, eventTime: "2026-12-25T11:00:0" + second + ".000Z" };
    assert.equal(
      (
        await gateway.request({
          type: "task",
          requestId: "task",
          reportId: "trace",
          assetId: "A1",
          update,
        })
      ).type,
      "accepted",
    );
  };
  await admin.request(command);
  await report("T1", "running", 1);
  await report("T2", "running", 2);
  await report("T2", "done", 3);
  const read = async () => {
    const reply = await admin.request(inspect);
    assert.equal(reply.type, "accepted");
    assert.deepEqual(reply.inspection, core.inspectRun());
    assert.equal(reply.inspection.run, admin.run);
    assert.match(reply.inspection.warning, /ending a Run cannot stop physical motion/i);
    return reply.inspection.unfinished;
  };
  const before = await read();
  assert.deepEqual(admin.asset("A1").wantedQueue, []);
  assert.deepEqual(before, [admin.task("T1")]);
  assert.equal(before[0].execution.cancelRequested, false);
  assert.equal((await gateway.request(inspect)).type, "refused");
  await admin.request({ type: "cancel", taskId: "T1", requestId: "cancel" });
  const [pending] = await read();
  assert.equal(pending.execution.cancelRequested, true);
  assert.equal(pending.cancellation.requestedBy, device.deviceId);
  for (const view of [
    gateway.picture(),
    await gateway.workHistory("A1"),
    await gateway.stateAt("A1", "2026-12-25T12:00:00.000Z"),
  ])
    assert.doesNotMatch(JSON.stringify(view), /private|requestedBy|createdBy|warning/i);
  await report("T1", "cancelled", 4);
  assert.deepEqual(await read(), []);
  assert.equal(admin.task("T1").cancellation.confirmedBy, "A1");
});

function archived(data, run) {
  const folder = join(data, "archives", run);
  const entries = readFileSync(join(folder, run + ".jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  for (const entry of entries) assert.ok(isEntry(entry));
  return { entries, folder };
}

test("Only an Admin can end the selected Run with unfinished work and immediately get a fresh Run", async (t) => {
  const { core, data, gateway, admin, open } = await setup(t);
  const { run } = admin;
  const end = { type: "endRun", run, requestId: "end" };
  assert.equal((await gateway.request(end)).type, "refused");
  assert.equal((await admin.request({ ...end, run: "2026-01-01T00:00:00.000Z" })).type, "refused");
  await admin.request({
    type: "setting",
    requestId: "pause",
    assetId: "A1",
    setting: { setting: "pause", value: true },
  });
  const uploaded = await admin.upload(
    { requestId: "log", name: "log.txt" },
    new TextEncoder().encode("original bytes"),
  );
  assert.equal(uploaded.objectId, "F1");
  writeFileSync(join(data, "setup"), "retained");
  assert.deepEqual(await admin.request(end), { type: "accepted", requestId: "end" });
  const fresh = await open(device);
  assert.notEqual(fresh.run, run);
  assert.deepEqual(fresh.picture(), { gateways: [], assets: [], tasks: [] });
  assert.deepEqual(core.inspectRun().unfinished, []);
  assert.equal((await fetch(core.url + "/runs/" + run + "/assets/A1/work")).status, 404);
  const { entries, folder } = archived(data, run);
  assert.deepEqual(entries.at(-1), {
    type: "ended",
    actor: admin.session,
    source: "core",
    stop: false,
    decidedAt: entries.at(-1).decidedAt,
  });
  assert.equal(entries.filter((e) => e.type === "cancelRequested").length, 0);
  assert.equal(entries.find((e) => e.type === "settingRequested").actor.id, device.deviceId);
  assert.equal(readFileSync(join(folder, "uploads", "F1"), "utf8"), "original bytes");
  assert.deepEqual(readdirSync(join(data, "uploads")), []);
  assert.equal(readFileSync(join(data, "setup"), "utf8"), "retained");
});

test("A torn final entry leaves the same Run ready for more work across two restarts", async (t) => {
  const { core, data, admin, gateway, start, open } = await setup(t);
  const { run } = admin;
  admin.close();
  gateway.close();
  await core.close();
  const path = join(data, run + ".jsonl");
  const complete = readFileSync(path);
  const torn = Buffer.from('{"type":"connected","actor":{"name":"café').subarray(0, -1);
  appendFileSync(path, torn);

  const resumed = await start();
  const desk = await open(device, resumed.url);
  assert.equal(desk.run, run);
  assert.deepEqual(desk.asset("A1").wantedQueue, ["T1"]);
  assert.deepEqual(readFileSync(path).subarray(0, complete.length), complete);
  assert.equal((await desk.request(command)).taskId, "T2");
  desk.close();
  await resumed.close();

  const again = await open(device, (await start()).url);
  assert.equal(again.run, run);
  assert.deepEqual(again.asset("A1").wantedQueue, ["T1", "T2"]);
  const recovery = JSON.parse(readFileSync(join(data, "diagnostics.log"), "utf8"));
  assert.equal(recovery.type, "incompleteEntrySaved");
  assert.equal(recovery.run, run);
  assert.equal(recovery.keptBytes, complete.length);
  assert.deepEqual(readFileSync(join(data, recovery.evidence)), torn);
});

test("A complete last entry missing only its newline stays separate from the next start", async (t) => {
  const { data, start } = fixture(t);
  const core = await start(false);
  const path = join(data, core.inspectRun().run + ".jsonl");
  await core.close();
  const complete = readFileSync(path);
  writeFileSync(path, complete.subarray(0, -1));
  await start();
  assert.deepEqual(readFileSync(path).subarray(0, complete.length), complete);
});

test("Core refuses a corrupt Run entry even on the last line", async (t) => {
  const { data, start } = fixture(t);
  const core = await start(false);
  const path = join(data, core.inspectRun().run + ".jsonl");
  await core.close();
  const complete = readFileSync(path);
  const malformed = Buffer.concat([Buffer.from('{"type":"sta'), Buffer.from([0xc3, 0x28])]);
  const tails = ['{"type":"sta\n', '{"type":!}', '{"type":"unknown"}', 'bad\n{"type":', malformed];
  for (const invalid of tails) {
    const damaged = Buffer.concat([complete, Buffer.from(invalid)]);
    writeFileSync(path, damaged);
    await assert.rejects(start());
    assert.deepEqual(readFileSync(path), damaged);
  }
});

for (const when of ["before", "after"]) {
  test(`Startup completes a Run closure interrupted ${when} moving uploads`, async (t) => {
    const { core, data, admin, gateway, start, open } = await setup(t);
    const { run } = admin;
    const bytes = Buffer.from("original bytes");
    const { objectId } = await admin.upload({ requestId: "file", name: "log.txt" }, bytes);
    assert.ok(objectId);
    admin.close();
    gateway.close();
    await core.endRun(run, { stop: true });

    const folder = join(data, "archives", run);
    const log = run + ".jsonl";
    const originalLog = readFileSync(join(folder, log));
    renameSync(join(folder, log), join(data, log));
    if (when === "before") renameSync(join(folder, "uploads"), join(data, "uploads"));

    const next = await start();
    const fresh = await open(device, next.url);
    assert.notEqual(fresh.run, run);
    assert.deepEqual(fresh.picture(), { gateways: [], assets: [], tasks: [] });
    assert.deepEqual(readdirSync(join(data, "uploads")), []);
    await next.endRun(fresh.run, { stop: true });
    assert.deepEqual(readFileSync(join(folder, "uploads", objectId)), bytes);
    assert.deepEqual(readFileSync(join(folder, log)), originalLog);
  });
}

function untilStatus(client, expected) {
  if (client.status() === expected) return Promise.resolve();
  return new Promise((resolve) => {
    const remove = client.watchStatus((status) => {
      if (status === expected) {
        remove();
        resolve();
      }
    });
  });
}

test("Established Gateways automatically rejoin with fresh identity and reject closed-Run traffic", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  let oldToken;
  capture(t, (value) => {
    oldToken ??= value;
  });
  const { gateway, admin, data, core } = await setup(t);
  assert.ok(oldToken);
  const { run } = gateway;
  const report = {
    type: "report",
    assetId: "A1",
    requestId: "position",
    reportId: "trace",
    measurement: { report: "position", measuredAt: run, position: { latitude: 0, longitude: 0 } },
  };
  assert.equal((await gateway.request(report)).type, "accepted");
  await admin.request({
    type: "setting",
    requestId: "pause",
    assetId: "A1",
    setting: { setting: "pause", value: true },
  });
  const applied = await gateway.request({
    ...report,
    measurement: { report: "setting", setting: "pause", value: true, measuredAt: run },
  });
  assert.equal(applied.type, "accepted");
  await admin.request({ type: "cancel", requestId: "cancel", taskId: "T1" });
  const pictures = [];
  admin.watchPicture(() => pictures.push({ run: admin.run, assets: admin.picture().assets }));
  await admin.request({ type: "endRun", run, requestId: "end" });
  await Promise.all([gateway, admin].map((c) => untilStatus(c, "stale")));
  t.mock.timers.tick(1000);
  await Promise.all([gateway, admin].map((c) => untilStatus(c, "live")));
  assert.notEqual(gateway.run, run);
  assert.equal(gateway.run, admin.run);
  assert.deepEqual(pictures.find((p) => p.run !== run), { run: admin.run, assets: [] });
  assert.equal(admin.outage, undefined);
  await assert.rejects(admin.activity({ run, after: 0, through: 1 }), /Different Run/);
  assert.equal(gateway.session.id, "G2");
  assert.deepEqual(gateway.picture().assets, []);
  assert.deepEqual(gateway.picture().tasks, []);
  assert.equal(gateway.delivery("A1"), undefined);
  assert.equal((await gateway.request(register)).assetId, "A2");
  assert.deepEqual(gateway.asset("A2").reports, []);
  assert.deepEqual(gateway.delivery("A2"), { tasks: [], requestedSettings: {} });
  assert.equal((await gateway.request(report)).type, "refused");
  assert.equal(
    (
      await gateway.request({
        type: "task",
        assetId: "A2",
        requestId: "task",
        reportId: "trace",
        update: { taskId: "T1", state: "done", eventTime: run },
      })
    ).type,
    "refused",
  );
  assert.deepEqual((await gateway.trail("A2")).points, []);
  await assert.rejects(admin.workHistory("A1"), /404/);
  assert.equal((await admin.request({ ...command, assetId: "A2" })).taskId, "T2");
  const response = await fetch(core.url + "/runs/" + admin.run + "/assets/A2/work", {
    headers: { Authorization: "Bearer " + oldToken },
  });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).decisions, await gateway.workHistory("A2"));
  assert.equal((await admin.workHistory("A2"))[0].task.attribution.createdBy, device.deviceId);
  const { entries } = archived(data, run);
  assert.equal(entries.filter((e) => e.type === "measured").length, 2);
  assert.deepEqual(entries.find((e) => e.type === "cancelRequested").actor, admin.session);
  assert.equal(entries.at(-1).type, "ended");
  assert.ok(!JSON.stringify(entries).includes(oldToken));
});

test("Local End Run and stop waits for startup and retains both archives across the next local end", async (t) => {
  const { core, data, admin, gateway, start, open } = await setup(t);
  const { run } = core.inspectRun();
  assert.equal(core.inspectRun().unfinished[0].id, "T1");
  await core.endRun(run, { stop: true });
  assert.throws(() => core.inspectRun(), /no active Run/);
  await assert.rejects(fetch(core.url));
  assert.deepEqual(
    readdirSync(data).filter((file) => file.endsWith(".jsonl")),
    [],
  );
  const first = archived(data, run).entries;
  assert.equal(first.at(-1).actor, "local");
  assert.equal(first.at(-1).stop, true);
  admin.close();
  gateway.close();
  const next = await start();
  const second = next.inspectRun().run;
  assert.notEqual(second, run);
  const north = await open(
    { kind: "gateway", name: "North", gatewayId: "G1", previousRun: run },
    next.url,
  );
  assert.equal(north.session.id, "G2");
  assert.deepEqual(north.picture().tasks, []);
  await assert.rejects(next.endRun(run), /no longer active/);
  await next.endRun(second);
  assert.notEqual(next.inspectRun().run, second);
  assert.equal(archived(data, second).entries.at(-1).stop, false);
  assert.deepEqual(archived(data, run).entries, first);
});
