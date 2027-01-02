import test from "node:test";
import assert from "node:assert/strict";
import { registerScout, workspace } from "./browser.js";

test("Private drawings in the next copy of the map survive a reload", async t => {
  const { north, openPage, page } = await workspace(t);
  await registerScout(north);
  const line = { type: "LineString", coordinates: [[179, 35], [181, 35]] };
  const saved = [{ id: "crossing", label: "Crossing", colour: "blue", geometry: line }];
  await page.addInitScript(all => localStorage.setItem("atlas-drawings", JSON.stringify(all)), saved);
  await openPage(`
    import { useDrawings } from "./drawings";
    window.atlas = useDrawings.getState();
  `);
  assert.deepEqual(await page.evaluate(() => atlas), saved);
});
