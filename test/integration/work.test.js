import { scenario } from "../../simulator/evidence.js";
import { lab, expect, same } from "../../simulator/lab.js";
import { browsers, button, clickButton, draft, drag, history, map, operatorMaps, order, panel, parity, queue, reading, select, sendTogether, visible } from "./parity.js";

const test = scenario("work");
const outage = page => page.locator(".notices > div").filter({ hasText: "Core back after" });
const missed = page => page.locator(".pane:first-child .event-row span").allTextContents();
/** What the notice says, without how long Core was gone. */
const says = async page => (await outage(page).locator("button").first().innerText()).replace(/\s+/g, " ").replace(/^Core back after \d+ s /, "");

test("Two operators share the queue, pause, reorder and recover the missed work", async t => {
  const field = await lab(t);
  const { desk } = field;
  await field.startGateway();
  const first = await field.open();
  const scout = await field.asset("Scout");
  await scout.do("drive", 0);
  const other = await field.open(1);
  const a = first.page, b = other.page;
  await operatorMaps([a, b], "Scout");
  await draft(a, "Scout");
  await sendTogether(a, b);
  await order(scout, ["T1", "T2"]);
  const tasks = desk.picture().tasks;
  same("both actions", tasks.map(t => t.action.command).sort(), ["move-to", "return-home"]);
  same("distinct operators", new Set(tasks.map(t => t.attribution.createdBy)).size, 2);
  for (const page of [a, b]) await queue(page, ["T1", "T2"], []);
  await scout.do("confirm");
  for (const page of [a, b]) await queue(page, ["T1", "T2"]);
  // One operator drags the second Task above the first. Both see the wanted order before the Asset confirms it.
  const wantedQueue = ["T2", "T1"];
  await drag(a, "T2", "T1");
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

  await clickButton(button(a, "Pause"));
  await expect("pause delivered", () => scout.work.requestedSettings.pause, true);
  await visible(b.locator(".commands"), "Awaiting Asset");
  await draft(b, "Scout");
  const editor = b.locator(".send");
  await visible(editor, "Replace queue cancels 2 Tasks. Pause requested.");
  await reading(b, "Pause", "Not reported");
  await scout.do("apply");
  await reading(b, "Pause", "On");
  await visible(editor, "Replace queue cancels 2 Tasks. Scout is paused.");
  // A slow machine that froze this page has left a notice of its own.
  while (await outage(a).count()) await outage(a).getByTitle("Dismiss").first().click();
  first.down();
  await a.getByText(/Core lost/).waitFor();
  await expect("offline controls disabled", () => button(a, "Resume").isDisabled(), true);
  await expect("offline cancellation disabled", () => button(a, "Cancel").first().isDisabled(), true);
  await clickButton(button(b, "Resume"));
  await expect("resume delivered", () => scout.work.requestedSettings.pause, false);
  await visible(editor, "Replace queue cancels 2 Tasks. Resume requested.");
  await reading(b, "Pause", "On");
  await scout.do("apply");
  await reading(b, "Pause", "Off");
  await visible(editor, "Do it now cancels 2 Tasks.");
  await clickButton(button(editor, "Cancel"));
  await scout.do("start");
  await reading(b, "Task", (tasks[1].action.command === "move-to" ? "Move" : "Return home") + " T2");
  await clickButton(button(b, "Cancel").first());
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
  // Everything since then is on the page already. The notice still opens only what the outage hid.
  same("quiet notice", [await says(a), await outage(a).getAttribute("data-tone")], ["5 missed", null]);
  await outage(a).locator("button").first().click();
  const what = (tasks[1].action.command === "move-to" ? "Move" : "Return home") + " T2";
  await expect("exactly what was missed", () => missed(a), ["Scout cancelled " + what, `Cancel sent to Scout for ${what} by Linux PC`,
    "Scout started " + what, "Scout resumed", "Resume requested for Scout by Linux PC"]);
  same("notice dealt with", await outage(a).count(), 0);
  await clickButton(button(a, "Show all"));
  await expect("the rest is back", async () => (await missed(a)).at(-1), "Run started");
  same("no replay", desk.picture().tasks.map(t => [t.id, t.execution.state]), [["T1", "done"], ["T2", "cancelled"]]);
  const events = await desk.activity();
  same("late reports in event order", events.filter(e => e.update?.taskId === "T1").map(e => e.update.state), ["running", "done"]);
  await browsers(desk, first, other);
  await field.restartCore();
  await browsers(desk, first, other);
  same("late queue stayed empty", desk.asset(scout.id).queue.taskIds, []);
});

