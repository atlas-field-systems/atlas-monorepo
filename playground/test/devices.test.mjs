import assert from "node:assert/strict";
import test from "node:test";
import {
  button,
  draft,
  history,
  map,
  panel,
  place,
  queue,
  reading,
  select,
  visible,
} from "../../test/integration/parity.js";
import { screens } from "./screens.mjs";

async function addDevice({ desk, click, choose, current, wait }, name, type) {
  await desk.locator("#plus").click();
  await click("Asset");
  const form = desk.getByRole("dialog");
  await form.getByLabel("Name", { exact: true }).fill(name);
  await form.getByLabel("Asset type").selectOption(type);
  await form.getByLabel("Latitude").fill("35.9");
  await form.getByLabel("Longitude").fill("-81.88");
  await button(form, "Add now").click();
  await form.waitFor({ state: "hidden" });
  await choose(name);
  const local = async () => (await current()).rovers.find((r) => r.key === name.toLowerCase());
  const core = async () => (await current()).core.picture.assets.find((a) => a.name === name);
  await wait(async () => assert.equal((await core())?.contact.status, "yes"));
  assert.equal((await local()).assignment.assetId, (await core()).id);
  assert.equal((await core()).description.type, type);
  return { local, core };
}

test("Flight: take off, refuse a high Move, fly to the chosen altitude, return and land", async (t) => {
  const app = await screens(t);
  const { desk, atlas, click, current, wait, capture } = app;
  const { local, core } = await addDevice(app, "Pilot", "quadcopter");
  await click("Report battery");
  await map(atlas, "Pilot");
  await reading(atlas, "Battery", "78%");
  await reading(atlas, "Altitude", "100 m");
  await button(atlas, "Take off").click();
  await visible(history(atlas), "Finished Take off T1");
  await reading(atlas, "Altitude", "160 m");
  assert.equal((await local()).airborne, true);
  assert.equal((await local()).position.altitude, 160);
  await draft(atlas, "Pilot");
  await atlas.getByLabel("Above ground").fill("151");
  await button(atlas, "Send").click();
  await visible(atlas.locator(".send"), "Too high. The limit is 250 m above sea level.");
  assert.equal((await current()).core.picture.tasks.length, 1);
  assert.deepEqual((await local()).queue, []);
  await button(atlas.locator(".send"), "Cancel").click();

  const target = await draft(atlas, "Pilot");
  await atlas.getByLabel("Above ground").fill("50");
  await button(atlas, "Send").click();
  await visible(history(atlas), "Finished Move T2");
  await reading(atlas, "Position", target);
  await reading(atlas, "Above ground", "50 m");
  const position = (await local()).position;
  assert.equal(place(position), target);
  assert.equal(position.altitude, 150);
  assert.deepEqual((await current()).core.picture.tasks[1].action.position, position);
  await wait(async () => assert.equal(await desk.locator("#comparison").getByText("150 m").count(), 2));
  await capture(atlas, "flight");
  await button(atlas, "Return home").click();
  await visible(history(atlas), "Finished Return home T3");
  await reading(atlas, "Position", "35.90000, -81.88000");
  await reading(atlas, "Altitude", "150 m");
  await button(atlas, "Land").click();
  await button(atlas.getByRole("alertdialog"), "Land").click();
  await visible(history(atlas), "Finished Land T4");
  await reading(atlas, "Altitude", "100 m");
  assert.equal((await local()).airborne, false);
  assert.deepEqual((await core()).availability, ["takeoff"]);
});

