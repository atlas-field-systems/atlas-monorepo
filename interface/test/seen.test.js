import test from "node:test";
import assert from "node:assert/strict";
import { workspace } from "./browser.js";

for (const late of [false, true]) {
  test(`The time filter keeps a terrain refinement received ${late ? "after" : "before"} the next sighting`, async t => {
    const terrain = Promise.withResolvers();
    const { north, page, openPage } = await workspace(t, () => terrain.promise);
    const description = { type: "sensor", commands: [], reports: ["observation"], settings: [], limits: {} };
    await north.request({ type: "register", requestId: "register", asset: { name: "Scout", description, availableCommands: [] } });
    const at = Date.now() - 2000;
    async function observe(time, location) {
      const measurement = {
        report: "observation", sourceId: "A1", thread: 1, observedAt: new Date(time).toISOString(),
        sensor: "camera", classification: { kind: "vehicle" }, location,
      };
      const reply = await north.request({ type: "report", requestId: "r", reportId: "camera", assetId: "A1", measurement });
      assert.equal(reply.type, "accepted");
    }
    await observe(at, {
      form: "bearing", origin: { latitude: 38, longitude: -77, altitude: 80 },
      bearing: 51, elevation: -30, maxRange: 100, uncertainty: { bearingError: 1, elevationError: 15 },
    });
    await openPage(`
      import { desk } from "./core";
      import { openReports, useSeen, useReports } from "./seen";
      import { useUi } from "./ui";
      openReports(useSeen.getState()[0]);
      window.atlas = { desk, useSeen, useUi, reports: () => useReports.getState()["A1.1"] };
    `);
    await page.waitForFunction(() => atlas.reports()?.length === 1);
    const wedge = await page.evaluate(() => atlas.reports()[0].region);
    async function next() {
      await observe(at + 1000, {
        form: "point", position: { latitude: 38, longitude: -77 }, uncertainty: { latitudeError: 5, longitudeError: 5 },
      });
      await page.waitForFunction(() => atlas.reports().length === 2);
    }
    if (late) await next();
    await page.evaluate(late => {
      atlas.refined = new Promise(resolve => {
        if (late) atlas.desk.watchLateReport("A1", resolve);
        else atlas.desk.watchObservation("A1", 1, resolve);
      });
    }, late);
    terrain.resolve(60);
    const refined = await page.evaluate(() => atlas.refined);
    assert.notDeepEqual(refined.region, wedge);
    if (!late) await next();
    const filtered = await page.evaluate(to => {
      atlas.useUi.setState({ seen: { to } });
      return atlas.useSeen.getState()[0];
    }, at);
    const { measurement, region, receivedAt } = refined;
    assert.deepEqual(filtered, { measurement, region, receivedAt });
    assert.equal(await page.evaluate(() => atlas.reports().length), 2);
  });
}

test("A Position update skips unchanged sighting details", async t => {
  const { north, page, openPage } = await workspace(t);
  const description = { type: "sensor", commands: [], reports: ["position", "observation"], settings: [], limits: {} };
  await north.request({ type: "register", requestId: "register", asset: { name: "Scout", description, availableCommands: [] } });
  const position = { latitude: 38, longitude: -77 };
  const observedAt = new Date().toISOString();
  const send = measurement => north.request({ type: "report", requestId: "r", reportId: "reading", assetId: "A1", measurement });
  for (const thread of [2, 1]) {
    await send({ report: "observation", sourceId: "A1", thread, observedAt, sensor: "camera", classification: { kind: "vehicle" },
      location: { form: "point", position, uncertainty: { latitudeError: 5, longitudeError: 5 } } });
  }
  await openPage(`
    import { usePicture, useMotion } from "./core";
    window.atlas = { useMotion, reads: 0 };
    for (const { measurement } of usePicture.getState().sightings) {
      const { sourceId } = measurement;
      Object.defineProperty(measurement, "sourceId", { get() { atlas.reads++; return sourceId; } });
    }
  `);
  await send({ report: "position", measuredAt: observedAt, position });
  await page.waitForFunction(() => atlas.useMotion.getState().A1);
  assert.equal(await page.evaluate(() => atlas.reads), 0);
});
