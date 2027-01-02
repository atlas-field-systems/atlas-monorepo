import test from "node:test";
import assert from "node:assert/strict";
import { button, clickButton, draft, drag, history, operatorMaps, place, queue, reading, sendTogether, visible } from "../../test/integration/parity.js";
import { manualResponses, move, screens, stationary } from "./screens.mjs";

test("Operators: concurrent commands, reorder, pause, resume and cancellation", async (t) => {
  const { desk, atlas, click, current, operator, wait, capture } = await screens(t);
  const other = await operator();
  const pages = [atlas, other];
  await operatorMaps(pages, "Scout");
  await manualResponses(desk);
  const destination = await draft(atlas, "Scout");
  await sendTogether(atlas, other);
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

  // A brief loss of Core can disable Pause after Chrome has aimed the pointer.
  const pause = button(atlas, "Pause");
  await pause.evaluate((control) => {
    control.addEventListener("pointermove", () => {
      control.disabled = true;
      window.addEventListener("pointerup", () => setTimeout(() => control.disabled = false), { once: true });
    }, { once: true });
  });
  await clickButton(pause);
  await reading(other, "Pause", "On");
  await visible(desk.locator("#rover"), "Paused");
  await click("Start");
  await visible(desk, "Rover is paused");
  await reading(atlas, "Task", "None");
  await clickButton(button(other, "Resume"));
  await reading(atlas, "Pause", "Off");
  await click("Start");
  const command = received[1].action.command === "move-to" ? "Move" : "Return home";
  for (const page of pages) await reading(page, "Task", command + " T2");
  await capture(desk, "reordered");
  await clickButton(button(other.locator('[data-task="T2"]'), "Cancel"));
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
  await operatorMaps([atlas], "Scout");
  const home = place(stationary.rovers[0].route[0]);
  await reading(atlas, "Position", home);
  const parked = { latitude: 35.001, longitude: -81.002 };
  await move(desk, parked);
  await reading(atlas, "Position", place(parked));
  const responses = await manualResponses(desk);
  await clickButton(button(atlas, "Return home"));
  await click("Confirm queue");
  await queue(atlas, ["T1"]);
  await draft(atlas, "Scout");
  await clickButton(button(atlas, "Add to queue"));
  await click("Confirm queue");
  await queue(atlas, ["T1", "T2"]);
  const target = await draft(atlas, "Scout", 730);
  await clickButton(button(atlas, "Do it now"));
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
  await clickButton(button(atlas, "Return home"));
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
