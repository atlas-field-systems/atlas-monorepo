import test from "node:test";
import assert from "node:assert/strict";
import { button, draft, drag, history, panel, place, queue, reading, select, visible } from "../../test/integration/parity.js";
import { manualResponses, screens } from "./screens.mjs";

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
