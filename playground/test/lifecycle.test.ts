import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { setDefaultCACertificates } from "node:tls";
import { connect } from "@atlas-field-systems/client";
import sharp from "sharp";
import { clear, empty, twoRovers, type Action, type Frame, type Rover } from "../model.ts";
import type { MapFetch } from "@atlas-field-systems/simulation/field";
import { open } from "../session.ts";

async function field(t: TestContext, rovers: Rover[] = twoRovers.rovers, mapFetch?: MapFetch) {
  const session = await open({ ...twoRovers, rovers }, mapFetch);
  t.after(() => session.close());
  let frame!: Frame;
  session.subscribe(next => { frame = next; });
  setDefaultCACertificates([readFileSync(session.ca, "utf8")]);
  const admin = await connect(frame.interfaceUrl, { kind: "interface", name: "Admin", deviceId: "admin" });
  t.after(() => admin.close());
  const act = async (action: Action) => {
    const receipt = await session.act("Script", frame.run, action);
    assert.ok(receipt.applied, JSON.stringify(receipt));
  };
  const run = frame.run;
  const local = () => frame.rovers[0]!;
  const wait = (check: () => void) => t.waitFor(check, { timeout: 12000 });
  await wait(() => assert.equal(local().assignment?.run, run));
  async function end() {
    await admin.request({ type: "endRun", run, requestId: crypto.randomUUID() });
    await wait(() => assert.notEqual(frame.run, run));
  }
  return { session, admin, act, local, wait, end, current: () => frame };
}

test("an offline Scout leaves the old pause behind and accepts local controls in the new Run", async t => {
  const { admin, act, local: scout, end, current, wait } = await field(t);
  const rover = "scout";
  await admin.request({
    type: "setting", requestId: crypto.randomUUID(), assetId: scout().assignment!.assetId,
    setting: { setting: "pause", value: true },
  });
  await wait(() => assert.equal(scout().received?.requestedSettings.pause, true));
  await act({ kind: "cut", link: { kind: "field", rover } });
  await end();
  const before = scout().position;
  await t.waitFor(() => assert.notDeepEqual(scout().position, before), { timeout: 4000 });
  await act({ kind: "mode", rover, mode: "manual" });
  await act({ kind: "move", rover, position: { latitude: 35.1, longitude: -81.1 } });
  await act({ kind: "battery", rover, percentage: 33 });
  assert.equal(scout().battery, 33);
  assert.equal(scout().assignment, undefined);
  assert.deepEqual(scout().queue, []);
  assert.equal(current().recent.some(e => e.item.source === "rover" && e.item.key === rover), false);
});

test("Activity includes rejected controls in the current Run", async t => {
  const session = await open(empty);
  t.after(() => session.close());
  let frame!: Frame;
  session.subscribe(next => { frame = next; });
  const action = { kind: "connect", rover: "unknown" } as const;
  const receipt = await session.act("Script", frame.run, action);
  assert.equal(receipt.applied, false);
  assert.deepEqual(frame.recent.at(-1)?.item, { source: "control", action, receipt });
});

test("a Gateway named -West registers and the session accepts another action", async (t) => {
  const session = await open(empty);
  t.after(() => session.close());
  let frame!: Frame;
  session.subscribe((next) => (frame = next));
  const run = frame.run;
  const gateway = { key: "west", name: "-West" };
  assert.ok((await session.act("Script", run, { kind: "addGateway", gateway })).applied);
  await t.waitFor(() => assert.equal(frame.core.picture.gateways[0]?.name, gateway.name), { timeout: 5000 });
  assert.ok((await session.act("Script", run, { kind: "join", name: "Jordan" })).applied);
});

