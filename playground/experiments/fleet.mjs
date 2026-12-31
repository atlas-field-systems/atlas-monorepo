// Can the current development actors run without the Interface development server?
import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { saved } from "../../gateway/test/saved.js";
import { launch, issue } from "../../gateway/test/fixture.js";
import sharp from "sharp";

process.chdir("gateway");
test("Development fleet and feeds join an independent Run", async (t) => {
  const f = await saved(t);
  const names = ["Scout", "Mule", "Pilot", "Osprey", "Drover", "Lookout", "Spotter", "Sentry", "Listener"];
  for (const name of names) issue(f.trust, f.dir + "/" + name + ".rover", name.toLowerCase());
  await f.start();
  // Like the integration lab, supply a flat 100 m terrain tile to the field process.
  const tile = await sharp({
    create: { width: 512, height: 512, channels: 3, background: { r: 128, g: 100, b: 0 } },
  })
    .webp({ lossless: true })
    .toBuffer();
  const flat =
    'globalThis.fetch = async url => url.endsWith(".json") ? Response.json({items:[]}) : new Response(Buffer.from("' +
    tile.toString("base64") +
    '","base64"))';
  process.env.NODE_EXTRA_CA_CERTS = f.data + "/cert";
  const start = Date.now();
  const field = launch(
    t,
    "--import",
    "data:text/javascript," + encodeURIComponent(flat),
    "../interface/dev/field.js",
    f.dir,
    f.data,
  );
  launch(
    t,
    "--import",
    "data:text/javascript," + encodeURIComponent(flat),
    "../interface/dev/field.js",
    f.dir,
    f.data,
    "Drover",
  );
  const feeds = launch(t, "../interface/dev/feeds.js", f.url);
  while (Date.now() - start < 12000 && field.child.exitCode === null && feeds.child.exitCode === null) {
    const { assets, observations = [], plugins = [] } = f.desk.picture();
    const fixes = assets.filter((a) => a.reports.some((r) => r.report === "position"));
    const sources = new Set(observations.map((o) => o.measurement.sourceId));
    if (fixes.length === 9 && plugins.length === 2 && plugins.every((p) => sources.has(p.id))) {
      assert.deepEqual(fixes.map((a) => a.name).sort(), names.sort());
      const scout = fixes.find((a) => a.name === "Scout");
      const position = (a) => a.reports.find((r) => r.report === "position").position;
      await f.asset(
        (a) =>
          position(a).latitude !== position(scout).latitude ||
          position(a).longitude !== position(scout).longitude,
        scout.id,
      );
      console.log({
        names,
        feeds: plugins.map((p) => p.name),
        sources: [...sources],
        changedPosition: true,
        ms: Date.now() - start,
      });
      return;
    }
    await sleep(100);
  }
  console.log(
    f.desk.picture().assets.map((a) => a.name),
    f.desk.picture().plugins?.map((p) => p.name),
  );
  assert.fail("Missing development participants");
});
