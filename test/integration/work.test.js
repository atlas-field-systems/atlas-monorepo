import test from "node:test";
import { lab, expect, same } from "./lab.js";
import { browsers, button, draft, history, map, order, parity, queue, reading, visible } from "./parity.js";

test("Two operators share the queue, pause, reorder and recover the missed work", async t => {
  const field = await lab(t);
  const { desk } = field;
  await field.startGateway();
  const first = await field.open();
  const scout = await field.asset("Scout");
  await scout.do("drive", 0);
  const other = await field.open(1);
  const a = first.page, b = other.page;
  await Promise.all([map(a, "Scout"), map(b, "Scout")]);
  await draft(a, "Scout");
  await Promise.all([button(a, "Send").click(), button(b, "Return home").click()]);
  await order(scout, ["T1", "T2"]);
  const tasks = desk.picture().tasks;
  same("both actions", tasks.map(t => t.action.command).sort(), ["move-to", "return-home"]);
  same("distinct operators", new Set(tasks.map(t => t.attribution.createdBy)).size, 2);
  for (const page of [a, b]) await queue(page, ["T1", "T2"], []);
  await scout.do("confirm");
  for (const page of [a, b]) await queue(page, ["T1", "T2"]);
  // One operator drags the second Task above the first. Both see the wanted order before the Asset confirms it.
  const wantedQueue = ["T2", "T1"];
  const row = id => a.locator(`[data-shared="task/${id}"]`);
  const from = await row("T2").boundingBox(), to = await row("T1").boundingBox();
  await a.mouse.move(from.x + 90, from.y + 12);
  await a.mouse.down();
  await a.mouse.move(to.x + 90, to.y + 6, { steps: 8 });
  await a.mouse.up();
  await order(scout, wantedQueue);
  for (const page of [a, b]) {
    await queue(page, wantedQueue, []);
    await visible(page.locator(".queue-head"), "Awaiting Asset");
    await visible(page.locator(".task"), "Still 2nd");
  }
  await scout.do("confirm");
  await expect("confirmed order", () => desk.asset(scout.id).queue.taskIds, wantedQueue);
  for (const page of [a, b]) {
    await queue(page, wantedQueue);
    await history(page).getByText(/queue reordered by Linux PC/i).waitFor();
  }

  await button(a, "Pause").click();
  await expect("pause delivered", () => scout.work.requestedSettings.pause, true);
  await visible(b.locator(".commands"), "Awaiting Asset");
  await scout.do("apply");
  await reading(b, "Pause", "On");
  first.down();
  await a.getByText(/Core lost/).waitFor();
  await expect("offline controls disabled", () => button(a, "Resume").isDisabled(), true);
  await expect("offline cancellation disabled", () => button(a, "Cancel").first().isDisabled(), true);
  await button(b, "Resume").click();
  await expect("resume delivered", () => scout.work.requestedSettings.pause, false);
  await scout.do("apply");
  await reading(b, "Pause", "Off");
  await scout.do("start");
  await reading(b, "Task", (tasks[1].action.command === "move-to" ? "Move" : "Return home") + " T2");
  await button(b, "Cancel").first().click();
  await order(scout, wantedQueue, ["T2"]);
  await visible(b.locator(".task"), "Cancel requested");
  await scout.do("cancel");
  await queue(b, ["T1"]);
  await reading(a, "Pause", "On");
  first.up();
  await a.locator('.bar[data-status="live"]').waitFor();
  await reading(a, "Pause", "Off");
  await queue(a, ["T1"]);
  await history(a).getByText(/Cancelled .* T2/).waitFor();
  await order(scout, ["T1"]);
  await scout.do("late");
  await expect("late queue logged", () => field.log.some(e => e.reportId === scout.record.findLast(r => r.queue).reportId), true);
  await queue(a, []);
  await queue(b, []);
  same("no replay", desk.picture().tasks.map(t => [t.id, t.execution.state]), [["T1", "done"], ["T2", "cancelled"]]);
  const events = await desk.activity();
  same("late reports in event order", events.filter(e => e.update?.taskId === "T1").map(e => e.update.state), ["running", "done"]);
  await browsers(desk, first, other);
  await field.restartCore();
  await browsers(desk, first, other);
  same("late queue stayed empty", desk.asset(scout.id).queue.taskIds, []);
});

