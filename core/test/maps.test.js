import { join } from "node:path";
import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { connect, login, resume } from "@atlas-field-systems/client";
import { fixture } from "./fixture.js";
import sharp from "sharp";
import { writeArrayBuffer } from "geotiff";
import examples from "../../protocol/examples/observations.json" with { type: "json" };

const desk = { kind: "interface", deviceId: "west", name: "Desk" };
const settings = {
  tiles: { provider: "openfreemap", key: "private-key" },
  terrain: { provider: "mapterhorn" },
};
test("Map credits are public to connections, provider keys and setup stay private across Runs", async (t) => {
  const f = fixture(t);
  const { url } = await f.start();
  const admin = await connect(url, desk);
  t.after(admin.close);
  const gateway = await connect(url, { kind: "gateway", name: "North" });
  t.after(gateway.close);
  const info = await gateway.mapInfo();
  assert.deepEqual(
    info.tiles.credits.map((c) => c.name),
    ["OpenFreeMap", "© OpenMapTiles", "OpenStreetMap"],
  );
  assert.equal(info.terrain.credits[0].url, "https://mapterhorn.com/attribution");
  assert.doesNotMatch(JSON.stringify(info), /key/i);
  await assert.rejects(gateway.mapProviders(), /403/);
  await assert.rejects(gateway.setMapProviders(settings), /403/);
  assert.equal((await admin.mapProviders()).tiles.keySet, false);
  const saved = await admin.setMapProviders(settings);
  assert.deepEqual(saved, {
    tiles: { provider: "openfreemap", keySet: true },
    terrain: { provider: "mapterhorn", keySet: false },
  });
  await assert.rejects(admin.setMapProviders({ ...settings, tiles: { provider: "other" } }));
  assert.equal(
    (await admin.request({ type: "endRun", run: admin.run, requestId: "end" })).type,
    "accepted",
  );
  for (const file of readdirSync(f.data, { recursive: true }).filter((name) =>
    /\.(jsonl|log)$/.test(name),
  )) {
    assert.doesNotMatch(readFileSync(join(f.data, file), "utf8"), /private-key/);
  }
  const next = await connect((await f.restart()).url, desk);
  t.after(next.close);
  assert.notEqual(next.run, admin.run);
  assert.deepEqual(await next.mapProviders(), saved);
  assert.equal(
    (await next.setMapProviders({ ...settings, tiles: { provider: "openfreemap", key: null } }))
      .tiles.keySet,
    false,
  );
});

const vector = Uint8Array.from([26, 10, 10, 4, 114, 111, 97, 100, 18, 0, 120, 2]);
test("OpenFreeMap follows TileJSON on a miss and shares cached vector bytes offline after Run turnover", async (t) => {
  const f = fixture(t);
  const requests = [];
  const mapFetch = async (url) => {
    requests.push(url);
    if (url === "https://tiles.openfreemap.org/planet")
      return Response.json({ tiles: [url + "/edition/{z}/{x}/{y}.pbf"] });
    return new Response(vector);
  };
  const { url } = await f.start(true, { mapFetch });
  const admin = await connect(url, desk);
  t.after(admin.close);
  await admin.setMapProviders(settings);
  assert.deepEqual(await admin.vectorTile(14, 37, 45), vector);
  assert.deepEqual(requests, [
    "https://tiles.openfreemap.org/planet",
    "https://tiles.openfreemap.org/planet/edition/14/37/45.pbf",
  ]);
  await assert.rejects(admin.vectorTile(14, 16384, 1), /400/);
  await admin.request({ type: "endRun", run: admin.run, requestId: "end" });
  admin.close();
  const plugin = await connect((await f.restart()).url, {
    kind: "plugin",
    name: "Local",
    installationId: "test",
  });
  t.after(plugin.close);
  assert.deepEqual(await plugin.vectorTile(14, 37, 45), vector);
  await assert.rejects(plugin.vectorTile(14, 37, 46), /503/);
});

// Mapterhorn coverage 12/2372/1747 and 12/904/1572 (GLO-30 only and overlapping US surveys).
const borderCoverage =
  "Gp4BCghjb3ZlcmFnZRIYCAoSAgAAGAMiDgl/fxqAQgAAgEL/QQAPEiUIChICAAEYAyIbCX9/OoBCAACiFY8p7AU/DSs5gQH1BoEXpgMPEiQIChICAAIYAyIaCX9/OoBCAACgFb8p6gU7PXn3Bg8J+RaoAw8aBnNvdXJjZSIHCgVnbG8zMCIHCgV1czFlYSIMCgp1c2dzM2RlcDEzKIAgeAI=";
const globalCoverage =
  "GjoKCGNvdmVyYWdlEhgIChICAAAYAyIOCX9/GoBCAACAQv9BAA8aBnNvdXJjZSIHCgVnbG8zMCiAIHgC";