test("A queue change under the pointer keeps Send on Add to queue", async t => {
  const field = await lab(t);
  await field.startGateway();
  const { page: move } = await field.open();
  const scout = await field.asset("Scout");
  await scout.do("drive", 0);
  const { page: home } = await field.open(1);
  await operatorMaps([move, home], "Scout");
  await draft(move, "Scout");
  const box = await button(move, "Send").boundingBox();
  const cancel = button(move.locator(".send"), "Cancel");
  const cancelBox = await cancel.boundingBox();
  // The top right of Send used to become Do it now, cancelling the other operator's Task.
  await move.mouse.move(box.x + box.width * 0.85, box.y + 6);
  await clickButton(button(home, "Return home"));
  await button(move, "Add to queue").waitFor();
  same("Cancel stays in place", await cancel.boundingBox(), cancelBox);
  await move.mouse.down();
  await move.mouse.up();
  await order(scout, ["T1", "T2"]);
  same("both commands", scout.work.tasks.map(t => t.action.command), ["return-home", "move-to"]);
  same("no cancellation", scout.work.cancellations, []);
});

test("A Move after Return home waits for a Position at or after arrival", async t => {
  const field = await lab(t);
  await field.startGateway();
  const scout = await field.asset("Scout");
  await scout.do("drive", 0);
  const { page } = await field.open();
  await map(page, "Scout");
  await clickButton(button(page, "Return home"));
  await order(scout, ["T1"]);
  await scout.do("late");
  await visible(history(page), "Finished Return home T1");
  await expect("completion at Core", () => field.desk.task("T1")?.execution.state, "done");
  const arrival = field.desk.task("T1").execution.eventTime;
  same("Core's earliest route Position", field.desk.asset(scout.id).routeOriginSince, arrival);
  await clickButton(button(page, "Move"));
  await draft(page, "Scout");
  const editor = page.locator(".send");
  same("old Position cannot supply a distance", await editor.getByText("Unknown", { exact: true }).isVisible(), true);
  await scout.do("positionAt", arrival);
  await visible(editor, "Distance");
  await clickButton(button(editor, "Cancel"));
  same("Cancel clears Move", await page.locator(".hint").count(), 0);
  const canvas = page.locator("canvas.maplibregl-canvas");
  const position = { x: 720, y: 260 };
  await canvas.click({ position });
  same("a plain click stays out of Move", await editor.count(), 0);
  await select(page, "Scout");
  await canvas.click({ button: "right", position });
  await page.getByRole("menuitem", { name: "Measure from here" }).click();
  await clickButton(button(page, "Move"));
  same("Move ended measurement", await page.locator(".hint").allTextContents(), ["Click where Scout should go. Esc cancels."]);
});

