import test from "node:test";
import assert from "node:assert/strict";
import { button, clickButton, history, map, panel, place, queue, reading, select, visible } from "../../test/integration/parity.js";
import { attach } from "../client.ts";
import { manualResponses, move, screens, stationary } from "./screens.mjs";

for (const link of ["Scout Fieldlink", "North uplink"]) {
  test("Recovery: " + link + " buffers position and failure until restore", async (t) => {
    const { desk, atlas, click, choose, current, wait, capture } = await screens(t, stationary);
    const shared = link === "North uplink";
    const label = shared ? "datalink" : "fieldlink";
    const start = stationary.rovers[0].route[0];
    const offline = { latitude: 35.004, longitude: -81 };
    const after = { latitude: 35.005, longitude: -81 };
    await map(atlas, "Scout");
    await reading(atlas, "Position", place(start));
    await manualResponses(desk);
    await clickButton(button(atlas, "Return home"));
    await click("Confirm queue");
    await queue(atlas, ["T1"]);
    await click("Start");
    await reading(atlas, "Task", "Return home T1");
    await click(link);
    const traffic = desk.locator("#traffic");
    await traffic
      .getByText(/^[1-9]\d* B\/s$/)
      .first()
      .waitFor();
    await click("Cut");
    await traffic
      .getByText(/^[1-9]\d* dropped$/)
      .first()
      .waitFor();
    await reading(atlas, "Contact", "Lost");
    const alarms = atlas.locator('.notices [data-tone="bad"]');
    await visible(alarms, (shared ? "North" : "Scout") + " lost contact");
    if (shared) await visible(alarms, "2 Assets out of reach");
    await atlas.locator(".back").click();
    await select(atlas, "Mule");
    await reading(atlas, "Contact", shared ? "Lost" : "Via North");
    await atlas.locator(".back").click();
    await select(atlas, "Scout");
    await choose("Scout");
    await move(desk, offline);
    await desk.getByLabel("Failure reason").fill("Wheel stuck");
    await click("Fail");
    const failure = "Failed Return home T1. Wheel stuck";
    await visible(desk.locator("#events"), failure);
    const comparison = desk.locator("#comparison");
    await wait(async () => assert.equal(await comparison.getByText("Wheel stuck").count(), 1));
    const frame = await current();
    assert.equal(frame.core.status, "live");
    assert.equal(frame.core.picture.tasks[0].execution.state, "running");
    assert.equal(frame.rovers.find((r) => r.key === "scout").latest.at(-1).state, "failed");
    assert.equal(
      frame.core.picture.assets.find((a) => a.name === "Mule").contact.status,
      shared ? "no" : "yes",
    );
    await reading(atlas, "Position", place(start));
    await reading(atlas, "Task", "Return home T1");
    assert.equal(await history(atlas).getByText(failure).count(), 0);
    await capture(desk, label + "-split");
    await capture(atlas, label + "-lost");
    if (shared) await click(link);
    await click("Restore");
    await visible(alarms.filter({ hasText: "Scout failed Return home T1" }), "Wheel stuck");
    await reading(atlas, "Contact", "Via North");
    await reading(atlas, "Position", place(offline));
    await queue(atlas, []);
    await wait(async () =>
      assert.equal((await current()).core.picture.tasks[0].execution.reason, "Wheel stuck"),
    );
    await choose("Scout");
    await wait(async () => assert.equal(await comparison.getByText("Wheel stuck").count(), 2));
    await move(desk, after);
    await reading(atlas, "Position", place(after));
    await history(atlas).getByText(failure, { exact: true }).click();
    await reading(atlas, "Position", place(offline), true);
    await reading(atlas, "Position", place(after));
    await capture(atlas, label + "-history");
    await clickButton(button(atlas, "Back to live"));
    await atlas.locator(".back").click();
    await select(atlas, "Mule");
    await reading(atlas, "Contact", "Via North");
    await panel(atlas, "Activity");
    await visible(atlas.locator(".event-row"), "Scout failed Return home T1. Wheel stuck");
  });
}

