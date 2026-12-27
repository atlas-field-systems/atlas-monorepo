import test from "node:test";
import assert from "node:assert/strict";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { fromFile } from "geotiff";
import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { connect } from "@atlas-field-systems/client";
import sharp from "sharp";
import { fixture } from "../test/fixture.js";

test("Live OpenFreeMap and Mapterhorn over TLS against NASADEM_HGT_n25e028", async (t) => {
  const ca = getCACertificates();
  const f = fixture(t);
  setDefaultCACertificates([...ca, f.tls.cert]);
  let survey;
  const { url } = await f.start(true, {
    mapFetch: async (url) => {
      const response = await fetch(url);
      console.log(response.status, url);
      if (url.endsWith("/18/137261/91774.webp")) survey = await response.clone().arrayBuffer();
      return response;
    },
  });
  const client = await connect(url, { kind: "interface", deviceId: "check", name: "Comparison" });
  t.after(client.close);
  const vector = await client.vectorTile(12, 2144, 1433);
  assert.ok(Object.keys(new VectorTile(new PbfReader(vector)).layers).length);
  const dem = await fromFile(process.env.NASADEM);
  t.after(() => dem.close());
  const image = await dem.getImage();
  assert.equal(image.getWidth(), 3601);
  for (const [latitude, longitude] of [
    [25.9, 28.3],
    [25.9, 28.8],
    [25.8, 28.3],
    [25.75, 28.35],
    [25.65, 28.5],
  ]) {
    const x = Math.round((longitude - 28) * 3600),
      y = Math.round((26 - latitude) * 3600);
    const patch = await image.readRasters({
      window: [x - 3, y - 3, x + 4, y + 4],
      interleave: true,
    });
    const reference = patch[24];
    assert.ok(Math.max(...patch) - Math.min(...patch) <= 3);
    const height = await client.heightAt({ latitude, longitude });
    const difference = height - reference;
    console.log({ latitude, longitude, reference, height, difference });
    assert.ok(Math.abs(difference) < 5);
  }
  const swiss = await client.heightAt({ latitude: 47.4, longitude: 8.5 });
  console.log({ swiss });
  assert.ok(Number.isFinite(swiss));
  assert.ok(survey);
  const png = await client.terrainTile(18, 137261, 91774);
  assert.deepEqual(await sharp(png).raw().toBuffer(), await sharp(survey).raw().toBuffer());
  assert.equal(await client.heightAt({ latitude: 0, longitude: 0 }), 0);
});