test("Live and newly joined operators see the same completed and cancelled Tasks", async t => {
  const field = await lab(t);
  await field.startGateway();
  const { desk } = field;
  const scout = await field.asset("Scout");
  await scout.do("drive", 0);
  const live = await field.open();
  await map(live.page, "Scout");
  await live.page.getByTitle("Open full screen").click();
  const home = { type: "command", assetId: scout.id, action: { command: "return-home" } };
  await desk.request({ ...home, requestId: "first" });
  await order(scout, ["T1"]);
  await scout.do("confirm");
  await scout.do("finish");
  await expect("Core accepted completion", () => desk.task("T1")?.execution.state, "done");
  await reading(live.page, "Tasks", "1 finished");
  const done = Date.parse(desk.task("T1").execution.eventTime);
  await scout.do("lateFailure", { taskId: "T1", eventTime: new Date(done - 1).toISOString() });
  await expect("both reports recorded", async () => (await desk.activity()).flatMap(e => e.update?.state ?? []), ["failed", "done"]);

  await field.disconnect();
  await expect("Gateway offline", () => desk.asset(scout.id).contact.status, "no");
  await desk.request({ ...home, requestId: "second" });
  await desk.request({ ...home, requestId: "replacement", doItNow: true });
  same("Core outcomes", desk.picture().tasks.map(t => t.execution.state), ["done", "cancelled", "pending"]);
  const fresh = await field.open(1);
  await map(fresh.page, "Scout");
  await fresh.page.getByTitle("Open full screen").click();
  await browsers(desk, live, fresh);
  for (const { page } of [live, fresh]) await reading(page, "Tasks", "1 finished, 1 cancelled");
});

test("The outage notice turns red for what failed and is still wrong", async t => {
  const field = await lab(t);
  const { desk } = field;
  await field.startGateway();
  const [scout, mule, pilot] = await Promise.all(["Scout", "Mule", "Pilot"].map(field.asset));
  const screen = await field.open();
  const { page } = screen;
  await map(page, "Scout");
  await clickButton(button(page, "Return home"));
  await order(scout, ["T1"]);
  await scout.do("confirm");
  await queue(page, ["T1"]);
  const contact = (record, status) => expect("contact " + status, () => record()?.contact.status, status);
  const alarm = page.getByRole("alert");
  async function during(happens, onReturn) {
    screen.down();
    await page.getByText(/Core lost/).waitFor();
    await happens?.();
    const from = screen.frames.length;
    screen.up();
    await expect("Chrome rejoined", () => screen.frames.slice(from).some(f => f.type === "snapshot"), true);
    onReturn?.();
    await outage(page).waitFor();
  }
  const dismiss = () => outage(page).getByTitle("Dismiss").click();

  await during(async () => {
    await scout.do("start");
    await scout.do("fail", "Wheel stuck");
    await Promise.all([mule, pilot].map(asset => asset.do("disconnect")));
    await Promise.all([mule, pilot].map(asset => contact(() => desk.asset(asset.id), "no")));
    await pilot.do("reconnect");
    await contact(() => desk.asset(pilot.id), "yes");
    await expect("failure at Core", () => desk.task("T1").execution.state, "failed");
  });
  same("one failed, one still lost, one back", await says(page), "5 missed 2 failed Scout failed Return home T1 Wheel stuck Mule lost contact");
  same("alarm", [await alarm.count(), await page.title()], [1, "2 failed · Map · Atlas"]);
  await page.getByTitle("Home").click();
  await expect("still in the title", () => page.title(), "2 failed · Atlas");
  await alarm.locator("button").first().click();
  await expect("missed", async () => (await missed(page)).sort(), ["Mule lost contact", "Pilot in contact", "Pilot lost contact",
    "Scout failed Return home T1. Wheel stuck", "Scout started Return home T1"].sort());

  // Mule was out of contact before this one, so that is no news.
  await during();
  same("nothing new", [await says(page), await alarm.count()], ["Nothing missed", 0]);
  await dismiss();

  await mule.do("reconnect");
  await contact(() => desk.asset(mule.id), "yes");
  const north = () => desk.picture().gateways[0];
  await during(async () => {
    await field.disconnect();
    await contact(north, "no");
  });
  same("lost Gateway", (await says(page)).replace(/^\d+ missed /, ""), "1 failed North lost contact 3 Assets out of reach");
  await dismiss();
  await field.reconnect();
  await contact(north, "yes");

  // This time it returns right behind Core.
  await during(async () => {
    await field.disconnect();
    await contact(north, "no");
  }, field.reconnect);
  same("Gateway came back", await alarm.count(), 0);
  await dismiss();
  await Promise.all([scout, mule, pilot].map(asset => contact(() => desk.asset(asset.id), "yes")));
  // Restarting Core drops every Gateway and Asset too, but they all return.
  await field.restartCore();
  await outage(page).waitFor();
  await Promise.all([scout, mule, pilot].map(asset => contact(() => desk.asset(asset.id), "yes")));
  await outage(page).locator("button").first().click();
  await expect("the restart itself", async () => (await missed(page)).includes("Core restarted"), true);
  same("no alarm for a restart", [await alarm.count(), await page.title()], [0, "Map · Atlas"]);

  // North is lost again, so the page waits a moment before it judges. A new Run starts first.
  screen.down();
  await page.getByText(/Core lost/).waitFor();
  await field.disconnect();
  await contact(north, "no");
  screen.up();
  await page.locator('.bar[data-status="live"]').waitFor();
  await desk.request({ type: "endRun", run: desk.run, requestId: "end" });
  await page.getByText("A new Run started").waitFor();
  await page.waitForTimeout(4000);
  same("nothing from the old Run", await outage(page).count(), 0);
});

