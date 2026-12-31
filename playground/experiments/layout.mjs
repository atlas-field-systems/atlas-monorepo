import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
const browser = await chromium.launch({ channel: "chrome", chromiumSandbox: true });
try {
  for (const width of [728, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 860 } });
    await page.goto(pathToFileURL(process.cwd() + "/playground/review.html").href);
    for (const tab of ["Network", "Fleet"]) {
      await page.locator("nav button").filter({ hasText: tab }).click();
      const view = page.locator(".viewport");
      assert.equal(await view.evaluate((n) => n.scrollWidth - n.clientWidth), 0);
      const controls = page.locator(".controls");
      assert.equal(await controls.locator("input:visible").count(), 0);
      await controls.locator("button").click();
      assert.match(await page.locator("#note").innerText(), /Clear .* 0% loss/);
      await controls.locator("select").first().selectOption("Slow");
      await controls.locator("summary").click();
      assert.deepEqual(await controls.locator("input:visible").evaluateAll((xs) => xs.map((x) => x.value)), [
        "100",
        "25",
        "0",
        "1000",
      ]);
      await page.getByLabel("Jitter, ms").fill("10");
      await page.getByLabel("Direction").selectOption("To North");
      await controls.locator("button").click();
      assert.match(
        await page.locator("#note").innerText(),
        /Custom .* To North .* 100 ms delay .* 10 ms jitter .* 0% loss .* 1000 kbit/,
      );
      const bounds = await controls.locator("button").boundingBox();
      assert.ok(bounds.y + bounds.height < 860);
      console.log(width, tab, await page.locator("#note").innerText());
    }
    await page.close();
  }
} finally {
  await browser.close();
}