test("Atlas can disconnect both a saved operator and an explicit rejoin", async (t) => {
  const session = await open({ ...empty, people: ["Jordan"] });
  t.after(() => session.close());
  let frame!: Frame;
  session.subscribe((next) => (frame = next));
  setDefaultCACertificates([readFileSync(session.ca, "utf8")]);
  const admin = await connect(frame.interfaceUrl, { kind: "interface", name: "Admin", deviceId: "admin" });
  t.after(() => admin.close());
  async function disconnect() {
    const reply = await admin.request({ type: "devices", requestId: crypto.randomUUID() });
    assert.ok("devices" in reply);
    const jordan = reply.devices.find((d) => d.name === "Jordan" && d.contact.status === "yes");
    assert.ok(jordan);
    const result = await admin.request({
      type: "disconnectDevice",
      deviceId: jordan.id,
      requestId: crypto.randomUUID(),
    });
    assert.equal(result.type, "accepted");
    await t.waitFor(() => assert.deepEqual(frame.setup.people, []));
  }
  assert.equal((await session.act("Script", frame.run, { kind: "leave", name: "jordan" })).applied, false);
  await disconnect();
  assert.ok((await session.act("Script", frame.run, { kind: "join", name: "Jordan" })).applied);
  await t.waitFor(() => assert.deepEqual(frame.setup.people, ["Jordan"]));
  await disconnect();
});

test("an invalid control port leaves no temporary Run files", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "playground-port-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const main = join(import.meta.dirname, "../main.ts");
  const result = spawnSync(process.execPath, [main, "--empty", "--port", "70000"], {
    env: { ...process.env, TMPDIR: dir },
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /ERR_SOCKET_BAD_PORT/);
  assert.deepEqual(readdirSync(dir), []);
});

const mule = { ...twoRovers.rovers[1], mode: "manual" as const };
const position = { latitude: 35.01, longitude: -81.02 };

test("a disconnected observer cannot authorize a stale Move after End Run", async t => {
  const { admin, session, current, wait } = await field(t, [mule]);
  const run = current().run;
  const reply = await admin.request({ type: "devices", requestId: crypto.randomUUID() });
  assert.ok("devices" in reply);
  const observer = reply.devices.find(d => d.name === "Playground")!;
  await admin.request({ type: "disconnectDevice", deviceId: observer.id, requestId: crypto.randomUUID() });
  await wait(() => assert.equal(current().core.status, "closed"));
  await admin.request({ type: "endRun", run, requestId: crypto.randomUUID() });
  await wait(() => assert.notEqual(admin.run, run));
  const receipt = await session.act("Script", run, { kind: "move", rover: mule.key, position });
  assert.equal(receipt.applied, false);
  assert.deepEqual(current().rovers[0]?.position, mule.route[0]);
});

test("Auto cannot start old work while Mule waits for its next assignment", async t => {
  const { admin, local, act, end, wait } = await field(t, [mule]);
  const rover = mule.key;
  const assetId = local().assignment!.assetId;
  await admin.request({ type: "command", requestId: crypto.randomUUID(), assetId, action: { command: "move-to", position } });
  await wait(() => assert.equal(local().received?.tasks[0]?.id, "T1"));
  await act({ kind: "cut", link: { kind: "field", rover } });
  await end();
  await act({ kind: "mode", rover, mode: "auto" });
  await sleep(1500);
  assert.deepEqual(local().position, mule.route[0]);
  assert.deepEqual(local().queue, []);
});

test("an offline sensor keeps the current Run's readings through reassignment", async t => {
  const sensor: Rover = { ...mule, type: "sensor", route: [{ ...position, altitude: 180 }] };
  const { admin, act, local, wait, end, current } = await field(t, [sensor]);
  const rover = sensor.key;
  const link = { kind: "field", rover } as const;
  await act({ kind: "cut", link });
  await end();
  await act({ kind: "battery", rover, percentage: 32 });
  await act({ kind: "tilt", rover, elevation: -20 });
  await act({ kind: "restore", link });
  await wait(() => assert.equal(local().assignment?.run, current().run));
  assert.equal(local().battery, 32);
  assert.equal(local().elevation, -20);
  await wait(() => {
    const reports = admin.asset(local().assignment!.assetId)?.reports;
    assert.ok(reports?.some(r => r.report === "battery" && r.percentage === 32));
    assert.ok(reports?.some(r => r.report === "camera" && r.orientation.elevation === -20));
  });
});

