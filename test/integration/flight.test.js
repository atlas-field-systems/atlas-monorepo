import { scenario } from "../../simulator/evidence.js";
import { expect, lab, same } from "../../simulator/lab.js";
import { browsers, button, clickButton, draft, history, map, order, panel, parity, place, queue, reading, tab, visible } from "./parity.js";

const test = scenario("flight");
test("Fly, refuse a high move, replace the queue, return and land", async t => {
  const field = await lab(t);
  const { desk } = field;
  await field.startGateway();
  const first = await field.open();
  const { page } = first;
  const pilot = await field.asset("Pilot");
  const id = pilot.id;
  await pilot.do("position");
  await pilot.do("battery", 78);
  await map(page, "Pilot");
  await reading(page, "Altitude", "100 m");
  await reading(page, "Battery", "78%");
  const send = name => clickButton(button(page, name));
  const state = (task, wanted) => expect(task, () => desk.task(task)?.execution.state, wanted);
  async function run(task) {
    await order(pilot, [task]);
    await pilot.do("confirm");
    await queue(page, [task]);
    await pilot.do("start");
    await state(task, "running");
    await pilot.do("finish");
    await state(task, "done");
    await queue(page, []);
  }
  await send("Take off");
  await run("T1");
  await reading(page, "Altitude", "160 m");

  const reason = "Too high. The limit is 250 m above sea level.";
  async function refuse(action) {
    // Finishing a Task can empty the displayed queue before Pilot's queue report arrives.
    await expect("Core has Pilot's latest queue", () => desk.asset(id).queue, pilot.record.findLast(e => e.queue).queue);
    const before = desk.picture();
    await draft(page, "Pilot");
    const height = page.getByLabel("Above ground");
    await height.fill("1..5");
    await expect("invalid height stays local", () => button(page, action).isDisabled(), true);
    await height.fill("151");
    await send(action);
    await visible(page.locator(".send"), reason);
    await visible(history(page), "Command refused. " + reason);
    await clickButton(button(page.locator(".send"), "Cancel"));
    same("refusal left Tasks untouched", desk.picture().tasks, before.tasks);
    same("refusal left queues untouched", desk.asset(id), before.assets[0]);
  }
  await refuse("Send");
  const target = await draft(page, "Pilot");
  await page.getByLabel("Above ground").fill("50");
  await send("Send");
  await order(pilot, ["T2"]);
  const { position } = pilot.work.tasks[0].action;
  same("map destination to Pilot", [place(position), position.altitude], [target, 150]);
  await run("T2");
  await reading(page, "Position", target);
  await reading(page, "Above ground", "50 m");

  await send("Return home");
  await order(pilot, ["T3"]);
  await pilot.do("confirm");
  await pilot.do("start");
  await state("T3", "running");
  await queue(page, ["T3"]);
  await draft(page, "Pilot", 720);
  same("no distance or bearing from an unknown home", await page.locator(".send dt").filter({ hasText: /Distance|From last stop/ }).count(), 0);
  await send("Add to queue");
  await order(pilot, ["T3", "T4"]);
  await pilot.do("confirm");
  await queue(page, ["T3", "T4"]);
  same("neither leg through home has a known distance", await page.locator(".task b + span").allTextContents(), ["", ""]);
  await refuse("Do it now");
  const late = await field.open(1);
  await map(late.page, "Pilot");
  await queue(late.page, ["T3", "T4"]);
  await browsers(desk, first, late);
  await parity(field, pilot);
  await draft(page, "Pilot", 910);
  await visible(page.locator(".send"), "From last stop");
  await send("Do it now");
  await order(pilot, ["T3", "T4", "T5"], ["T3", "T4"]);
  await queue(late.page, ["T3", "T4", "T5"], ["T3", "T4"]);
  await expect("replacement awaiting both outcomes", () => late.page.locator(".task").getByText("Cancel requested").count(), 2);
  await pilot.do("cancel");
  await state("T3", "cancelled");
  await state("T4", "cancelled");
  await run("T5");
  await send("Return home");
  await run("T6");
  await reading(late.page, "Position", "35.90000, -81.88000");
  await send("Land");
  await clickButton(button(page.getByRole("alertdialog"), "Cancel"));
  await send("Land");
  await clickButton(button(page.getByRole("alertdialog"), "Land"));
  await run("T7");
  await reading(late.page, "Altitude", "100 m");
  await expect("landed availability", () => desk.asset(id).availability, ["takeoff"]);
  await visible(history(late.page), "Finished Land T7");

  async function refusals() {
    const work = (await desk.workHistory(id)).filter(d => d.type === "refused");
    const events = (await desk.activity()).filter(e => e.type === "commandRefused");
    same("both refused heights", work.map(d => [d.reason, d.action.position.altitude]), [[reason, 251], [reason, 251]]);
    same("refused activity", events.map(e => e.reason), [reason, reason]);
  }
  await refusals();
  await field.restartCore();
  await parity(field, pilot);
  await browsers(desk, first, late);
  await refusals();
  await panel(page, "Activity");
  await page.getByRole("searchbox").fill("command refused");
  await expect("both refusals in Activity", () => page.locator(".pane:not([inert]) .event-row").filter({ hasText: reason }).count(), 2);
});

test("Altitude history remains when the current Position omits altitude", async t => {
  const field = await lab(t);
  await field.startGateway();
  const pilot = await field.asset("Pilot");
  const { page } = await field.open();
  await pilot.do("position");
  await map(page, "Pilot");
  await reading(page, "Altitude", "100 m");
  await pilot.do("position", { latitude: 35.901, longitude: -81.88, altitude: 160 });
  await page.getByTitle("Open full screen").click();
  const lane = page.locator(".lane-name").filter({ hasText: "Altitude" });
  await visible(lane, "160 m");
  await visible(lane, "60 m above ground");
  await pilot.do("position", { latitude: 35.902, longitude: -81.88 });
  await reading(page, "Position", "35.90200, -81.88000");
  same("only the label remains", await lane.textContent(), "Altitude");
  await reading(page, "Highest", "160 m");
  same("altitude line remains", await page.locator(".lanes-frame g:has(> .land) .speed").count(), 1);
});

test("Missing terrain keeps Positions live and prevents sending an airborne Move", async t => {
  const field = await lab(t);
  await field.startGateway();
  const { page } = await field.open();
  await page.route("**/maps/terrain/**", route => route.fulfill({ status: 503 }));
  await page.route("**/maps/height?*", route => route.fulfill({ status: 503 }));
  const pilot = await field.asset("Pilot");
  await pilot.do("position");
  const missing = page.waitForResponse(r => r.url().includes("/maps/terrain/12/") && r.status() === 503);
  await tab(page, "Pilot").click();
  await missing;
  await pilot.do("position", { latitude: 35.901, longitude: -81.88, altitude: 150 });
  await reading(page, "Position", "35.90100, -81.88000");
  await page.getByTitle("Open on the map screen").click();
  await draft(page, "Pilot");
  await visible(page.locator(".send"), "Unavailable");
  same("no height, no Move", await button(page, "Send").isDisabled(), true);
  await pilot.do("position", { latitude: 35.902, longitude: -81.88 });
  await reading(page, "Position", "35.90200, -81.88000");
  same("missing altitude does not bypass the terrain check", await button(page, "Send").isDisabled(), true);
});
