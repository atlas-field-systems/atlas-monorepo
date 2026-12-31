import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  button,
  draft,
  drag,
  history,
  map,
  panel,
  place,
  queue,
  reading,
  select,
  visible,
} from "../../test/integration/parity.js";
import { attach } from "../client.ts";
import { manualResponses, move, screens, stationary } from "./screens.mjs";

test("Setup: find Scout, save a custom Fieldlink and finish work after reload", async (t) => {
  const { desk, atlas, click, current, wait, capture } = await screens(t);
  await map(atlas, "Scout");
  await reading(atlas, "Contact", "Via North");
  await capture(desk, "network");
  const sidebar = desk.locator("aside");
  const initialWidth = (await sidebar.boundingBox()).width;
  const edge = desk.getByRole("separator", { name: "Sidebar width" });
  await edge.press("ArrowRight");
  assert.ok((await sidebar.boundingBox()).width > initialWidth);
  await edge.press("ArrowLeft");
  await desk.keyboard.press("Control+k");
  const search = desk.getByRole("searchbox", { name: "Find" });
  await search.fill("Mule");
  await search.press("Enter");
  await sidebar.getByRole("heading", { name: "Mule" }).waitFor();
  await click("Find");
  await search.fill("Scout");
  await search.press("Enter");
  await sidebar.getByRole("heading", { name: "Scout" }).waitFor();
  await manualResponses(desk);
  await click("Scout Fieldlink");
  await desk.getByText("Advanced settings").click();
  await desk.getByLabel("Up Delay, ms").fill("35");
  await click("Apply");
  await wait(async () => assert.equal((await current()).setup.profiles[0]?.up.delayMs, 35));
  await wait(async () => assert.equal(await desk.locator("#configured").textContent(), "Custom"));
  await capture(desk, "fieldlink");
  await click("Scout controls");
  await button(atlas, "Return home").click();
  await click("Confirm queue");
  await queue(atlas, ["T1"]);
  const first = (await current()).run;
  const download = desk.waitForEvent("download");
  await click("Save setup");
  const path = await (await download).path();
  const setup = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(setup.rovers[0].mode, "manual");
  assert.equal(setup.profiles[0].up.delayMs, 35);
  await desk.locator("#setup").click();
  const opening = desk.waitForEvent("filechooser");
  await click("Load JSON…");
  await (await opening).setFiles(path);
  await wait(async () => assert.notEqual((await current()).run, first));
  await wait(async () => assert.equal((await current()).core.picture.assets.length, 2));
  await desk.getByText("In contact", { exact: true }).first().waitFor();
  assert.deepEqual((await current()).setup, setup);
  await select(atlas, "Scout");
  await reading(atlas, "Contact", "Via North");
  await queue(atlas, []);
  await capture(atlas, "reloaded");
  await button(atlas, "Return home").click();
  await click("Confirm queue");
  await click("Start");
  await reading(atlas, "Task", "Return home T1");
  await click("Finish");
  await wait(async () => assert.equal((await current()).core.picture.tasks[0].execution.state, "done"));
  await queue(atlas, []);
  await visible(history(atlas), "Finished Return home T1");
  await visible(desk.locator("#events"), "Finished Return home T1");
});

