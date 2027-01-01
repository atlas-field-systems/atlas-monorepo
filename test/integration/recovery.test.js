import { setTimeout as delay } from "node:timers/promises";
import sharp from "sharp";
import { join } from "node:path";
import { scenario, current } from "../../simulator/evidence.js";
import { readdirSync } from "node:fs";
import { lab, expect, same } from "../../simulator/lab.js";
import { browsers, button, clickButton, draft, fixes, history, map, order, parity, place, queue, reading, visible } from "./parity.js";

const test = scenario("recovery");
test("One running Task through separate and simultaneous link losses and restarts", async t => {
  const field = await lab(t);
  const { desk } = field;
  await field.startGateway();
  const screen = await field.open();
  const { page } = screen;
  const scout = await field.asset("Scout");
  const id = scout.id;
  await scout.do("drive", 0);
  await map(page, "Scout");
  await scout.do("availability", ["move-to"]);
  await expect("unavailable hint", () => button(page, "Return home").getAttribute("data-off"), "true");
  const lost = () => reading(page, "Contact", "Lost");
  const connected = () => reading(page, "Contact", "Via North");
  const send = () => clickButton(button(page, "Return home"));
  const steps = (taskId, completed) => expect(taskId + " completed steps", () =>
    page.locator(`[data-task="${taskId}"] .steps li[data-done="true"]`).evaluateAll(items => items.map(item => item.firstChild.textContent)), completed);
  await scout.receipt();
  await scout.do("disconnect");
  await lost();
  await visible(page.locator(".detail-head"), "No contact");
  await send();
  await queue(page, ["T1"], []);
  await steps("T1", ["Accepted"]);
  await scout.do("availability", ["move-to", "return-home"]);
  await scout.do("reconnect");
  await order(scout, ["T1"]);
  await steps("T1", ["Handoff"]);
  await expect("availability refreshed", () => desk.asset(id).availability, ["move-to", "return-home"]);
  await scout.do("confirm");
  await queue(page, ["T1"]);
  await steps("T1", ["Handoff", "Queued"]);
  await scout.do("start");
  async function running() {
    await connected();
    await queue(page, ["T1"]);
    await reading(page, "Task", "Return home T1");
    await steps("T1", ["Handoff", "Queued", "Started"]);
    await reading(page, "Position", place(fixes(scout).at(-1).position));
    same("registration", scout.id, id);
    await order(scout, ["T1"]);
    await parity(field, scout);
    await browsers(desk, screen);
  }
  await running();
  await scout.receipt();
  await scout.do("disconnect");
  await lost();
  await queue(page, ["T1"], []);
  await scout.do("drive", 1);
  await send();
  await queue(page, ["T1", "T2"], []);
  await clickButton(button(page, "Cancel").last());
  await expect("Gateway stopped T2 before handoff", () => desk.task("T2")?.cancellation?.confirmedBy, "G1");
  await scout.do("reconnect");
  await running();

  const buffered = () => expect("report saved on Gateway disk", () => readdirSync(field.instance).some(f => f.startsWith("report-")), true);
  await field.disconnect();
  await lost();
  await scout.do("drive", 2);
  await buffered();
  await send();
  await queue(page, ["T1", "T3"], []);
  await steps("T3", ["Accepted"]);
  await clickButton(button(page, "Cancel").last());
  await expect("Core stopped T3 before dispatch", () => desk.task("T3")?.cancellation?.confirmedBy, "core");
  await field.reconnect();
  await running();

  await scout.restart();
  await order(scout, ["T1"]);
  await scout.do("battery", 61);
  await reading(page, "Battery", "61%");
  await running();
  await field.stopGateway();
  await lost();
  await scout.do("drive", 3);
  await field.startGateway();
  await running();
  await page.reload();
  await page.locator(".bar").waitFor();
  await page.locator(".tab").filter({ hasText: "Scout" }).click();
  await running();

  await field.disconnect();
  await lost();
  await scout.do("drive", 4);
  await buffered();
  // A file on disk precedes the IP receipt. Cutting the radio in between
  // legitimately delivers the same Position twice when the Asset retries.
  await scout.receipt();
  await scout.do("disconnect");
  screen.down();
  await page.getByText(/Core lost/).waitFor();
  await scout.do("drive", 5);
  await scout.do("drive", 6);
  await field.restartCore();
  same("unfinished work stays stale", desk.asset(id).staleWork, { queues: true, taskIds: ["T1"] });
  screen.up();
  await page.locator('.bar[data-status="live"]').waitFor();
  await lost();
  await field.reconnect();
  await expect("Gateway backlog reached Core", () => desk.asset(id).reports.find(r => r.report === "position"), fixes(scout)[4]);
  await scout.do("reconnect");
  await running();
  const arrivals = field.log.filter(e => e.frame?.measurement?.report === "position");
  same("Fieldlink caught up newest first", arrivals.slice(-2).map(e => e.frame.measurement), fixes(scout).slice(-2).reverse());
  await field.restartCore(async () => {
    await page.getByText(/Core lost/).waitFor();
    await scout.do("drive", 7);
    await buffered();
  });
  await running();
  await clickButton(button(page, "Cancel"));
  await order(scout, ["T1"], ["T1"]);
  await visible(page.locator(".task"), "Cancel requested");
  await scout.do("cancel");
  await queue(page, []);
  await expect("rover confirmed", () => desk.task("T1").cancellation.confirmedBy, id);
  await parity(field, scout);
  same("only T1 ever crossed the link", [...new Set(scout.record.flatMap(e => e.work?.tasks.map(t => t.id) ?? []))], ["T1"]);
});

