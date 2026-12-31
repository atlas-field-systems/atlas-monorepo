import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import { current } from "./evidence.js";
import { expect, lab, same } from "./lab.js";
import { button, clickButton, draft, fixes, history, map, order, place, queue, reading, visible } from "../test/integration/parity.js";

export async function recovery(t) {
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
  same("Live marker never moved back", draws.every(([, lat], i) => !i || lat >= draws[i - 1][1]), true);
  console.log({ run: desk.run, asset: scout.id, task: task.id, trail, draws, outcome: desk.task(task.id).execution });
}
