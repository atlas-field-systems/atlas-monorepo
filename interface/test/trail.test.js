// The page's own trail against Core's, in a real browser, through lost connections and late Positions.
import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { workspace } from "./browser.js";

test("An open trail keeps its Positions and speeds through late reports and reconnects", async t => {
  const { north, page, openPage, restart } = await workspace(t);
  const began = Date.now() - 60_000;
  let sent = 0;
  const contact = async live => { while ((north.status() === "live") !== live) await wait(20); };
  async function send(...seconds) {
    await contact(true);
    for (const second of seconds) {
      const measurement = { report: "position", measuredAt: new Date(began + second * 1000).toISOString(), position: { latitude: -35, longitude: 145 + second ** 2 / 100_000, altitude: 0 } };
      const reply = await north.request({ type: "report", requestId: "p" + ++sent, reportId: "fix", assetId: "A1", measurement });
      assert.equal(reply.type, "accepted");
    }
  }
  const description = { type: "rover", commands: [], reports: ["position"], settings: [], limits: {} };
  await north.request({ type: "register", requestId: "register", asset: { name: "Scout", description, availableCommands: [] } });
  await send(1, 2, 3, 5);

  await openPage('import * as page from "./core"; window.atlas = page;');
  // Positions that reach the page after Core has read its trail and before the page has it.
  let meanwhile = [];
  await page.route("**/trail", async route => {
    const response = await route.fetch();
    await send(...meanwhile);
    await wait(100);
    await route.fulfill({ response });
  });
  const loaded = () => page.waitForResponse("**/trail").then(() => wait(300));
  const seen = () => page.evaluate(began => atlas.useTrails.getState().A1.map(({ time }) => (time - began) / 1000), began);

  meanwhile = [7, 8, 6];
  await Promise.all([loaded(), page.evaluate(() => atlas.openTrail("A1"))]);
  assert.deepEqual(await seen(), [1, 2, 3, 5, 6, 7, 8]);
  // Uneven movement makes the last second different from the three-second average.
  const speeds = () => page.evaluate(() => atlas.useTrails.getState().A1.map(f => f.speed));
  const before = await speeds();
  await send(9, 4);
  await page.waitForFunction(() => atlas.useTrails.getState().A1.length === 9);
  assert.deepEqual(await seen(), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const live = await speeds();
  // At second 7 the window now starts at 4 instead of 3.
  assert.notEqual(live[6], before[5]);

  for (const next of [10, 20, 30]) {
    meanwhile = [next + 5, next + 6, next + 4];
    const again = loaded();
    await restart(() => contact(false));
    await send(next + 3, next, next + 1); // The current fix arrives first, then the missed ones.
    await again;
    assert.deepEqual((await speeds()).slice(0, 9), live);
    await send(next + 2);
  }
  await wait(200);
  meanwhile = [];
  const { points } = await page.evaluate(() => atlas.desk.trail("A1"));
  assert.deepEqual(await seen(), points.map(({ measurement }) => (Date.parse(measurement.measuredAt) - began) / 1000));
  assert.equal(points.length, sent);
});

test("Corrections replace the same measurement time in motion and the open trail", async t => {
  const { north, page, openPage } = await workspace(t);
  const description = { type: "rover", commands: [], reports: ["position"], settings: [], limits: {} };
  await north.request({ type: "register", requestId: "register", asset: { name: "Scout", description, availableCommands: [] } });
  const start = Date.now() - 10000;
  async function send(second, latitude) {
    const measurement = { report: "position", measuredAt: new Date(start + second * 1000).toISOString(), position: { latitude, longitude: 145 } };
    const reply = await north.request({ type: "report", requestId: "p", reportId: "fix", assetId: "A1", measurement });
    assert.equal(reply.type, "accepted");
  }
  await send(0, 35);
  await send(4, 35.001);
  await openPage('import * as page from "./core"; window.atlas = page;');
  const speed = () => page.evaluate(() => atlas.currentFix(atlas.useMotion.getState().A1, atlas.useTrails.getState().A1).speed);
  assert.equal(await speed(), undefined);
  await page.route("**/trail", async route => {
    const response = await route.fetch();
    await send(4, 35.0015);
    await page.waitForFunction(() => atlas.desk.asset("A1").reports[0].position.latitude === 35.0015);
    await route.fulfill({ response });
  });
  await page.evaluate(() => atlas.openTrail("A1"));
  await page.waitForFunction(() => atlas.useTrails.getState().A1?.length === 2);
  assert.equal(await page.evaluate(() => atlas.useTrails.getState().A1[1].latitude), 35.0015);
  assert.equal((await speed()).toFixed(1), "41.7");
  await send(4, 35.002);
  await page.waitForFunction(() => atlas.desk.asset("A1").reports[0].position.latitude === 35.002);
  assert.equal(await page.evaluate(() => atlas.useMotion.getState().A1.last.latitude), 35.002);
  assert.equal((await speed()).toFixed(1), "55.7");
  await page.evaluate(() => { atlas.desk.watchLateReport("A1", () => window.late = true); });
  await send(0, 35.002);
  await page.waitForFunction(() => window.late);
  assert.equal(await speed(), 0);
  assert.deepEqual(await page.evaluate(() => atlas.useTrails.getState().A1.map(f => [f.latitude, f.speed])), [[35.002, undefined], [35.002, 0]]);
});

test("Reselecting Scout recovers a failed trail read on the live connection", async t => {
  const { north, page, openPage } = await workspace(t);
  const description = { type: "rover", commands: [], reports: ["position"], settings: [], limits: {} };
  await north.request({ type: "register", requestId: "register", asset: { name: "Scout", description, availableCommands: [] } });
  const start = Date.now() - 10_000;
  async function position(second) {
    const measurement = { report: "position", measuredAt: new Date(start + second * 1000).toISOString(), position: { latitude: second, longitude: 145 } };
    assert.equal((await north.request({ type: "report", requestId: "p", reportId: "fix", assetId: "A1", measurement })).type, "accepted");
  }
  await position(1);
  await openPage(`
    import { openTrail, useTrails, useMotion } from "./core";
    import { useUi } from "./ui";
    window.atlas = { openTrail, useTrails, useMotion, select: useUi.getState().select };
  `);
  let reads = 0;
  await page.route("**/trail", async route => {
    if (++reads === 1) return route.fulfill({ status: 503 });
    const response = await route.fetch();
    await position(4);
    await position(3);
    await page.waitForFunction(() => atlas.useMotion.getState().A1.last.latitude === 4);
    await route.fulfill({ response });
  });
  const select = () => page.evaluate(() => { atlas.select({ type: "asset", id: "A1" }); atlas.openTrail("A1"); });
  const failed = page.waitForResponse("**/trail");
  await select();
  assert.equal((await failed).status(), 503);
  await position(2);
  await page.waitForFunction(() => atlas.useMotion.getState().A1.last.latitude === 2);
  await page.evaluate(() => atlas.openTrail("A1"));
  await page.evaluate(() => atlas.select());
  await select();
  await page.waitForFunction(() => atlas.useTrails.getState().A1?.length === 4, undefined, { timeout: 3000 });
  assert.equal(reads, 2);
  assert.deepEqual(await page.evaluate(() => atlas.useTrails.getState().A1.map(f => f.latitude)), [1, 2, 3, 4]);
});

test("A ten-hour trail at four fixes per second shows a new peak while an earlier fix is pinned", async t => {
  const { north, page, openPage } = await workspace(t);
  const description = { type: "rover", commands: [], reports: ["position"], settings: [], limits: {} };
  await north.request({ type: "register", requestId: "register", asset: { name: "Scout", description, availableCommands: [] } });
  await openPage(`
    import { createRoot } from "react-dom/client";
    import { desk, useTrails } from "./core";
    import { Timeline } from "./timeline";
    const start = Date.now() - 36_000_000 - 250;
    const trail = Array.from({ length: 144_001 }, (_, i) => ({
      time: start + i * 250, latitude: 35.9, longitude: -81.88, speed: i === 72_000 ? 12 : 2,
    }));
    useTrails.setState({ A1: trail });
    createRoot(document.querySelector(".boot")).render(<Timeline asset={desk.asset("A1")} />);
    window.atlas = { trail, useTrails };
  `);
  await page.getByText("12.0 m/s top").waitFor();
  await page.locator(".track").click({ position: { x: 5, y: 30 } });
  const pinned = await page.locator(".timeline header b").innerText();
  await page.evaluate(() => {
    const last = atlas.trail.at(-1);
    atlas.useTrails.setState({ A1: [...atlas.trail, { ...last, time: last.time + 250, speed: 15 }] });
  });
  await page.getByText("15.0 m/s top").waitFor();
  assert.equal(await page.locator(".timeline header b").innerText(), pinned);
  await page.getByText("Back to live").click();
  assert.equal(await page.locator(".pin").count(), 0);
});
