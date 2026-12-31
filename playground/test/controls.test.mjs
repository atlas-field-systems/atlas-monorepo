import test from "node:test";
import assert from "node:assert/strict";
import { button, visible } from "../../test/integration/parity.js";
import { attach } from "../client.ts";
import { clear, twoRovers } from "../model.ts";
import { screens } from "./screens.mjs";

const scout = { kind: "field", rover: "scout" };

async function script(desk, current, action) {
  const receipt = await attach(desk.url(), "Script").act((await current()).run, action);
  assert.ok(receipt.applied, receipt.reason);
}

test("Link edits follow scripts after Apply and keep unsaved input", async (t) => {
  const { desk, click, current, wait } = await screens(t);
  await click("Scout Fieldlink");
  await desk.getByText("Advanced settings").click();
  const preset = desk.getByLabel("Link condition");
  const delay = desk.getByLabel("Up Delay, ms");
  const loss = desk.getByLabel("Up Loss, %");
  await preset.selectOption("Slow");
  await click("Apply");
  await visible(desk.locator("#configured"), "Slow");

  const up = { ...clear, delayMs: 500, lossPercent: 20 };
  await script(desk, current, { kind: "profile", profile: { link: scout, up, down: clear } });
  await visible(desk.locator("#configured"), "Custom");
  assert.equal(await preset.inputValue(), "Custom");
  assert.equal(await delay.inputValue(), "500");
  assert.equal(await loss.inputValue(), "20");

  await loss.fill("7");
  await script(desk, current, { kind: "profile", profile: { link: scout, up: clear, down: clear } });
  await visible(desk.locator("#configured"), "Clear");
  assert.equal(await loss.inputValue(), "7");
  await click("Apply");
  await wait(async () => assert.deepEqual((await current()).setup.profiles[0].up, { ...clear, lossPercent: 7 }));
});

test("An Apply receipt keeps edits made while it was in flight", async (t) => {
  const { desk, click, current } = await screens(t);
  await click("Scout Fieldlink");
  await desk.getByText("Advanced settings").click();
  const delay = desk.getByLabel("Up Delay, ms");
  const loss = desk.getByLabel("Up Loss, %");
  const release = Promise.withResolvers();
  await desk.route("**/actions", async (route) => {
    const response = await route.fetch();
    await release.promise;
    await route.fulfill({ response });
  });
  await delay.fill("123");
  await click("Apply");
  await visible(desk.locator("#configured"), "Custom");
  await loss.fill("7");
  await loss.blur();
  const receipt = desk.waitForResponse("**/actions");
  release.resolve();
  await receipt;

  await script(desk, current, { kind: "profile", profile: { link: scout, up: clear, down: clear } });
  await visible(desk.locator("#configured"), "Clear");
  assert.equal(await delay.inputValue(), "0");
  assert.equal(await loss.inputValue(), "7");
});

test("A fractional script delay still allows browser edits to loss", async (t) => {
  const { desk, click, current, wait } = await screens(t);
  const up = { ...clear, delayMs: 12.5 };
  await script(desk, current, { kind: "profile", profile: { link: scout, up, down: clear } });
  await click("Scout Fieldlink");
  await visible(desk.locator("#configured"), "Custom");
  await desk.getByText("Advanced settings").click();
  const delay = desk.getByLabel("Up Delay, ms");
  assert.equal(await delay.inputValue(), "12.5");
  await desk.getByLabel("Up Loss, %").fill("25");
  await click("Apply");
  assert.ok(await delay.evaluate((input) => input.validity.valid));
  await wait(async () => assert.deepEqual((await current()).setup.profiles[0].up, { ...up, lossPercent: 25 }));
});

test("Losing the Playground feed clears live indicators and disables controls", async (t) => {
  const { desk } = await screens(t);
  const status = desk.locator("#status");
  const tree = desk.locator("#tree");
  await visible(status, "Core live");
  await visible(tree, "Live");
  assert.ok(await button(desk, "Cut").isEnabled());

  await desk.evaluate(() => window.stop());
  const notice = desk.getByRole("status");
  await notice.waitFor();
  assert.doesNotMatch(await status.innerText(), /live/i);
  assert.doesNotMatch(await tree.innerText(), /live/i);
  assert.match(await notice.innerText(), /disconnected/i);
  assert.ok(await button(desk, "Cut").isDisabled());
  assert.ok(await desk.getByLabel("Task responses", { exact: true }).isDisabled());
});

test("Follow shows a Gateway's own events before it has Assets", async (t) => {
  const { desk, click, choose, current } = await screens(t);
  await script(desk, current, { kind: "addGateway", gateway: { key: "ridge", name: "Ridge" } });
  const ridge = desk.locator("#tree .node").filter({ hasText: "Ridge" });
  await script(desk, current, { kind: "addRover", rover: {
    ...twoRovers.rovers[1], key: "ridge", name: "Surveyor", staged: true,
  } });
  await visible(desk.locator("#events"), "Stage Surveyor");
  await desk.getByRole("button", { name: "Atlas Core" }).click();
  await desk.locator("#gateways .row").filter({ hasText: "Ridge" }).getByText(/In contact/).waitFor();
  await choose("Ridge");
  await click("Cut");
  const events = desk.locator("#events");
  await visible(events, "Cut Ridge DataLink");
  await desk.getByLabel("Activity scope").selectOption("Follow Ridge");
  const activity = await events.innerText();
  assert.match(activity, /Add Ridge/);
  assert.match(activity, /Cut Ridge DataLink/);
  assert.doesNotMatch(activity, /Scout|Mule|Surveyor/);
  await visible(ridge, "No contact");
});