test("Roster: people, immediate and staged Assets, and an independent Gateway", async (t) => {
  const { desk, atlas, click, choose, current, wait, capture } = await screens(t);
  await atlas.locator(".home-system h2").click();
  const node = (name) => atlas.locator(".diagram .node").filter({ hasText: name });
  await node("North").waitFor();
  await click("People");
  await desk.getByLabel("Person name").fill("Jordan");
  await click("Join");
  await desk.locator("#participants").getByText("Jordan").waitFor();
  await node("Jordan").waitFor();
  await click("Leave");
  await node("Jordan").waitFor({ state: "hidden" });
  await desk.locator("#participants").getByText("Jordan").waitFor({ state: "hidden" });
  await click("Network");
  const dialog = desk.getByRole("dialog");
  async function add(kind, name, action) {
    await desk.locator("#plus").click();
    await click(kind);
    await dialog.getByLabel("Name", { exact: true }).fill(name);
    if (kind === "Asset") await dialog.getByLabel("Gateway").selectOption("ridge");
    await button(dialog, action).click();
    await dialog.waitFor({ state: "hidden" });
  }
  await add("Gateway", "Ridge", "Add now");
  await node("Ridge").waitFor();
  await add("Asset", "Brook", "Add now");
  await node("Brook").click();
  await reading(atlas, "Contact", "Via Ridge");
  await add("Asset", "Trail", "Stage");
  await choose("Trail");
  await visible(desk.locator("#rover"), "Staged");
  assert.equal(await node("Trail").count(), 0);
  assert.equal((await current()).core.picture.assets.length, 3);
  await click("Connect");
  await node("Trail").click();
  await reading(atlas, "Contact", "Via Ridge");
  const trail = async () => (await current()).core.picture.assets.find((a) => a.name === "Trail");
  const id = (await trail()).id;
  await click("Disconnect");
  await reading(atlas, "Contact", "Lost");
  await wait(async () => assert.equal((await trail()).contact.status, "no"));
  await click("Connect");
  await reading(atlas, "Contact", "Via Ridge");
  assert.equal((await trail()).id, id);
  await click("Ridge uplink");
  await click("Cut");
  await reading(atlas, "Contact", "Lost");
  await node("Brook").click();
  await reading(atlas, "Contact", "Lost");
  await node("Scout").click();
  await reading(atlas, "Contact", "Via North");
  await capture(atlas, "ridge-outage");
  await click("Restore");
  for (const name of ["Brook", "Trail"]) {
    await node(name).click();
    await reading(atlas, "Contact", "Via Ridge");
  }
});

test("Operators: concurrent commands, reorder, pause, resume and cancellation", async (t) => {
  const { desk, atlas, click, current, operator, wait, capture } = await screens(t);
  const other = await operator();
  const pages = [atlas, other];
  await Promise.all(pages.map((page) => map(page, "Scout")));
  await manualResponses(desk);
  const destination = await draft(atlas, "Scout");
  await Promise.all([button(atlas, "Send").click(), button(other, "Return home").click()]);
  const rover = async () => (await current()).rovers.find((r) => r.key === "scout");
  await visible(desk.locator("#rover"), "T1, T2");
  const received = (await rover()).received.tasks;
  const tasks = (await current()).core.picture.tasks;
  assert.equal(new Set(tasks.map((task) => task.attribution.createdBy)).size, 2);
  assert.deepEqual(
    received.map((task) => task.action),
    tasks.map((task) => task.action),
  );
  assert.deepEqual(received.map((task) => task.action.command).sort(), ["move-to", "return-home"]);
  assert.equal(
    place(received.find((task) => task.action.command === "move-to").action.position),
    destination,
  );
  for (const page of pages) await queue(page, ["T1", "T2"], []);
  await click("Confirm queue");
  for (const page of pages) await queue(page, ["T1", "T2"]);
  await drag(other, "T2", "T1");
  await wait(async () => assert.equal(await desk.locator("#order").textContent(), "T2, T1"));
  assert.equal(await desk.locator("#queue").textContent(), "T1, T2");
  for (const page of pages) await queue(page, ["T2", "T1"], []);
  await click("Confirm queue");
  for (const page of pages) await queue(page, ["T2", "T1"]);
  assert.deepEqual((await rover()).queue, ["T2", "T1"]);

  await button(atlas, "Pause").click();
  await reading(other, "Pause", "On");
  await visible(desk.locator("#rover"), "Paused");
  await click("Start");
  await visible(desk, "Rover is paused");
  await reading(atlas, "Task", "None");
  await button(other, "Resume").click();
  await reading(atlas, "Pause", "Off");
  await click("Start");
  const command = received[1].action.command === "move-to" ? "Move" : "Return home";
  for (const page of pages) await reading(page, "Task", command + " T2");
  await capture(desk, "reordered");
  await button(other.locator('[data-task="T2"]'), "Cancel").click();
  await wait(async () =>
    assert.equal((await rover()).latest.find((u) => u.taskId === "T2")?.state, "cancelled"),
  );
  await visible(desk.locator("#events"), "Cancelled " + (command === "Move" ? "Move to" : command) + " T2");
  for (const page of pages) {
    await queue(page, ["T1"]);
    await visible(history(page), "Cancelled " + command + " T2");
  }
  await click("Start");
  await click("Finish");
  for (const page of pages) await queue(page, []);
});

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
    await button(atlas, "Return home").click();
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
    await button(atlas, "Back to live").click();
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

