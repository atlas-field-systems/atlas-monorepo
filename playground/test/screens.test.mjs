import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  button,
  draft,
  history,
  map,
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