const surveyCoverage =
  "GoUBCghjb3ZlcmFnZRIYCAoSAgAAGAMiDgl/fxqAQgAAgEL/QQAPEhgIChICAAEYAyIOCX9/GoBCAACAQv9BAA8SGAgKEgIAAhgDIg4Jf38agEIAAIBC/0EADxoGc291cmNlIgcKBWdsbzMwIgcKBXVzMWdiIgwKCnVzZ3MzZGVwMTMogCB4Ag==";
async function surface() {
  return sharp({
    create: { width: 512, height: 512, channels: 3, background: { r: 128, g: 100, b: 128 } },
  })
    .webp({ lossless: true })
    .toBuffer();
}
test("Convert GLO-30 pixels with both NGA grids, leave regional surveys untouched at zoom 18", async (t) => {
  const source = await surface();
  const calls = [];
  const mapFetch = async (url) => {
    calls.push(url);
    if (url.endsWith(".webp")) return new Response(source);
    if (url.endsWith("/12/802/1672.mvt"))
      return new Response(Buffer.from(borderCoverage, "base64"));
    if (url.endsWith(".mvt"))
      return new Response(
        Buffer.from(url.includes("/14/") ? surveyCoverage : globalCoverage, "base64"),
      );
    const value = {
      "https://cdn.proj.org/us_nga_egm08_25.tif": -8.25,
      "https://cdn.proj.org/us_nga_egm96_15.tif": -12,
    }[url];
    return new Response(
      writeArrayBuffer(new Float32Array(12).fill(value), { width: 4, height: 3 }),
    );
  };
  const { url } = await fixture(t).start(true, { mapFetch });
  const admin = await connect(url, desk);
  t.after(admin.close);
  async function pixel(...xyz) {
    const image = sharp(await admin.terrainTile(...xyz));
    assert.equal((await image.metadata()).format, "png");
    return [...(await image.raw().toBuffer()).subarray(0, 3)];
  }
  assert.deepEqual(await pixel(18, 57890, 100652), [128, 100, 128]);
  assert.deepEqual(calls, [
    "https://tiles.mapterhorn.com/18/57890/100652.webp",
    "https://single-archive-tiles.mapterhorn.com/coverage/14/3618/6290.mvt",
  ]);
  assert.deepEqual(await pixel(12, 2372, 1747), [128, 104, 64]);
  // One coverage tile straddles the US survey boundary with Mexico.
  const mixed = await sharp(await admin.terrainTile(12, 802, 1672))
    .raw()
    .toBuffer();
  assert.deepEqual([...mixed.subarray(0, 3)], [128, 100, 128]);
  assert.deepEqual([...mixed.subarray(-3)], [128, 104, 64]);
});

test("Full-detail heights and camera bearings use the same cached Terrarium surface offline", async (t) => {
  const f = fixture(t);
  // A ten-metre step east crosses from column 273 to column 283 at zoom 16.
  const raw = await sharp(await surface())
    .raw()
    .toBuffer();
  for (let i = 0; i < 512 * 512; i++) if (i % 512 >= 280) raw[3 * i + 1] = 110;
  const source = await sharp(raw, { raw: { width: 512, height: 512, channels: 3 } })
    .webp({ lossless: true })
    .toBuffer();
  const calls = [];
  const mapFetch = async (url) => {
    calls.push(url);
    if (url.endsWith("download_urls.json"))
      return Response.json({
        items: [{ min_lon: -101, max_lon: -100, min_lat: 38, max_lat: 39, max_zoom: 17 }],
      });
    if (url.endsWith(".mvt")) return new Response(Buffer.from(surveyCoverage, "base64"));
    if (url.endsWith("/17/28945/50326.webp")) return new Response(null, { status: 404 });
    if (url.endsWith("/16/14472/25163.webp")) return new Response(source);
    throw Error(url);
  };
  const origin = { latitude: 38.5, longitude: -100.5 };
  const { url } = await f.start(true, { mapFetch });
  const admin = await connect(url, desk);
  t.after(admin.close);
  assert.equal(await admin.heightAt(origin), 100.5);
  assert.equal(calls.length, 4);
  await admin.request({ type: "endRun", run: admin.run, requestId: "end" });
  admin.close();
  const next = await f.restart();
  const north = await connect(next.url, { kind: "gateway", name: "North" });
  t.after(north.close);
  const height = await north.heightAt(origin);
  assert.equal(height, 100.5);
  const asset = {
    name: "Scout",
    description: {
      type: "rover",
      commands: [],
      reports: ["observation"],
      settings: [],
      limits: {},
    },
    availableCommands: [],
  };
  assert.equal(
    (await north.request({ type: "register", requestId: "reg", asset })).type,
    "accepted",
  );
  const east = await north.heightAt({ ...origin, longitude: -100.499885 });
  assert.equal(east, 110.5);
  const location = {
    form: "bearing",
    origin: { ...origin, altitude: (height + east) / 2 },
    bearing: 90,
    maxRange: 50,
    uncertainty: { bearingError: 1 },
  };
  const done = Promise.withResolvers();
  const outlines = [];
  north.watchObservation("A1", 12, (s) => {
    outlines.push(s.region.outline.coordinates[0]);
    if (outlines.length === 2) done.resolve();
  });
  const measurement = { ...examples[0], sourceId: "A1", location };
  assert.equal(
    (
      await north.request({
        type: "report",
        requestId: "r",
        reportId: "o",
        assetId: "A1",
        measurement,
      })
    ).type,
    "accepted",
  );
  await done.promise;
  assert.notDeepEqual(outlines[0][1], [-100.5, 38.5]);
  // Midway between the two queried heights, the east ray ends five metres out.
  const [longitude, latitude] = outlines[1][2];
  assert.ok(Math.abs(longitude - -100.49994266) < 0.0000001);
  assert.ok(Math.abs(latitude - 38.5) < 0.0000001);
});

