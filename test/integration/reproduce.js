// Open page findings. Run directly after a build with
// node --test test/integration/reproduce.js
import test from "node:test";
import { lab } from "./lab.js";
import { button, reading, tab } from "./parity.js";

test("A malformed diagnostic interval does not cause an uncaught validation error", async t => {
  const field = await lab(t);
  await field.startGateway();
  const { page } = await field.open();
  await page.locator(".home-system h2").click();
  await page.locator(".diagram .node").filter({ hasText: "North" }).click();
  const form = page.locator("form.setting").filter({ hasText: "diagnostics" });
  await form.locator("input").fill("1..2");
  const save = button(form, "Save");
  if (await save.isEnabled()) await save.click();
  // Finish a normal UI action before the lab checks Chrome's uncaught errors.
  await button(page, "Restart Fieldlink").click();
  await button(page.getByRole("alertdialog"), "Cancel").click();
});

test("A missing terrain tile leaves the Asset screen usable without an uncaught error", async t => {
  const field = await lab(t);
  await field.startGateway();
  const { page } = await field.open();
  await page.route("**/maps/terrain/**", route => route.fulfill({ status: 503 }));
  const scout = await field.asset("Scout");
  await scout.do("drive", 0);
  const missing = page.waitForResponse(response => response.url().includes("/maps/terrain/12/") && response.status() === 503);
  await tab(page, "Scout").click();
  await missing;
  await scout.do("drive", 1);
  await reading(page, "Position", "35.90100, -81.87936");
});
