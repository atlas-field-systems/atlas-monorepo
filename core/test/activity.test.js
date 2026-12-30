import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { connect } from "@atlas-field-systems/client";
import { fixture } from "./fixture.js";
import { capture } from "./capture.js";

const desk = { kind: "interface", deviceId: "desk", name: "Desk" };
const north = { kind: "gateway", name: "North" };
const service = { type: "service", requestId: "status" };

test("Service clocks follow Core restart and Run rollover independently", async (t) => {
  const f = fixture(t);
  let time = Date.parse("2026-12-25T10:00:00Z");
  const options = { now: () => new Date(time) };
  await f.start(true, options);
  time += 90000;
  const { url } = await f.restart(options);
  time += 3000;
  const first = await connect(url, desk);
  t.after(first.close);
  const { status } = await first.request(service);
  assert.equal(status.uptimeMs, 3000);
  assert.equal(status.runDurationMs, 93000);
  assert.equal(status.health, "ok");
  assert.ok(status.load >= 0 && status.load <= 1);
  assert.ok(status.usedBytes > 0 && status.usedBytes < status.totalBytes);
  assert.deepEqual(status.connected, { interfaces: 1, gateways: 0, plugins: 0, assets: 0 });
  await first.request({ type: "endRun", requestId: "end", run: first.run });
  first.close();
  time += 5000;
  const next = await connect(url, desk);
  t.after(next.close);
  const after = (await next.request(service)).status;
  assert.equal(after.uptimeMs, 8000);
  assert.equal(after.runDurationMs, 5000);
});

test("Load follows the last few seconds, not the time since Core started", async (t) => {
  const { url } = await fixture(t).start();
  const client = await connect(url, desk);
  t.after(client.close);
  const load = async () => (await client.request(service)).status.load;
  const busyUntil = performance.now() + 1500;
  while (performance.now() < busyUntil);
  assert.ok((await load()) > 0.5);
  await delay(5200);
  assert.ok((await load()) < 0.1);
});

test("Late work and applied settings sort by event time inside stable acceptance ranges", async (t) => {
  const frames = capture(t);
  const f = fixture(t);
  const { url } = await f.start();
  const gateway = await connect(url, north);
  t.after(gateway.close);
  const operator = await connect(url, desk);
  t.after(operator.close);
  const asset = {
    name: "Scout",
    description: {
      type: "rover",
      reports: ["position"],
      commands: ["land"],
      settings: ["pause"],
      limits: {},
    },
    availableCommands: [],
  };
  async function send(peer, type, fields) {
    const reply = await peer.request({ type, requestId: type, ...fields });
    assert.equal(reply.type, "accepted", reply.reason);
    return reply;
  }
  const { assetId } = await send(gateway, "register", { asset });
  const { taskId } = await send(operator, "command", { assetId, action: { command: "land" } });
  const after = operator.activityCount;
  assert.equal(after, 5);
  f.advance(60000);
  const at = (seconds) => "2026-12-25T10:00:" + seconds + ".000Z";
  const report = { assetId, reportId: "repeat" };
  const position = {
    report: "position",
    measuredAt: at(22),
    position: { latitude: 0, longitude: 0 },
  };
  await send(gateway, "report", { ...report, measurement: position });
  await send(gateway, "task", {
    ...report,
    update: { taskId, state: "done", eventTime: at(30) },
  });
  const setting = { setting: "pause", value: true };
  await send(operator, "setting", { assetId, setting });
  await send(gateway, "report", {
    ...report,
    measurement: { report: "setting", ...setting, measuredAt: at(25) },
  });
  await send(gateway, "task", {
    ...report,
    update: { taskId, state: "running", eventTime: at(20) },
  });
  await send(gateway, "queue", {
    ...report,
    queue: { effectiveAt: at(10), taskIds: [taskId] },
  });
  const late = await connect(url, { ...desk, deviceId: "late" });
  t.after(late.close);
  const run = late.run;
  assert.equal(late.activityCount, 11);
  const changes = await late.activity({ run, after, through: 10 });
  assert.deepEqual(
    changes.map((e) => e.type),
    ["queue", "task", "measured", "task", "settingRequested"],
  );
  assert.equal(changes[1].update.state, "running");
  assert.equal(changes[3].update.state, "done");
  assert.equal(changes[2].measurement.setting, "pause");
  for (const event of changes.slice(0, 4)) assert.deepEqual(event.actor, gateway.session);
  assert.deepEqual(changes[4].actor, operator.session);
  assert.equal((await operator.trail(assetId)).points[0].measurement.report, "position");
  const earlier = await late.activity({ run, after: 0, through: after });
  assert.deepEqual(
    earlier.map((e) => e.type),
    ["started", "connected", "connected", "registered", "taskRequested"],
  );
  assert.equal(earlier[4].task.attribution.createdBy, "desk");
  assert.deepEqual(earlier[3].asset.reports, []);
  assert.equal((await gateway.request(service)).type, "refused");
  await assert.rejects(gateway.activity(), /403/);
  assert.doesNotMatch(JSON.stringify(frames[0]), /activityCount|desk|uptimeMs/);
  assert.ok(!JSON.stringify(frames[2][1]).includes("taskRequested"));
  const { isActivity } = await import("@atlas-field-systems/api");
  assert.equal(isActivity({ run, events: [{ ...changes[2], measurement: position }] }), false);
});