test("Each outage opens exactly its own events", async t => {
  const field = await lab(t);
  const { desk } = field;
  await field.startGateway();
  const scout = await field.asset("Scout");
  const screen = await field.open();
  const { page } = screen;
  await page.locator(".home-map a").click();
  await panel(page, "Activity");
  const send = request => desk.request({ ...request, requestId: crypto.randomUUID() });
  const draw = label => send({ type: "createFeature", feature: { label, colour: "green", geometry: { type: "Point", coordinates: [-81.88, 35.9] } } });
  const line = text => page.locator(".pane:first-child .event-row").filter({ hasText: text });
  /** Stops the page's next Activity read on its way. */
  async function intercept(then) {
    const caught = Promise.withResolvers(), go = Promise.withResolvers();
    await page.route("**/activity?*", async route => { caught.resolve(); await go.promise; await then(route); }, { times: 1 });
    return { caught: caught.promise, go: go.resolve };
  }
  async function lose() {
    screen.down();
    await page.getByText(/Core lost/).waitFor();
  }
  async function regain() {
    screen.up();
    await page.locator('.bar[data-status="live"]').waitFor();
  }
  const open = () => outage(page).first().locator("button").first().click();

  await send({ type: "command", assetId: scout.id, action: { command: "return-home" } });
  await order(scout, ["T1"]);
  await scout.do("confirm");
  await expect("queue at Core", () => desk.asset(scout.id).queue?.taskIds, ["T1"]);
  await line("Return home T1 requested").waitFor();
  // The read before the outage fails. Then a start arrives that is older than what that read was about.
  const search = page.getByLabel("Search Activity");
  await search.fill("Scout");
  const eventTime = new Date().toISOString();
  const failing = await intercept(route => route.abort("connectionreset"));
  await draw("Seen before");
  await failing.caught;
  await lose();
  failing.go();
  await scout.do("lateStart", { taskId: "T1", eventTime });
  await expect("late start at Core", () => desk.asset(scout.id).running?.taskId, "T1");
  await regain();
  await outage(page).waitFor();
  same("one missed", await says(page), "1 missed");
  await search.fill("nothing has this name");
  await open();
  await expect("the start alone", () => missed(page), ["Scout started Return home T1"]);
  same("search cleared", await search.inputValue(), "");

  // Core goes again before the page has read what the first outage hid.
  const slow = await intercept(route => route.continue());
  await lose();
  await draw("First gap");
  await regain();
  await slow.caught;
  await lose();
  await draw("Second gap");
  await regain();
  slow.go();
  await expect("a notice for each", () => outage(page).count(), 2);
  for (const gap of ["First gap", "Second gap"]) {
    await open();
    await expect(gap, () => missed(page), [gap + " drawn by Recorder"]);
  }
});