test("Handoffs: Scout and North keep their last receipts after Activity rolls over", async (t) => {
  const { desk, click, current, wait } = await screens(t, stationary);
  const api = attach(desk.url(), "Script");
  const { run } = await current();
  const handoff = desk.locator("#handoff");
  await click("Scout Fieldlink");
  await handoff.filter({ hasText: "Gateway received" }).waitFor();
  await click("Cut");
  await wait(async () => {
    const scout = (await current()).core.picture.assets.find((asset) => asset.name === "Scout");
    assert.equal(scout.contact.status, "no");
  });
  const scout = await handoff.textContent();
  await click("North uplink");
  await click("Cut");
  await wait(async () => assert.equal((await current()).core.picture.gateways[0].contact.status, "no"));
  const north = await handoff.textContent();
  assert.notEqual(north, scout);
  assert.match(north, /Gateway received .*Forwarded/);
  await click("Mule Fieldlink");
  const mule = await handoff.textContent();
  await click("Cut");
  await button(desk, "Restore").waitFor();

  for (let percentage = 100; percentage > 50; percentage--) {
    const receipt = await api.act(run, { kind: "battery", rover: "scout", percentage });
    assert.ok(receipt.applied);
  }
  assert.ok((await current()).recent.every(({ item }) => item.source !== "gateway"));
  await desk.reload();
  await click("Scout Fieldlink");
  const field = await handoff.textContent();
  await click("North uplink");
  assert.deepEqual([field, await handoff.textContent()], [scout, north]);
  await click("Restore");
  await wait(async () => assert.notEqual(await handoff.textContent(), north));
  await click("Mule Fieldlink");
  await wait(async () => assert.notEqual(await handoff.textContent(), mule));
  const { handoffs } = await current();
  assert.deepEqual(handoffs.find(h => h.link.rover === "mule").receipt, handoffs.find(h => h.link.gateway === "north").receipt);
});

test("Profiles: shape Scout in both directions and match a delayed report to Atlas", async (t) => {
  const { desk, atlas, click, choose, current, wait, capture } = await screens(t, stationary);
  await map(atlas, "Scout");
  await click("Scout Fieldlink");
  const preset = desk.getByLabel("Link condition");
  await preset.selectOption("Slow");
  await click("Apply");
  await wait(async () => assert.equal(await desk.locator("#configured").textContent(), "Slow"));
  await desk.getByText("Advanced settings").click();
  const up = { delayMs: 240, jitterMs: 10, lossPercent: 0, rateKbps: 512 };
  const down = { delayMs: 140, jitterMs: 5, lossPercent: 0, rateKbps: 256 };
  for (const [direction, limit] of [
    ["Up", up],
    ["Down", down],
  ]) {
    await desk.getByLabel(direction + " Delay, ms").fill(String(limit.delayMs));
    await desk.getByLabel(direction + " Jitter, ms").fill(String(limit.jitterMs));
    await desk.getByLabel(direction + " Rate, kbit/s").fill(String(limit.rateKbps));
  }
  await click("Apply");
  await wait(async () =>
    assert.deepEqual((await current()).setup.profiles, [
      { link: { kind: "field", rover: "scout" }, up, down },
    ]),
  );
  await choose("Scout");
  const target = { latitude: 35.003, longitude: -81.002 };
  const request = desk.waitForRequest("**/actions");
  await move(desk, target);
  const sent = (await request).timing().startTime;
  await reading(atlas, "Position", place(target));
  const fix = (await current()).recent.find(
    ({ item }) =>
      item.source === "rover" &&
      item.key === "scout" &&
      item.position?.latitude === target.latitude &&
      item.position.longitude === target.longitude,
  );
  assert.ok(fix, "Scout reported the new position");
  const receipt = async () =>
    (await current()).recent.find(
      ({ item }) => item.source === "gateway" && item.reportId === fix.item.reportId,
    )?.item;
  await wait(async () => assert.equal((await receipt())?.gateway, "north"));
  const elapsed = Date.parse((await receipt()).receivedAt) - sent;
  assert.ok(elapsed >= up.delayMs - up.jitterMs, "Position reached North before the configured delay");
  t.diagnostic(
    `Move request to North receipt took ${Math.round(elapsed)} ms including ${up.delayMs} ± ${up.jitterMs} ms of configured delay`,
  );
  await desk.getByLabel("Reports", { exact: true }).check();
  const activity = desk.locator("#events");
  await visible(activity, "Mule");
  await desk.getByLabel("Activity scope").selectOption({ label: "Follow Scout" });
  const events = desk.locator("#events > div").filter({ hasText: fix.item.reportId });
  await visible(events, "Scout");
  await visible(events, "North");
  assert.equal(await activity.getByText("Mule", { exact: true }).count(), 0);
  await click("Scout Fieldlink");
  await desk.locator("#handoff").filter({ hasText: "Gateway received" }).waitFor();
  for (const endpoint of ["North", "Scout"]) {
    await desk
      .locator("#traffic .row")
      .filter({ hasText: "To " + endpoint })
      .getByText(/^[1-9]\d* B\/s$/)
      .waitFor();
  }
  await capture(desk, "rates");
  await preset.selectOption("Clear");
  await click("Apply");
  await wait(async () => assert.equal(await desk.locator("#configured").textContent(), "Clear"));
  await clickButton(button(atlas, "Return home"));
  await visible(history(atlas), "Finished Return home T1");
  await reading(atlas, "Position", place(stationary.rovers[0].route[0]));
});

