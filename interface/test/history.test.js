import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { build } from "esbuild";
import { workspace } from "./browser.js";

test("Pinned battery and ground readings belong to the selected Asset and instant", async t => {
  const { north, page, openPage } = await workspace(t, ({ longitude }) => longitude);
  const description = { type: "rover", commands: [], reports: ["battery", "position"], settings: [], limits: {} };
  for (const name of ["Scout", "Ranger"]) {
    await north.request({ type: "register", requestId: "register", asset: { name, description, availableCommands: [] } });
  }
  async function sample(assetId, percentage, longitude) {
    const time = Date.now(), measuredAt = new Date(time).toISOString();
    for (const measurement of [{ report: "battery", percentage, measuredAt }, { report: "position", position: { latitude: -35, longitude }, measuredAt }]) {
      assert.equal((await north.request({ type: "report", requestId: "r", reportId: "sample", assetId, measurement })).type, "accepted");
    }
    return time;
  }
  const first = await sample("A1", 83, 140);
  await sample("A2", 25, 145);
  const second = await sample("A1", 55, 141);
  await sample("A1", 40, 142);
  const { outputFiles: [bundle] } = await build({
    stdin: { resolveDir: join(import.meta.dirname, "../src"), loader: "tsx", contents: `
      import { createRoot } from "react-dom/client";
      import { openTrail, useAsset } from "./core";
      import { Readings } from "./panels/details";
      import { useUi } from "./ui";
      function Panel() {
        const asset = useAsset(useUi(u => u.selected?.id));
        return asset && <Readings asset={asset} />;
      }
      createRoot(document.querySelector(".boot")).render(<Panel />);
      window.atlas = { pin(id, at) { openTrail(id); useUi.setState({ selected: { type: "asset", id }, at }); } };
    ` },
    bundle: true, write: false, format: "esm", target: "esnext", jsx: "automatic", loader: { ".woff2": "dataurl", ".css": "empty" },
  });
  await openPage(bundle.text);
  const pin = (id, at) => page.evaluate(([id, at]) => atlas.pin(id, at), [id, at]);
  const cell = name => page.getByRole("row", { name: new RegExp("^" + name + " ") }).locator(".then");
  const readings = () => Promise.all([cell("Battery").innerText(), cell("Ground").innerText()]);
  await pin("A1", first);
  await cell("Battery").getByText("83%").waitFor();
  await cell("Ground").getByText("140 m").waitFor();

  const state = Promise.withResolvers(), ground = Promise.withResolvers();
  await page.route("**/A1/state?*", route => state.resolve(route), { times: 1 });
  await page.route("**/height?*longitude=141", route => ground.resolve(route), { times: 1 });
  await pin("A1", second);
  const pending = await Promise.all([state.promise, ground.promise]);
  assert.deepEqual(await readings(), ["", ""]);
  const failed = page.waitForResponse("**/A1/state?*");
  await Promise.all(pending.map(route => route.fulfill({ status: 503 })));
  await (await failed).finished();
  assert.deepEqual(await readings(), ["", ""]);

  await pin("A1", first);
  await cell("Battery").getByText("83%").waitFor();
  await pin("A1", second);
  await cell("Battery").getByText("55%").waitFor();
  await cell("Ground").getByText("141 m").waitFor();

  const ranger = Promise.withResolvers();
  await page.route("**/A2/state?*", route => ranger.resolve(route), { times: 1 });
  await pin("A2", second);
  const request = await ranger.promise;
  assert.equal(await cell("Battery").innerText(), "");
  await request.continue();
  await cell("Battery").getByText("25%").waitFor();
});