test("A cancellation reaches Core after another operator or the rover got there first", async t => {
  const field = await lab(t);
  await field.startGateway();
  const slow = await field.open();
  const scout = await field.asset("Scout");
  const fast = await field.open(1);
  await Promise.all([map(slow.page, "Scout"), map(fast.page, "Scout")]);
  for (const [task, reason] of [
    ["T1", "Someone has already requested cancellation."],
    ["T2", "Choose a Task that is still in progress or waiting."],
  ]) {
    await button(fast.page, "Return home").click();
    await order(scout, [task]);
    await scout.do("confirm");
    await queue(slow.page, [task]);
    await scout.do("start");
    await reading(slow.page, "Task", "Return home " + task);
    // Hold the click in transit while the other participant acts.
    slow.hold();
    await button(slow.page, "Cancel").click();
    if (task === "T1") {
      await button(fast.page, "Cancel").click();
      await order(scout, [task], [task]);
    } else {
      await scout.do("finish");
      await queue(fast.page, []);
    }
    slow.release();
    await visible(slow.page.getByRole("status"), reason);
    if (task === "T1") await scout.do("cancel");
    await queue(slow.page, []);
  }
  same("one cancellation and one completion", field.desk.picture().tasks.map(t => t.execution.state), ["cancelled", "done"]);
  await parity(field, scout);
});

test("Unresolved work stays off both queues but remains on System through a restart", async t => {
  const field = await lab(t);
  const { desk } = field;
  await field.startGateway();
  const first = await field.open();
  const scout = await field.asset("Scout");
  const { page } = first;
  await map(page, "Scout");
  const send = () => button(page, "Return home").click();
  await send();
  await send();
  await order(scout, ["T1", "T2"]);
  await scout.do("confirm");
  await queue(page, ["T1", "T2"]);
  await scout.do("displace");
  await expect("unresolved first Task", () => desk.task("T1").execution.state, "running");
  await queue(page, []);
  await reading(page, "Task", "None");
  await parity(field, scout);
  const late = await field.open(1);
  await late.page.locator(".home-system h2").click();
  const row = late.page.locator(".work-row");
  await visible(row, "Return home T1, running");
  await scout.receipt();
  await scout.do("disconnect");
  await reading(page, "Contact", "Lost");
  await button(row, "Cancel").click();
  await visible(row, "Cancelling");
  await field.restartCore();
  same("stale pending outcome", desk.asset(scout.id).staleWork, { queues: true, taskIds: ["T1"] });
  await browsers(desk, first, late);
  await scout.do("reconnect");
  await order(scout, [], ["T1"]);
  await scout.do("cancel");
  await reading(late.page, "Unfinished", "No Tasks");
  await send();
  await order(scout, ["T3"]);
  const created = desk.task("T3").attribution.createdAt;
  await scout.do("early", created);
  await history(page).getByText("Finished Return home T3").waitFor();
  await queue(page, []);
  const atCreation = await desk.stateAt(scout.id, created);
  same("skewed clock", atCreation.tasks.find(t => t.id === "T3").execution.state, "done");
  await parity(field, scout);
  await browsers(desk, first, late);
});

test("Double-clicking Send and Return home submits each command once", async t => {
  const field = await lab(t);
  await field.startGateway();
  const scout = await field.asset("Scout");
  await scout.do("drive", 0);
  const operator = await field.open();
  const { page } = operator;
  await map(page, "Scout");
  await draft(page, "Scout");
  operator.hold();
  await button(page, "Send").dblclick();
  await button(page, "Return home").dblclick();
  await button(page, "Pause").click();
  operator.release();
  await expect("all requests reached Scout", () => scout.work.requestedSettings.pause, true);
  same("commands at Core", field.desk.picture().tasks.map(t => t.action.command), ["move-to", "return-home"]);
  await order(scout, ["T1", "T2"]);
});

test("An unanswered Move warns the operator and is never replayed", async t => {
  const field = await lab(t);
  await field.startGateway();
  const scout = await field.asset("Scout");
  await scout.do("drive", 0);
  const operator = await field.open();
  const { page } = operator;
  await map(page, "Scout");
  await draft(page, "Scout");
  operator.hold();
  await button(page, "Send").click();
  operator.down();
  await page.getByText(/Core lost/).waitFor();
  const notice = page.getByRole("status");
  await visible(notice, "Core did not answer");
  await visible(notice, "Check Scout’s work before sending again.");
  operator.up();
  await page.locator('.bar[data-status="live"]').waitFor();
  same("draft closed", await page.locator(".send").count(), 0);
  await button(page, "Return home").click();
  await order(scout, ["T1"]);
  same("no replay", field.desk.task("T1").action.command, "return-home");
});

test("A late start belongs below completion in History without a new start notice", async t => {
  const field = await lab(t);
  await field.startGateway();
  const scout = await field.asset("Scout");
  const { page } = await field.open();
  await map(page, "Scout");
  await button(page, "Return home").click();
  await order(scout, ["T1"]);
  await scout.do("confirm");
  await queue(page, ["T1"]);
  const eventTime = field.desk.task("T1").execution.eventTime;
  await scout.do("finish");
  const notices = page.getByRole("status");
  await visible(notices, "Scout finished");
  await scout.do("lateStart", { taskId: "T1", eventTime });
  await visible(history(page), "Started Return home T1");
  const lines = history(page).locator(".event-row span").filter({ hasText: /^(Started|Finished)/ });
  same("late start", [await notices.getByText("Scout started").count(), await lines.allTextContents()],
    [0, ["Finished Return home T1", "Started Return home T1"]]);
});