test("Only letting go of a Task changes the order, and only while Core is live", async t => {
  const field = await lab(t);
  const { desk } = field;
  await field.startGateway();
  const first = await field.open(), other = await field.open(1);
  const a = first.page, b = other.page;
  const scout = await field.asset("Scout");
  await Promise.all([map(a, "Scout"), map(b, "Scout")]);
  for (const ids of [["T1"], ["T1", "T2"], ["T1", "T2", "T3"]]) {
    await clickButton(button(b, "Return home"));
    await order(scout, ids);
  }
  await scout.do("confirm");
  for (const page of [a, b]) await queue(page, ["T1", "T2", "T3"]);
  const row = (page, id) => page.locator(`[data-shared="task/${id}"]`);
  const shown = (page, ids) => expect("order on the page", () => page.locator(".task").evaluateAll(rows => rows.map(row => row.dataset.shared)), ids.map(id => "task/" + id));
  async function press(id) {
    const { x, y } = await row(a, id).boundingBox();
    await a.mouse.move(x + 90, y + 12);
    await a.mouse.down();
  }
  async function pull(id) {
    const { x, y } = await row(a, id).boundingBox();
    await a.mouse.move(x + 90, y + 12, { steps: 8 });
  }
  const theirs = [];
  /** The other operator moves one up. Anything the first one sent before that would be at Core by then. */
  async function raise(id, ids) {
    await row(b, id).locator(".grip").press("ArrowUp");
    await order(scout, ids);
    theirs.push(ids);
    same("only their changes", (await desk.activity()).filter(e => e.type === "reordered").map(e => e.wantedQueue), theirs);
    await scout.do("confirm");
    for (const page of [a, b]) await queue(page, ids);
  }

  // Another screen opens in the middle of a drag.
  await press("T2");
  await pull("T1");
  await shown(a, ["T2", "T1", "T3"]);
  await a.keyboard.press("Control+k");
  await a.getByLabel("Find", { exact: true }).fill("Full screen");
  await a.keyboard.press("Enter");
  await a.locator(".asset-screen").waitFor();
  await shown(a, ["T1", "T2", "T3"]);
  await a.mouse.up();
  await a.getByTitle("Open on the map screen").click();
  await row(a, "T3").click({ position: { x: 68, y: 15 } });
  await raise("T3", ["T1", "T3", "T2"]);

  // Core goes while a Task is held, and comes back before it is let go.
  await press("T2");
  first.down();
  await a.getByText(/Core lost/).waitFor();
  await pull("T1");
  await shown(a, ["T1", "T3", "T2"]);
  first.up();
  await a.locator('.bar[data-status="live"]').waitFor();
  await a.mouse.up();
  await raise("T2", ["T1", "T2", "T3"]);

  // On a touch screen, a flick over a Task scrolls the panel. Only its handle moves it.
  const touch = await a.context().newCDPSession(a);
  async function swipe(target, by) {
    const { x, y, width } = await target.boundingBox();
    const at = dy => [{ x: x + width / 2, y: y + 12 + dy }];
    await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(0) });
    for (const part of [0.6, 1]) await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(by * part) });
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }
  await swipe(row(a, "T1"), 120);
  await raise("T3", ["T1", "T3", "T2"]);
  await swipe(row(a, "T3").locator(".grip"), 90);
  await order(scout, ["T1", "T2", "T3"]);
  theirs.push(["T1", "T2", "T3"]);
  await scout.do("confirm");
  for (const page of [a, b]) await queue(page, ["T1", "T2", "T3"]);

  // The Task in hand starts.
  await press("T1");
  await pull("T3");
  await shown(a, ["T2", "T3", "T1"]);
  await scout.do("start");
  await shown(a, ["T1", "T2", "T3"]);
  await pull("T2");
  await raise("T3", ["T1", "T3", "T2"]);
  await a.mouse.up();
  await raise("T2", ["T1", "T2", "T3"]);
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
    await clickButton(button(fast.page, "Return home"));
    await order(scout, [task]);
    await scout.do("confirm");
    await queue(slow.page, [task]);
    await scout.do("start");
    await reading(slow.page, "Task", "Return home " + task);
    // Hold the click in transit while the other participant acts.
    slow.hold();
    await clickButton(button(slow.page, "Cancel"));
    if (task === "T1") {
      await clickButton(button(fast.page, "Cancel"));
      await order(scout, [task], [task]);
    } else {
      await scout.do("finish");
      await expect("finished at Core", () => field.desk.task(task).execution.state, "done");
    }
    slow.release(); // Before the slow page counts Core as lost.
    await visible(slow.page.getByRole("status"), reason);
    if (task === "T1") await scout.do("cancel");
    for (const { page } of [slow, fast]) await queue(page, []);
  }
  same("one cancellation and one completion", field.desk.picture().tasks.map(t => t.execution.state), ["cancelled", "done"]);
  await parity(field, scout);
});