test("Navigation: move in Playground, replace queued work in Atlas and drive home automatically", async (t) => {
  const { desk, atlas, click, current, wait, capture } = await screens(t, stationary);
  await map(atlas, "Scout");
  const home = place(stationary.rovers[0].route[0]);
  await reading(atlas, "Position", home);
  const parked = { latitude: 35.001, longitude: -81.002 };
  await move(desk, parked);
  await reading(atlas, "Position", place(parked));
  const responses = await manualResponses(desk);
  await button(atlas, "Return home").click();
  await click("Confirm queue");
  await queue(atlas, ["T1"]);
  await draft(atlas, "Scout");
  await button(atlas, "Add to queue").click();
  await click("Confirm queue");
  await queue(atlas, ["T1", "T2"]);
  const target = await draft(atlas, "Scout", 730);
  await button(atlas, "Do it now").click();
  await visible(history(atlas), "Cancelled Return home T1");
  await visible(history(atlas), "Cancelled Move T2");
  await queue(atlas, ["T3"], []);
  const scout = async () => (await current()).rovers.find((r) => r.key === "scout");
  await wait(async () =>
    assert.deepEqual(
      (await scout()).received.tasks.map((t) => t.id),
      ["T3"],
    ),
  );
  const order = (await scout()).received.tasks[0];
  assert.equal(order.action.command, "move-to");
  assert.equal(place(order.action.position), target);
  await visible(desk.locator("#comparison"), target);
  await responses.selectOption("auto");
  await visible(history(atlas), "Finished Move T3");
  await reading(atlas, "Position", target);
  await visible(desk.locator("#rover"), target);
  await queue(atlas, []);
  assert.deepEqual((await scout()).position, order.action.position);
  await capture(atlas, "arrived");
  await button(atlas, "Return home").click();
  await visible(history(atlas), "Finished Return home T4");
  await reading(atlas, "Position", home);
  await visible(desk.locator("#rover"), home);
  await queue(atlas, []);
  assert.deepEqual((await scout()).latest.map((t) => [t.taskId, t.state]).sort(), [
    ["T1", "cancelled"],
    ["T2", "cancelled"],
    ["T3", "done"],
    ["T4", "done"],
  ]);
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
  await button(atlas, "Return home").click();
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
  await button(atlas, "Return home").click();
  await queue(atlas, ["T1"], []);
  await button(atlas, "Cancel").click();
  await queue(atlas, []);
  await button(atlas, "Return home").click();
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

test("Runs: Scout cannot finish the previous Run's Task while cut", async (t) => {
  const { desk, atlas, click, current, wait } = await screens(t, stationary);
  const api = attach(desk.url(), "Script");
  await atlas.locator(".home-system h2").click();
  await atlas.locator(".diagram .node").filter({ hasText: "Scout" }).click();
  await manualResponses(desk);
  await button(atlas, "Return home").click();
  await click("Confirm queue");
  await click("Start");
  await reading(atlas, "Task", "Return home T1");
  await click("Cut");
  await button(desk, "Restore").waitFor();
  const first = (await current()).run;
  await atlas.locator(".back").click();
  await button(atlas, "End Run").click();
  await button(atlas.getByRole("alertdialog"), "End Run").click();
  await wait(async () => assert.notEqual((await current()).run, first));
  await reading(atlas, "Unfinished", "No Tasks");
  const { run } = await current();
  const finish = await api.act(run, { kind: "finish", rover: "scout", task: "T1" });
  assert.equal(finish.applied, false);
  await wait(async () => assert.equal((await current()).rovers[1].assignment?.run, run));
  assert.ok(await button(desk, "Finish").isHidden());
  assert.doesNotMatch(await desk.locator("#rover").innerText(), /\bT1\b/);
  await click("Scout Fieldlink");
  assert.equal(await desk.locator("#handoff").textContent(), "");
  assert.ok(!(await current()).recent.some(({ item }) => item.source === "rover" && item.key === "scout"));
  await click("Restore");
  await wait(async () => assert.equal((await current()).rovers[0].assignment?.run, run));
  assert.doesNotMatch(await desk.locator("#events").innerText(), /\bT1\b/);
  assert.deepEqual((await current()).core.picture.tasks, []);
});

test("Runs: end running work in Atlas and switch Playground setups without stale state", async (t) => {
  const { desk, atlas, click, current, wait } = await screens(t);
  await atlas.locator(".home-system h2").click();
  const scout = atlas.locator(".diagram .node").filter({ hasText: "Scout" });
  await scout.click();
  await manualResponses(desk);
  await button(atlas, "Return home").click();
  await click("Confirm queue");
  await click("Start");
  await reading(atlas, "Task", "Return home T1");
  const comparison = desk.locator("#comparison");
  const activity = desk.locator("#events");
  await visible(comparison, "Return home T1");
  await visible(activity, "Started Return home T1");
  const first = (await current()).run;
  await atlas.locator(".back").click();
  await visible(atlas.locator(".work-row"), "Return home T1, running");
  await button(atlas, "End Run").click();
  await button(atlas.getByRole("alertdialog"), "End Run").click();
  await wait(async () => assert.notEqual((await current()).run, first));
  await reading(atlas, "Unfinished", "No Tasks");
  await wait(async () => {
    const frame = await current();
    assert.equal(frame.core.picture.assets.length, 2);
    for (const rover of frame.rovers) {
      assert.equal(rover.assignment?.run, frame.run);
      assert.deepEqual(rover.queue, []);
      assert.deepEqual(rover.latest, []);
    }
  });
  await wait(async () => {
    assert.equal(await comparison.getByText(/\bT1\b/).count(), 0);
    assert.equal(await activity.getByText(/\bT1\b/).count(), 0);
  });
  const fresh = await current();
  assert.ok(fresh.recent.every((entry) => entry.run === fresh.run));
  await desk.locator("#setup").click();
  await click("Empty");
  await scout.waitFor({ state: "hidden" });
  await wait(async () => assert.equal((await current()).setup.rovers.length, 0));
  await desk.locator("#plus").click();
  assert.ok(await button(desk, "Asset").isDisabled());
  await desk.keyboard.press("Escape");
  await desk.locator("#setup").click();
  await click("Two rovers");
  await scout.click();
  await reading(atlas, "Contact", "Via North");
  await visible(desk.locator("#comparison"), "In contact");
  await queue(atlas, []);
});

test("Mule: manual Start drives to the map point and Auto holds the next destination", async (t) => {
  const { desk, atlas, click, choose, current, wait, capture } = await screens(t);
  await choose("Mule");
  await map(atlas, "Mule");
  const responses = await manualResponses(desk);
  const mule = async () => (await current()).rovers.find((asset) => asset.key === "mule");
  const start = (await mule()).position;
  const first = await draft(atlas, "Mule");
  await button(atlas, "Send").click();
  await click("Confirm queue");
  await queue(atlas, ["T1"]);
  assert.deepEqual((await mule()).position, start);
  await click("Start");
  await reading(atlas, "Task", "Move T1");
  await reading(atlas, "Position", first);
  await visible(desk.locator("#rover"), first);
  assert.equal((await mule()).latest[0].state, "running");
  await capture(desk, "mule-arrived");
  await click("Finish");
  await queue(atlas, []);
  await responses.selectOption("auto");
  await wait(async () =>
    assert.equal((await current()).setup.rovers.find((asset) => asset.key === "mule").mode, "auto"),
  );
  const second = await draft(atlas, "Mule", 720);
  assert.notEqual(first, second);
  await button(atlas, "Send").click();
  await visible(history(atlas), "Finished Move T2");
  await reading(atlas, "Position", second);
  const cursor = (await current()).cursor;
  await wait(async () => {
    const later = (await current()).recent.filter(
      ({ seq, item }) => seq > cursor && item.source === "rover" && item.key === "mule" && item.position,
    );
    assert.ok(later.length >= 3);
    for (const { item } of later) assert.equal(place(item.position), second);
  });
  await reading(atlas, "Position", second);
});