test("Sensors: camera footprint, offline battery and repeated radar observations", async (t) => {
  const app = await screens(t);
  const { desk, atlas, click, current, wait, capture } = app;
  const { local, core } = await addDevice(app, "Lens", "sensor");
  await map(atlas, "Lens");
  assert.equal(await atlas.locator(".commands button").count(), 0);
  assert.equal(await desk.getByLabel("Task responses", { exact: true }).isVisible(), false);
  await desk.getByLabel("Elevation, °").fill("12");
  await click("Set camera");
  await reading(atlas, "Camera", "090°, 12° up");
  await desk.getByLabel("Elevation, °").fill("-45");
  await click("Set camera");
  await reading(atlas, "Camera", "090°, 45° down");
  await click("Spot beacon");
  const observations = async () => (await current()).core.picture.observations ?? [];
  await wait(async () => assert.equal((await observations())[0]?.region?.outline?.coordinates[0].length, 15));
  await click("Cut");
  await reading(atlas, "Contact", "Lost");
  await desk.getByLabel("Battery, %").fill("12");
  await click("Report battery");
  await desk.getByLabel("Confidence, %").fill("52");
  await click("Track aircraft");
  await wait(async () => assert.ok((await local()).radarThread));
  assert.equal((await local()).battery, 12);
  assert.equal((await observations()).length, 1);
  assert.ok(!(await core()).reports.some((r) => r.report === "battery"));
  await capture(desk, "sensor-offline");
  await click("Restore");
  await reading(atlas, "Battery", "12%");
  await wait(async () => assert.equal((await observations()).length, 2));
  await desk.getByLabel("Confidence, %").fill("81");
  await click("Track aircraft");
  await panel(atlas, "Observations");
  await select(atlas, "Beacon");
  await reading(atlas, "Meets ground", "101 m away");
  await reading(atlas, "Ground area", "376 m²");
  await atlas.locator(".back").click();
  await select(atlas, "aircraft");
  await reading(atlas, "Reports", "2");
  await reading(atlas, "Confidence", "81%");
  await reading(atlas, "Speed", "5.0 m/s");
  const reports = await observations();
  assert.equal(reports.length, 2);
  const radar = reports.find((r) => r.measurement.sensor === "radar").measurement;
  assert.equal(radar.sourceId, (await core()).id);
  assert.equal(radar.thread, (await local()).radarThread);
  assert.equal(radar.confidence, 0.81);
  await capture(atlas, "radar");
});

test("Plugin: Atlas grants and revokes Patrol control, only allowed work reaches Mule", async (t) => {
  const { desk, atlas, click, choose, current, wait, capture } = await screens(t);
  await choose("Mule");
  await desk.getByLabel("Task responses", { exact: true }).selectOption("manual");
  await button(desk, "Confirm queue").waitFor();
  await click("People");
  await click("Connect Patrol");
  await desk.getByLabel("Patrol Asset").selectOption("mule");
  await atlas.locator(".home-system h2").click();
  const node = atlas.locator(".diagram .node").filter({ hasText: "Patrol" });
  await node.click();
  const permission = atlas.getByRole("checkbox", { name: "May command Assets" });
  const mule = async () => (await current()).rovers.find((r) => r.key === "mule");
  for (const allowed of [false, true, false]) {
    if ((await permission.isChecked()) !== allowed) await permission.click();
    await visible(desk.locator("#access"), allowed ? "May command Assets" : "Read only");
    assert.equal((await current()).patrol.allowed, allowed);
    const cursor = (await current()).cursor;
    await click("Return home");
    await wait(async () => {
      const recall = (await current()).recent.find(
        ({ seq, item }) => seq > cursor && item.source === "control" && item.action.kind === "recall",
      );
      assert.equal(recall?.item.receipt.applied, allowed);
      if (!allowed) assert.equal(recall.item.receipt.reason, "This Plugin needs permission to control Assets.");
    });
    if (allowed) {
      await wait(async () =>
        assert.deepEqual(
          (await mule()).received.tasks.map((t) => t.id),
          ["T1"],
        ),
      );
      const frame = await current();
      assert.equal(frame.core.picture.tasks[0].attribution.createdBy, frame.patrol.id);
      await capture(desk, "patrol");
    }
  }
  assert.equal((await current()).core.picture.tasks.length, 1);
  assert.equal((await mule()).received.tasks[0].action.command, "return-home");
  await click("Disconnect Patrol");
  await visible(node, "Lost");
  assert.equal((await current()).patrol, undefined);
  await atlas.locator(".diagram .node").filter({ hasText: "Mule" }).click();
  await queue(atlas, ["T1"], []);
  await click("Network");
  await click("Confirm queue");
  await queue(atlas, ["T1"]);
});