test("Scout receives waiting work and a cancellation while T1 awaits its outcome", async t => {
  const field = await lab(t);
  await field.startGateway();
  const { page } = await field.open();
  const scout = await field.asset("Scout");
  await map(page, "Scout");
  for (let i = 0; i < 3; i++) await clickButton(button(page, "Return home"));
  await order(scout, ["T1", "T2", "T3"]);
  await scout.do("confirm");
  await scout.do("start");
  await reading(page, "Task", "Return home T1");
  await scout.do("omit");
  await reading(page, "Task", "None");
  await scout.receipt();
  await scout.restart();
  await order(scout, ["T2", "T3"]);
  same("T1 stays wanted", field.desk.asset(scout.id).wantedQueue, ["T1", "T2", "T3"]);
  same("T1 cannot move", await button(page, "Reorder Return home T1").count(), 0);
  await drag(page, "T3", "T2");
  await order(scout, ["T3", "T2"]);
  await clickButton(button(page.locator('[data-task="T1"]'), "Cancel"));
  await order(scout, ["T3", "T2"], ["T1"]);
  await scout.do("cancel");
  await queue(page, ["T3", "T2"]);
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
  const send = () => clickButton(button(page, "Return home"));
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
  await clickButton(button(row, "Cancel"));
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
  await clickButton(button(page, "Pause"));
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
  await clickButton(button(page, "Send"));
  operator.down();
  const notice = page.getByRole("status");
  await Promise.all([
    page.getByText(/Core lost/).waitFor(),
    visible(notice, "Core did not answer"),
    visible(notice, "Check Scout’s work before sending again."),
  ]);
  operator.up();
  await page.locator('.bar[data-status="live"]').waitFor();
  same("draft closed", await page.locator(".send").count(), 0);
  await clickButton(button(page, "Return home"));
  await order(scout, ["T1"]);
  same("no replay", field.desk.task("T1").action.command, "return-home");
});

test("A late start fills in pinned History without reopening the Task or announcing a new start", async t => {
  const field = await lab(t);
  await field.startGateway();
  const scout = await field.asset("Scout");
  const { page } = await field.open();
  await map(page, "Scout");
  await clickButton(button(page, "Return home"));
  await order(scout, ["T1"]);
  await scout.do("confirm");
  await queue(page, ["T1"]);
  const eventTime = field.desk.task("T1").execution.eventTime;
  await clickButton(button(page, "Pause"));
  const pin = history(page).getByRole("button", { name: /Pause requested by/ });
  await pin.click();
  await reading(page, "Task", "None", true);
  await scout.do("finish");
  const notices = page.getByRole("status");
  await visible(notices, "Scout finished");
  await scout.do("lateStart", { taskId: "T1", eventTime });
  await visible(history(page), "Started Return home T1");
  await reading(page, "Task", "Return home T1", true);
  await reading(page, "Task", "None");
  same("still inspecting the pause", await pin.getAttribute("aria-pressed"), "true");
  const lines = history(page).locator(".event-row span").filter({ hasText: /^(Started|Finished)/ });
  same("late start", [await notices.getByText("Scout started").count(), await lines.allTextContents()],
    [0, ["Finished Return home T1", "Started Return home T1"]]);
});
