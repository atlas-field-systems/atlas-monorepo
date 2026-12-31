import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import sharp from "sharp";
import { button, map, queue, reading, select } from "../../test/integration/parity.js";
import { serve } from "../control.ts";
import { attach } from "../client.ts";

test("Control both outages beside the built Interface, then save and load the setup", async (t) => {
  const tile = await sharp({
    create: { width: 512, height: 512, channels: 3, background: { r: 128, g: 100, b: 0 } },
  })
    .webp({ lossless: true })
    .toBuffer();
  const app = await serve({
    mapFetch: async (url) => {
      if (url.endsWith("/planet")) return Response.json({ tiles: [url + "/{z}/{x}/{y}.pbf"] });
      if (url.endsWith(".json")) return Response.json({ items: [] });
      return new Response(url.endsWith(".webp") ? tile : new Uint8Array());
    },
  });
  t.after(() => app.close());
  const browser = await chromium.launch({
    channel: "chrome",
    chromiumSandbox: true,
    args: ["--enable-unsafe-swiftshader"],
  });
  t.after(() => browser.close());
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    permissions: ["local-network-access"],
    reducedMotion: "reduce",
    viewport: { width: 1366, height: 900 },
  });
  const errors = [];
  context.on("page", (page) => page.on("pageerror", (error) => errors.push(error.message)));
  context.setDefaultTimeout(12000);
  const desk = await context.newPage();
  const capture = async (page, name) => {
    if (process.env.ATLAS_EVIDENCE)
      await page.screenshot({ path: join(process.env.ATLAS_EVIDENCE, name + ".png") });
  };
  const api = attach(app.url, "Inspector");
  const current = async () => {
    for await (const frame of api.watch()) return frame;
  };
  const wait = (check) => t.waitFor(check, { timeout: 13000 });
  await desk.goto(app.url);
  await desk.getByText("In contact", { exact: true }).first().waitFor();
  const popup = desk.waitForEvent("popup");
  await desk.getByRole("link", { name: /Atlas Interface/ }).click();
  const atlas = await popup;
  await atlas.getByText("Open Run, no sign-in").waitFor();
  await map(atlas, "Scout");
  await reading(atlas, "Contact", "Via North");
  await capture(desk, "network");
  const scout = () =>
    desk
      .getByRole("button", { name: /^Scout / })
      .filter({ hasText: "Scout" })
      .and(desk.locator(".node"))
      .click();
  const click = (name) => button(desk, name).click();
  await desk.getByLabel("Task responses", { exact: true }).selectOption("manual");
  await click("Scout Fieldlink");
  await desk.getByText("Advanced settings").click();
  await desk.getByLabel("Up Delay, ms").fill("35");
  await click("Apply");
  await wait(async () => assert.equal((await current()).setup.profiles[0]?.up.delayMs, 35));
  await wait(async () => assert.equal(await desk.locator("#configured").textContent(), "Custom"));
  await capture(desk, "fieldlink");
  await scout();
  for (const [index, shared] of [false, true].entries()) {
    const task = "T" + (index + 1);
    await button(atlas, "Return home").click();
    await click("Confirm queue");
    await queue(atlas, [task]);
    await click("Start");
    await reading(atlas, "Task", "Return home " + task);
    await click(shared ? "North uplink" : "Scout Fieldlink");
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
    console.log(task, "traffic during cut", await traffic.innerText());
    await reading(atlas, "Contact", "Lost");
    await scout();
    await desk.getByText("Move", { exact: true }).click();
    await desk.locator("#move").getByLabel("Latitude").fill("35.004");
    await click("Move here");
    await desk.getByLabel("Failure reason").fill("Wheel stuck");
    await click("Fail");
    const comparison = desk.locator("#comparison");
    await wait(async () => assert.equal(await comparison.getByText("Wheel stuck").count(), index * 2 + 1));
    await wait(async () => {
      const frame = await current();
      assert.equal(frame.core.status, "live");
      assert.equal(frame.core.picture.tasks.find((t) => t.id === task).execution.state, "running");
      assert.equal(frame.rovers.find((r) => r.key === "scout").latest.at(-1).state, "failed");
      assert.equal(frame.core.picture.assets.find((a) => a.name === "Mule").contact.status, shared ? "no" : "yes");
    });
    await capture(desk, "failure-" + task);
    await capture(atlas, "interface-" + task);
    if (shared) await click("North uplink");
    await click("Restore");
    await reading(atlas, "Contact", "Via North");
    await queue(atlas, []);
    await wait(async () =>
      assert.equal(
        (await current()).core.picture.tasks.find((t) => t.id === task).execution.reason,
        "Wheel stuck",
      ),
    );
    console.log(
      task,
      shared ? "North DataLink" : "Scout Fieldlink",
      "lost, failed locally, recovered at Core and cleared the Interface queue",
    );
  }
  const first = (await current()).run;
  const download = desk.waitForEvent("download");
  await click("Save setup");
  const path = await (await download).path();
  const setup = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(setup.rovers[0].mode, "manual");
  assert.equal(setup.profiles[0].up.delayMs, 35);
  await desk.locator("#file").setInputFiles(path);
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
  console.log("Manual Finish cleared the Interface queue and Core recorded done");
  await click("People");
  await desk.getByLabel("Person name").fill("Jordan");
  await click("Join");
  await desk.locator("#participants").getByText("Jordan").waitFor();
  await click("Leave");
  await desk.locator("#participants").getByText("Jordan").waitFor({ state: "hidden" });
  await click("Network");
  for (const [kind, name] of [
    ["Gateway", "Ridge"],
    ["Asset", "Trail"],
  ]) {
    await desk.locator("#plus").click();
    await click(kind);
    await desk.getByRole("dialog").getByLabel("Name", { exact: true }).fill(name);
    if (kind === "Asset") await desk.getByRole("dialog").getByLabel("Gateway").selectOption("ridge");
    await click(kind === "Asset" ? "Stage" : "Add now");
    await desk.getByRole("dialog").waitFor({ state: "hidden" });
  }
  await desk.locator(".node").filter({ hasText: "Trail" }).click();
  assert.equal((await current()).core.picture.assets.length, 2);
  await click("Connect");
  const contact = async () =>
    (await current()).core.picture.assets.find((a) => a.name === "Trail")?.contact.status;
  await wait(async () => assert.equal(await contact(), "yes"));
  await click("Disconnect");
  await wait(async () => assert.equal(await contact(), "no"));
  await click("Connect");
  await wait(async () => assert.equal(await contact(), "yes"));
  console.log(
    "Operator joined and left, staged rover on a second Gateway connected, disconnected and reconnected",
  );
  assert.deepEqual(errors, []);
});
