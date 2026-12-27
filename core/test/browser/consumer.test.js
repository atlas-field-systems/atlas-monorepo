import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { connect } from "@atlas-field-systems/client";
import { fixture } from "../fixture.js";

test("A sandboxed browser inspects a late fix while the marker stays live", async (t) => {
  const { start, data } = fixture(t);
  const { url } = await start();
  const north = await connect(url, { kind: "gateway", name: "North" });
  t.after(north.close);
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
  await north.request({ type: "register", requestId: "register", asset });
  async function send(second) {
    const measurement = {
      report: "position",
      measuredAt: `2026-12-25T10:00:0${second}.123Z`,
      position: { latitude: -35, longitude: 145 + second, altitude: 0 },
    };
    const reply = await north.request({
      type: "report",
      requestId: String(second),
      reportId: "fix",
      assetId: "A1",
      measurement,
    });
    assert.equal(reply.type, "accepted");
    return measurement;
  }
  const current = await send(5);
  const db = join(data, ".local/share/pki/nssdb");
  mkdirSync(db, { recursive: true });
  execFileSync("certutil", ["-d", "sql:" + db, "-N", "--empty-password"]);
  execFileSync("certutil", [
    "-d",
    "sql:" + db,
    "-A",
    "-n",
    "Core",
    "-t",
    "C,,",
    "-i",
    join(data, "cert"),
  ]);
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome-stable",
    env: { ...process.env, HOME: data },
    chromiumSandbox: true,
    headless: true,
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(url + "/runs/" + north.run + "/assets/A1/trail");
  const bundle = await build({
    entryPoints: ["core/test/browser/consumer.js"],
    platform: "browser",
    bundle: true,
    write: false,
    globalName: "consumer",
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.clock.install({ time: new Date("2026-12-25T10:00:00Z") });
  await page.clock.pauseAt(new Date("2026-12-25T10:00:01Z"));
  await page.evaluate(() => {
    window.WebSocket = class extends WebSocket {
      constructor(url) {
        super(url);
        window.wire = this;
      }
    };
  });
  const consumer = await page.evaluateHandle(() => window.consumer.inspect());
  const late = await send(4);
  const result = await consumer.evaluate((view) => view.history());
  const newest = await send(6);
  const updated = await consumer.evaluate((view) => view.next);
  const stale = await consumer.evaluate((view) => {
    const status = view.nextStatus();
    window.wire.close();
    return status;
  });
  assert.deepEqual(stale, { status: "stale", asset: updated });
  const missed = await send(7);
  await consumer.evaluate((view) => {
    window.reconnected = view.nextStatus();
  });
  await page.clock.fastForward(1000);
  const restored = await page.evaluate(() => window.reconnected);
  assert.equal(restored.status, "live");
  assert.deepEqual(restored.asset.reports, [missed]);
  const work = await consumer.evaluate((view) => view.work());
  assert.deepEqual(work.order, ["T1"]);
  assert.equal(work.task.attribution.createdBy, "chrome");
  assert.equal(work.task.execution.state, "pending");
  assert.deepEqual(work.history[0].task, work.task);
  assert.deepEqual(work.requested, { pause: true });
  assert.equal(north.delivery("A1").tasks[0].id, "T1");
  await consumer.evaluate((view) => view.close());
  assert.deepEqual(result.initial.reports, [current]);
  assert.deepEqual(result.marker, result.initial);
  assert.deepEqual(result.measurement, late);
  assert.deepEqual(result.past.reports, [late]);
  assert.deepEqual(result.point, { type: "Point", coordinates: [149, -35] });
  assert.deepEqual(
    result.trail.points.map((p) => p.measurement),
    [late, current],
  );
  assert.deepEqual(updated.reports, [newest]);
});
