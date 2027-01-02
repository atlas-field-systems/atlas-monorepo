import test from "node:test";
import assert from "node:assert/strict";
import { workspace } from "./browser.js";

function openMove(openPage) {
  return openPage(`
    import { createRoot } from "react-dom/client";
    import { SendTask } from "./send";
    import { useUi } from "./ui";
    import { desk } from "./core";
    document.querySelector(".boot").style.width = "300px";
    const map = { project: () => ({ x: 100, y: 100 }), getContainer: () => document.body, on() {}, off() {} };
    const view = { map, covered: () => ({ right: 0, bottom: 0 }) };
    const pick = longitude => useUi.setState({ draft: { assetId: "A1", latitude: -35, longitude } });
    pick(145);
    function Editor() {
      const draft = useUi(u => u.draft);
      return draft && <SendTask view={view} draft={draft} />;
    }
    createRoot(document.querySelector(".boot")).render(<Editor />);
    window.atlas = { pick, desk };
  `);
}

test("Move uses the selected destination's ground even if the first height arrives last", async t => {
  const first = Promise.withResolvers();
  const { north, page, openPage } = await workspace(t, async ({ longitude }) => longitude === 145 ? first.promise : 450);
  const description = { type: "quadcopter", commands: ["move-to"], reports: ["position"], settings: [], limits: {} };
  await north.request({ type: "register", requestId: "register", asset: { name: "Scout", description, availableCommands: ["move-to"] } });
  const measurement = { report: "position", measuredAt: new Date().toISOString(), position: { latitude: -35, longitude: 144, altitude: 500 } };
  await north.request({ type: "report", requestId: "p", reportId: "fix", assetId: "A1", measurement });
  const pending = page.waitForRequest("**/maps/height?*");
  await openMove(openPage);
  const request = await pending;
  await page.evaluate(() => atlas.pick(146));
  await page.getByText("550 m").waitFor();
  first.resolve(200);
  await (await request.response()).finished();
  await page.getByRole("button", { name: "Send" }).click();
  await page.waitForFunction(() => atlas.desk.task("T1"));
  assert.deepEqual(await page.evaluate(() => atlas.desk.task("T1").action.position), { latitude: -35, longitude: 146, altitude: 550 });
});

test("A rover that reports altitude moves without a flight height", async t => {
  const { north, page, openPage } = await workspace(t, async () => 100);
  const description = { type: "rover", commands: ["move-to"], reports: ["position", "battery"], settings: ["pause"], limits: { maxAltitude: 140 } };
  await north.request({ type: "register", requestId: "register", asset: { name: "Surveyor", description, availableCommands: ["move-to"] } });
  const measurement = { report: "position", measuredAt: new Date().toISOString(), position: { latitude: 35.1, longitude: -81, altitude: 122.5 } };
  await north.request({ type: "report", requestId: "p", reportId: "fix", assetId: "A1", measurement });
  await openMove(openPage);
  await page.getByText("100 m", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("Above ground").count(), 0);
  await page.getByRole("button", { name: "Send" }).click();
  await page.waitForFunction(() => atlas.desk.task("T1"));
  assert.deepEqual(await page.evaluate(() => atlas.desk.task("T1").action.position), { latitude: -35, longitude: 145 });
});