// The route runs due north through the middle of a blank test map.
// Check the pixels visible to the operator as well as the renderer inputs.
async function paintedRoute(page) {
  const timeline = await page.locator(".timeline").boundingBox();
  const clip = { x: timeline.x + timeline.width / 2 - 16, y: 0, width: 32, height: timeline.y };
  const png = await page.screenshot({ clip, scale: "css" });
  const { data, info: { width, height } } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let marker = false, trailRows = 0;
  for (let y = 0; y < height; y++) {
    let cyan = 0;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      if (data[i + 2] > data[i + 1] && data[i + 1] > data[i] + 30) cyan++;
    }
    if (cyan >= 8) marker = true;
    else if (marker && cyan) trailRows++;
  }
  // The marker spans several pixels. The narrower trail extends well below it.
  return marker && trailRows > 50;
}

test("Scout moves and fails offline during Move", async t => {
  const field = await lab(t);
  const { desk } = field;
  const proof = current.getStore();
  await field.startGateway();
  const scout = await field.asset("Scout");
  const { page } = await field.open();
  // Observe the GeoJSON delivered to the map renderer without changing the app.
  await page.evaluate(() => {
    window.draws = [];
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...rest) {
      const { data, dataDiff, source } = message.data ?? {};
      if (source === "trail" && data?.features) window.trail = data?.features?.flatMap(f => f.geometry.coordinates);
      for (const feature of dataDiff?.add ?? data?.features ?? []) {
        if (feature.properties?._rl_label === "Scout" && feature.geometry?.type === "Point")
          window.draws.push(feature.geometry.coordinates);
      }
      return post.call(this, message, ...rest);
    };
  });
  await scout.do("position");
  const first = fixes(scout)[0].position;
  await map(page, scout.name);
  await reading(page, "Position", place(first));
  const target = await draft(page, scout.name);
  await clickButton(button(page, "Send"));
  await expect("Move accepted", () => desk.picture().tasks?.length, 1);
  const task = desk.picture().tasks[0];
  await order(scout, [task.id]);
  same("Move sent to Scout", place(scout.work.tasks[0].action.position), target);
  await scout.do("confirm");
  await queue(page, [task.id]);
  await scout.do("start");
  await reading(page, "Task", "Move " + task.id);
  const link = { kind: "field", rover: scout.key };
  await field.act({ kind: "cut", link });
  await reading(page, "Contact", "Lost");
  const points = [1, 2, 3, 4].map(i => ({ latitude: first.latitude + i * 0.001, longitude: first.longitude }));
  for (const p of points.slice(0, 2)) {
    await scout.do("position", p);
    await delay(50);
  }
  await scout.do("fail", "Wheel stuck");
  same("Scout failed offline", scout.state.latest.at(-1).reason, "Wheel stuck");
  same("Core still sees a running Task", desk.task(task.id).execution.state, "running");
  await reading(page, "Contact", "Lost");
  await reading(page, "Task", "Move " + task.id);
  await reading(page, "Position", place(first));
  await page.screenshot({ path: join(proof.dir, "lost.png") });
  await field.act({ kind: "restore", link });
  await scout.do("position", points[2]);
  await reading(page, "Contact", "Via North");
  await scout.do("position", points[3]);
  await reading(page, "Position", place(points[3]));
  await queue(page, []);
  await reading(page, "Task", "None");
  await visible(history(page), "Failed Move " + task.id + ". Wheel stuck");
  await field.checkpoint();
  const trail = (await desk.trail(scout.id)).points.map(p => p.measurement);
  same("Both missing fixes in the recovered trail", trail, fixes(scout));
  await expect("Map caught up", () => page.evaluate(() => window.draws.at(-1)?.[1]?.toFixed(5)), points[3].latitude.toFixed(5));
  await expect("Both offline Positions reached the displayed trail", () => page.evaluate(() =>
    [...new Set(window.trail?.map(p => p[1].toFixed(5)))]), [first, ...points.slice(0, 3)].map(p => p.latitude.toFixed(5)));
  const draws = await page.evaluate(() => window.draws);
  proof.record("map", draws);
  same("Marker stayed on Scout's longitude", draws.every(([lon]) => lon.toFixed(5) === first.longitude.toFixed(5)), true);
  same("Recovered trail stayed on Scout's longitude", await page.evaluate(lon =>
    window.trail.every(([x]) => x.toFixed(5) === lon), first.longitude.toFixed(5)), true);
  await expect("Scout and its trail are painted on the map", () => paintedRoute(page), true);
  same("Live marker never moved back", draws.every(([, lat], i) => !i || lat >= draws[i - 1][1]), true);
  console.log({ run: desk.run, asset: scout.id, task: task.id, trail, draws, outcome: desk.task(task.id).execution });
});