test("a quadcopter below launch altitude can still fly and land on local terrain", async t => {
  const pilot: Rover = {
    ...mule, type: "quadcopter", mode: "auto", route: [{ ...mule.route[0], altitude: 100 }],
  };
  const valley = await sharp({
    create: { width: 512, height: 512, channels: 3, background: { r: 128, g: 50, b: 0 } },
  }).webp({ lossless: true }).toBuffer();
  const { admin, local, wait, act } = await field(t, [pilot], async url =>
    url.endsWith(".json") ? Response.json({ items: [] }) : new Response(valley));
  const assetId = local().assignment!.assetId;
  await act({ kind: "move", rover: pilot.key, position: { ...position, altitude: 80 } });
  await wait(() => assert.deepEqual(admin.asset(assetId)?.availability, ["move-to", "return-home", "land"]));
  assert.equal(local().airborne, true);
  await admin.request({ type: "command", requestId: crypto.randomUUID(), assetId, action: { command: "land" } });
  await wait(() => assert.deepEqual(admin.asset(assetId)?.availability, ["takeoff"]));
  assert.equal(local().position.altitude, 50);
  assert.equal(local().airborne, false);
});

test("a delayed Gateway receipt stays in the Run that originated it", async t => {
  const { admin, act, current, local, wait, end } = await field(t, [mule]);
  const link = { kind: "uplink", gateway: "north" } as const;
  await act({ kind: "profile", profile: { link, up: clear, down: { ...clear, delayMs: 1500 } } });
  await act({ kind: "move", rover: mule.key, position });
  const report = current().recent.find(e => e.item.source === "rover" && e.item.position?.latitude === position.latitude)?.item;
  assert.ok(report?.source === "rover");
  await wait(() => assert.ok(admin.asset(local().assignment!.assetId)?.reports.some(r =>
    r.report === "position" && r.position.latitude === position.latitude)));
  await act({ kind: "cut", link: { kind: "field", rover: mule.key } });
  await end();
  await sleep(3000);
  assert.ok(!current().recent.some(e => e.item.source === "gateway" && e.item.reportId === report.reportId));
  assert.deepEqual(current().handoffs, []);
});

test("loading Empty retires a field even with complete DataLink loss", { timeout: 20000 }, async t => {
  const loss = { ...clear, lossPercent: 100 };
  const session = await open({
    ...twoRovers,
    rovers: Array.from({ length: 6 }, (_, i) => ({ ...mule, key: "mule" + i })),
    profiles: [{ link: { kind: "uplink", gateway: "north" }, up: loss, down: loss }],
  });
  t.after(() => session.close());
  let frame!: Frame;
  session.subscribe(next => { frame = next; });
  const run = frame.run;
  await t.waitFor(() => assert.ok(frame.measurements.length), { timeout: 5000 });
  assert.ok((await session.act("Script", run, { kind: "load", setup: empty })).applied);
  await t.waitFor(() => assert.notEqual(frame.run, run));
  assert.ok((await session.act("Script", frame.run, { kind: "join", name: "Jordan" })).applied);
});

test("Ctrl+C during field startup removes the private session", async t => {
  const dir = mkdtempSync(join(tmpdir(), "playground-start-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const child = spawn(process.execPath, [join(import.meta.dirname, "../main.ts")], {
    env: { ...process.env, TMPDIR: dir },
  });
  const exit = once(child, "exit");
  t.after(() => { if (child.exitCode === null) child.kill(); });
  await t.waitFor(() => assert.ok(readdirSync(dir, { recursive: true }).some(f => f.includes("field-"))));
  child.kill("SIGINT");
  assert.deepEqual(await exit, [0, null]);
  assert.deepEqual(readdirSync(dir), []);
});