test("Every authenticated role can read maps and terrain. Only Admins see key status or change providers", async (t) => {
  const source = await surface();
  const f = fixture(t);
  const password = "local password";
  const mapFetch = async (url) => {
    if (url.endsWith("planet")) return Response.json({ tiles: [url + "/edition/{z}/{x}/{y}.pbf"] });
    if (url.endsWith(".pbf")) return new Response(vector);
    if (url.endsWith("download_urls.json")) return Response.json({ items: [] });
    if (url.endsWith(".mvt")) return new Response(Buffer.from(surveyCoverage, "base64"));
    return new Response(source);
  };
  const { url } = await f.start(true, {
    mode: "normal",
    initialAdmin: { username: "admin", password },
    mapFetch,
  });
  const sign = async (role) => resume(url, role, await login(url, role, password));
  const admin = await sign("admin");
  t.after(admin.close);
  assert.equal((await fetch(url + "/runs/" + admin.run + "/maps")).status, 401);
  await admin.setMapProviders(settings);
  assert.equal((await admin.mapProviders()).tiles.keySet, true);
  for (const role of ["observer", "operator", "gateway", "plugin"]) {
    let reader;
    if (role === "gateway" || role === "plugin") {
      const { key } = await admin.request({
        type: "createKey",
        requestId: role,
        label: role,
        kind: role,
      });
      reader = await connect(url, { kind: role, name: role, key });
    } else {
      await admin.request({
        type: "createAccount",
        requestId: role,
        role,
        username: role,
        password,
      });
      reader = await sign(role);
    }
    t.after(reader.close);
    await assert.rejects(reader.mapProviders(), /403/);
    await assert.rejects(reader.setMapProviders(settings), /403/);
    assert.doesNotMatch(JSON.stringify(await reader.mapInfo()), /key/i);
    assert.deepEqual(await reader.vectorTile(12, 904, 1572), vector);
    assert.equal((await reader.terrainTile(12, 904, 1572))[0], 137);
    assert.equal(await reader.heightAt({ latitude: 38.5, longitude: -100.5 }), 100.5);
  }
});

test("A terrain tile fetched before disconnect also answers the first height query offline", async (t) => {
  const f = fixture(t);
  const source = await surface();
  const { url } = await f.start(true, {
    mapFetch: async (url) =>
      url.endsWith(".mvt")
        ? new Response(Buffer.from(surveyCoverage, "base64"))
        : new Response(source),
  });
  const online = await connect(url, desk);
  t.after(online.close);
  const png = await online.terrainTile(16, 14472, 25163);
  online.close();
  const offline = await connect((await f.restart()).url, desk);
  t.after(offline.close);
  assert.deepEqual(await offline.terrainTile(16, 14472, 25163), png);
  assert.equal(await offline.heightAt({ latitude: 38.5, longitude: -100.5 }), 100.5);
});

test("Mapterhorn's empty ocean coverage preserves its zero Terrarium heights", async (t) => {
  const ocean = await sharp({
    create: { width: 512, height: 512, channels: 3, background: { r: 128, g: 0, b: 0 } },
  })
    .webp({ lossless: true })
    .toBuffer();
  const { url } = await fixture(t).start(true, {
    mapFetch: async (url) => {
      if (url.endsWith(".mvt")) return new Response(null, { status: 204 });
      if (url.endsWith(".webp")) return new Response(ocean);
      throw Error(url);
    },
  });
  const admin = await connect(url, desk);
  t.after(admin.close);
  const pixels = await sharp(await admin.terrainTile(12, 2048, 2048))
    .raw()
    .toBuffer();
  assert.deepEqual([...pixels.subarray(0, 3)], [128, 0, 0]);
});

test("Core keeps invalid heights out of HTTPS replies", async (t) => {
  const { url } = await fixture(t).start(true, { heightAt: async () => NaN });
  const admin = await connect(url, desk);
  t.after(admin.close);
  await assert.rejects(admin.heightAt({ latitude: 0, longitude: 0 }), /503/);
});
