import test from "node:test";
import assert from "node:assert/strict";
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
  await openPage(`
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
  `);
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

  const measurement = { report: "battery", measuredAt: new Date(second).toISOString(), percentage: 59 };
  await north.request({ type: "report", requestId: "late", reportId: "late", assetId: "A1", measurement });
  await cell("Battery").getByText("59%").waitFor();
  assert.equal(await page.getByRole("row", { name: /^Battery / }).locator("td").first().innerText(), "40%");

  const ranger = Promise.withResolvers();
  await page.route("**/A2/state?*", route => ranger.resolve(route), { times: 1 });
  await pin("A2", second);
  const request = await ranger.promise;
  assert.equal(await cell("Battery").innerText(), "");
  await request.continue();
  await cell("Battery").getByText("25%").waitFor();
});

test("Scout stays in contact while its history catches up", async t => {
  const { north, page, openPage } = await workspace(t);
  const description = { type: "rover", commands: [], reports: ["position"], settings: [], limits: {} };
  await north.request({ type: "register", requestId: "register", asset: { name: "Scout", description, availableCommands: [] } });
  await north.request({ type: "contact", requestId: "contact", assetId: "A1", status: "yes" });
  await openPage(`
    import { createRoot } from "react-dom/client";
    import { Details } from "./panels/details";
    window.atlas = createRoot(document.querySelector(".boot"));
    window.atlas.render(<Details item={{ type: "asset", id: "A1" }} />);
  `);
  const contact = page.getByRole("row", { name: "Contact Via North" });
  const history = page.getByRole("row", { name: "History Catching up" });
  await contact.waitFor();
  for (const gatewayPending of [true, false]) {
    await north.request({ type: "backlog", requestId: "backlog", assetId: "A1", gatewayPending, fieldlinkPending: false });
    await history.waitFor({ state: gatewayPending ? "visible" : "hidden" });
    assert.ok(await contact.isVisible());
  }
});