test("Overlap: clear DataLink loss while Scout stays cut and deliver only uncancelled work", async (t) => {
  const { desk, atlas, click, choose, current, wait } = await screens(t);
  await map(atlas, "Scout");
  await manualResponses(desk);
  await click("North uplink");
  await desk.getByText("Advanced settings").click();
  await desk.getByLabel("Up Loss, %").fill("100");
  await desk.getByLabel("Down Loss, %").fill("100");
  await click("Apply");
  await wait(async () => {
    const profile = (await current()).setup.profiles[0];
    assert.equal(profile.link.gateway, "north");
    assert.equal(profile.up.lossPercent, 100);
    assert.equal(profile.down.lossPercent, 100);
  });
  await desk
    .locator("#traffic")
    .getByText(/^[1-9]\d* dropped$/)
    .first()
    .waitFor();
  await reading(atlas, "Contact", "Lost");
  await clickButton(button(atlas, "Return home"));
  await queue(atlas, ["T1"], []);
  await clickButton(button(atlas, "Cancel"));
  await queue(atlas, []);
  await clickButton(button(atlas, "Return home"));
  await queue(atlas, ["T2"], []);
  await choose("Scout");
  await click("Cut");
  await wait(async () => assert.deepEqual((await current()).cuts, [{ kind: "field", rover: "scout" }]));
  await click("North uplink");
  await desk.getByLabel("Link condition").selectOption("Clear");
  await click("Apply");
  await atlas.locator(".back").click();
  await select(atlas, "Mule");
  await reading(atlas, "Contact", "Via North");
  await atlas.locator(".back").click();
  await select(atlas, "Scout");
  await reading(atlas, "Contact", "Lost");
  await choose("Scout");
  const scout = async () => (await current()).rovers.find((r) => r.key === "scout");
  assert.deepEqual((await scout()).received?.tasks ?? [], []);
  await click("Restore");
  await reading(atlas, "Contact", "Via North");
  await wait(async () =>
    assert.deepEqual(
      (await scout()).received.tasks.map((t) => t.id),
      ["T2"],
    ),
  );
  await click("Confirm queue");
  await queue(atlas, ["T2"]);
  await click("Start");
  await reading(atlas, "Task", "Return home T2");
  await click("Finish");
  await queue(atlas, []);
  assert.deepEqual(
    (await scout()).latest.map((t) => t.taskId),
    ["T2"],
  );
});
