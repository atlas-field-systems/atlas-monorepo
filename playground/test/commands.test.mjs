import test from "node:test";
import assert from "node:assert/strict";
import { button, draft, drag, history, map, panel, place, queue, reading, select, visible } from "../../test/integration/parity.js";
import { manualResponses, move, screens, stationary } from "./screens.mjs";

test("Operators: concurrent commands, reorder, pause, resume and cancellation", async (t) => {
  const { desk, atlas, click, current, operator, wait, capture } = await screens(t);
  const other = await operator();
  const pages = [atlas, other];
  for (const page of pages) {
    await page.locator(".home-map a").click();
    await panel(page, "Layers");
    await page.getByLabel("3D terrain").uncheck();
    await page.getByLabel("Relief shading").uncheck();
    await panel(page, "Assets");
    await select(page, "Scout");
  }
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
