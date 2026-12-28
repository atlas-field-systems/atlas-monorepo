import { join } from "node:path";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { connect, login, resume, ValidationError } from "@atlas-field-systems/client";
import { fixture } from "./fixture.js";
import sharp from "sharp";
import { writeArrayBuffer } from "geotiff";
import examples from "../../protocol/examples/observations.json" with { type: "json" };

const desk = { kind: "interface", deviceId: "west", name: "Desk" };
const settings = {
  requestId: "maps",
  selection: {
    tiles: { provider: "openfreemap", key: "private-key" },
    terrain: { provider: "mapterhorn" },
  },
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
  assert.deepEqual(await gateway.setMapProviders(settings), {
    type: "refused",
    requestId: "maps",
    reason: "Only an Admin can do this.",
  });
  assert.equal((await admin.mapProviders()).tiles.keySet, false);
  const after = admin.activityCount;
  const reply = await admin.setMapProviders(settings);
  assert.equal(reply.type, "accepted");
  assert.equal(reply.requestId, "maps");
  const saved = reply.providers;
  const [event] = await admin.activity({ run: admin.run, after, through: after + 1 });
  assert.equal(event.type, "providersSelected");
  assert.equal(event.actor.id, admin.session.id);
  assert.ok(event.decidedAt);
  assert.doesNotMatch(JSON.stringify(event), /key/i);
  assert.equal(admin.activityCount, after + 1);
  assert.deepEqual(saved, {
    tiles: { provider: "openfreemap", keySet: true },
    terrain: { provider: "mapterhorn", keySet: false },
  });
  await assert.rejects(admin.setMapProviders({ ...settings, requestId: "" }), ValidationError);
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
    (
      await next.setMapProviders({
        ...settings,
        selection: { ...settings.selection, tiles: { provider: "openfreemap", key: null } },
      })
    ).providers.tiles.keySet,
    false,
  );
});

const vector = Uint8Array.from([
  26, 17, 10, 4, 114, 111, 97, 100, 18, 7, 24, 1, 34, 3, 9, 2, 2, 120, 2,
]);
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
    assert.deepEqual(await reader.setMapProviders(settings), {
      type: "refused",
      requestId: "maps",
      reason: "Only an Admin can do this.",
    });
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

const outline = { west: -100.5001, east: -100.4999, south: 38.4999, north: 38.5001 };
const selectArea = (client, bounds = outline) =>
  client.request({ type: "selectArea", requestId: "area", outline: bounds });

test("Only an Admin selects an area and everyone sees the same outline", async (t) => {
  const f = fixture(t);
  const password = "local password";
  const { url } = await f.start(true, {
    mode: "normal",
    initialAdmin: { username: "admin", password },
  });
  const sign = async (role) => resume(url, role, await login(url, role, password));
  const admin = await sign("admin");
  t.after(admin.close);
  const readers = [];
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
    assert.equal((await selectArea(reader)).type, "refused");
    readers.push(reader);
  }
  await assert.rejects(
    selectArea(admin, { ...outline, east: "private-value" }),
    (error) =>
      error instanceof ValidationError &&
      /outline.east/.test(error.message) &&
      !error.message.includes("private-value"),
  );
  assert.equal((await selectArea(admin, { ...outline, east: outline.west })).type, "refused");
  assert.equal(admin.picture().area, undefined);
  const seen = readers.map((reader) => new Promise((resolve) => reader.watchArea(resolve)));
  assert.equal((await selectArea(admin)).type, "accepted");
  for (const area of await Promise.all(seen))
    assert.deepEqual(area, { outline, status: "downloading", percent: 0 });
  const events = readFileSync(join(f.data, admin.run + ".jsonl"), "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse);
  const selections = events.filter((e) => e.type === "areaSelected");
  assert.equal(selections.length, 1);
  assert.equal(selections[0].actor.id, admin.session.id);
});

async function provider(items = []) {
  const source = await surface();
  return async (url) => {
    if (url.endsWith("planet")) return Response.json({ tiles: [url + "/edition/{z}/{x}/{y}.pbf"] });
    if (url.endsWith(".pbf")) return new Response(vector);
    if (url.endsWith("download_urls.json")) return Response.json({ items });
    if (url.endsWith(".mvt")) return new Response(Buffer.from(surveyCoverage, "base64"));
    if (url.endsWith(".webp")) return new Response(source);
    throw Error(url);
  };
}

function untilArea(client, status) {
  return new Promise((resolve) => {
    if (client.picture().area?.status === status) return resolve(client.picture().area);
    const stop = client.watchArea((area) => {
      if (area.status === status) {
        stop();
        resolve(area);
      }
    });
  });
}

test("Offline area includes lower zooms, regional edges and parents under survey holes", async (t) => {
  const f = fixture(t);
  const region = { min_lon: -100.5, max_lon: -100, min_lat: 38, max_lat: 39, max_zoom: 18 };
  const serve = await provider([region]);
  let offline = false;
  const misses = [];
  const mapFetch = async (url) => {
    if (offline) {
      misses.push(url);
      throw Error("Offline");
    }
    if (url.endsWith("/18/57891/100652.webp")) return new Response(null, { status: 404 });
    return serve(url);
  };
  const { url } = await f.start(true, { mapFetch });
  const admin = await connect(url, desk);
  t.after(admin.close);
  const bounds = { ...outline, west: -100.502, east: -100.498 };
  await selectArea(admin, bounds);
  const ready = await untilArea(admin, "ready");
  assert.deepEqual(ready, { outline: bounds, status: "ready", percent: 100 });
  offline = true;
  const gateway = await connect(url, { kind: "gateway", name: "North" });
  t.after(gateway.close);
  assert.deepEqual(gateway.picture().area, ready);
  for (let z = 0; z <= 14; z++)
    assert.deepEqual(await gateway.vectorTile(z, 3618 >> (14 - z), 6290 >> (14 - z)), vector);
  for (let z = 0; z <= 18; z++)
    assert.equal((await gateway.terrainTile(z, 57890 >> (18 - z), 100652 >> (18 - z)))[0], 137);
  await assert.rejects(gateway.terrainTile(18, 57891, 100652), /404/);
  for (const longitude of [-100.502, -100.5, -100.498])
    assert.equal(await gateway.heightAt({ latitude: 38.5, longitude }), 100.5);
  assert.deepEqual(misses, []);
});

test("Failure stops work through Run turnover. Restart fetches only missing tiles and preserves progress", async (t) => {
  const f = fixture(t);
  const serve = await provider();
  const calls = [];
  const failedTile = "https://tiles.mapterhorn.com/11/452/786.webp";
  const mapFetch = async (url) => {
    calls.push(url);
    if (url === failedTile) throw Error("Offline");
    return serve(url);
  };
  const core = await f.start(true, { mapFetch });
  const admin = await connect(core.url, desk);
  t.after(admin.close);
  await selectArea(admin);
  const failed = await untilArea(admin, "failed");
  assert.ok(failed.percent > 0 && failed.percent < 100);
  assert.equal(calls.at(-1), failedTile);
  await core.endRun(admin.run);
  const next = await connect(core.url, desk);
  t.after(next.close);
  assert.deepEqual(next.picture().area, failed);
  assert.equal(calls.filter((url) => url === failedTile).length, 1);
  next.close();
  const resumed = [];
  const restart = await f.restart({
    mapFetch: async (url) => {
      resumed.push(url);
      return serve(url);
    },
  });
  const reader = await connect(restart.url, desk);
  t.after(reader.close);
  assert.equal(reader.run, next.run);
  assert.ok(reader.picture().area.percent >= failed.percent);
  const ready = await untilArea(reader, "ready");
  assert.deepEqual(
    resumed.filter((url) => !url.endsWith(".mvt")),
    [failedTile, "https://tiles.mapterhorn.com/12/904/1572.webp"],
  );
  await restart.endRun(reader.run, { stop: true });
  const fresh = await connect((await f.restart()).url, desk);
  t.after(fresh.close);
  assert.deepEqual(fresh.picture().area, ready);
  assert.equal(await fresh.heightAt({ latitude: 38.5, longitude: -100.5 }), 100.5);
});

test("OpenFreeMap waits for tile 3000 before continuing automatically, with bounded progress", async (t) => {
  const f = fixture(t);
  const serve = await provider();
  const boundary = Promise.withResolvers();
  const release = Promise.withResolvers();
  const vectors = new Set();
  let terrain = 0;
  const mapFetch = async (url) => {
    if (url.endsWith(".pbf")) {
      vectors.add(url);
      if (vectors.size === 3000) {
        boundary.resolve();
        await release.promise;
      }
    }
    if (url.endsWith(".webp")) terrain++;
    return serve(url);
  };
  const { url } = await f.start(true, { mapFetch });
  const admin = await connect(url, desk);
  t.after(admin.close);
  const gateway = await connect(url, { kind: "gateway", name: "North" });
  t.after(gateway.close);
  const changes = [];
  gateway.watchArea((area) => changes.push(area));
  await selectArea(admin, { west: 0, south: 0, east: 1.05, north: 1.05 });
  await boundary.promise;
  const joining = await connect(url, { kind: "plugin", installationId: "local", name: "Local" });
  t.after(joining.close);
  assert.equal(vectors.size, 3000);
  assert.equal(joining.picture().area.status, "downloading");
  release.resolve();
  const ready = await untilArea(gateway, "ready");
  assert.equal(vectors.size, 3185);
  assert.equal(terrain, 233);
  assert.deepEqual(
    changes.map((a) => a.percent),
    Array.from({ length: 101 }, (_, i) => i),
  );
  const entries = readFileSync(join(f.data, admin.run + ".jsonl"), "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.deepEqual(
    entries.filter((e) => e.area).map((e) => e.area),
    changes,
  );
  assert.deepEqual(await untilArea(joining, "ready"), ready);
});

test("Overlapping regional archives count each XYZ once and replacement retains both caches", async (t) => {
  const region = { min_lon: -101, max_lon: -100, min_lat: 38, max_lat: 39, max_zoom: 18 };
  const serve = await provider([region, { ...region, max_zoom: 16 }]);
  let offline = false;
  const { url } = await fixture(t).start(true, {
    mapFetch: async (url) => {
      if (offline) throw Error("Offline");
      return serve(url);
    },
  });
  const admin = await connect(url, desk);
  t.after(admin.close);
  const updates = [];
  const stop = admin.watchArea((a) => updates.push(a));
  await selectArea(admin);
  await untilArea(admin, "ready");
  stop();
  // One vector per zoom 0..14 and one terrain tile per zoom 0..18.
  assert.equal(updates.length, 1 + 15 + 19);
  const replacement = { ...outline, west: 20.01, east: 20.011 };
  await selectArea(admin, replacement);
  await untilArea(admin, "ready");
  offline = true;
  const other = await connect(url, { ...desk, deviceId: "east" });
  t.after(other.close);
  assert.deepEqual(other.picture().area, { outline: replacement, percent: 100, status: "ready" });
  assert.deepEqual(await other.vectorTile(14, 3618, 6290), vector);
  assert.equal(await other.heightAt({ latitude: 38.5, longitude: -100.5 }), 100.5);
  assert.equal(await other.heightAt({ latitude: 38.5, longitude: 20.01 }), 100.5);
});

test("An interrupted selection resumes in the same Run without repeating cached vectors or progress", async (t) => {
  const f = fixture(t);
  const serve = await provider();
  const interrupted = Promise.withResolvers();
  const pending = Promise.withResolvers();
  const mapFetch = async (url) => {
    if (url.endsWith("/14/3618/6290.pbf")) {
      interrupted.resolve();
      return pending.promise;
    }
    return serve(url);
  };
  const core = await f.start(true, { mapFetch });
  const admin = await connect(core.url, desk);
  t.after(admin.close);
  await selectArea(admin);
  await interrupted.promise;
  admin.close();
  await core.close();
  pending.reject(Error("Connection lost"));
  const vectors = [];
  const restarted = await f.restart({
    mapFetch: async (url) => {
      if (url.endsWith(".pbf")) vectors.push(url);
      return serve(url);
    },
  });
  const next = await connect(restarted.url, desk);
  t.after(next.close);
  assert.equal(next.run, admin.run);
  await untilArea(next, "ready");
  assert.deepEqual(vectors, ["https://tiles.openfreemap.org/planet/edition/14/3618/6290.pbf"]);
  const entries = readFileSync(join(f.data, next.run + ".jsonl"), "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.equal(entries.filter((e) => e.type === "areaSelected").length, 1);
  assert.ok(!entries.some((e) => e.type === "areaFailed"));
  const progress = entries.filter((e) => e.type === "areaProgress").map((e) => e.area.percent);
  assert.ok(progress.every((percent, i) => percent > (progress[i - 1] ?? 0)));
  assert.equal(progress.at(-1), 100);
});

test("Reselection clears failure and an older download cannot change the new outline", async (t) => {
  const serve = await provider();
  const blocked = Promise.withResolvers();
  const stale = Promise.withResolvers();
  let attempts = 0;
  const { url } = await fixture(t).start(true, {
    mapFetch: async (url) => {
      if (url.endsWith("/14/3618/6290.pbf")) {
        if (++attempts === 1) return new Response(null, { status: 503 });
        blocked.resolve();
        return stale.promise;
      }
      return serve(url);
    },
  });
  const admin = await connect(url, desk);
  t.after(admin.close);
  await selectArea(admin);
  await untilArea(admin, "failed");
  await selectArea(admin);
  await blocked.promise;
  const replacement = { ...outline, west: 20.01, east: 20.011 };
  await selectArea(admin, replacement);
  const ready = await untilArea(admin, "ready");
  stale.reject(Error("Old selection"));
  const late = await connect(url, { kind: "gateway", name: "East" });
  t.after(late.close);
  assert.deepEqual(ready.outline, replacement);
  assert.deepEqual(late.picture().area, ready);
  assert.equal(attempts, 2);
});

test("Blank map coordinates never request terrain at zero", async (t) => {
  const asked = [];
  const core = await fixture(t).start(true, {
    heightAt: async (point) => {
      asked.push(point);
      return 0;
    },
  });
  const url = core.url + "/runs/" + core.inspectRun().run + "/maps/height?";
  for (const query of ["latitude=%20&longitude=0", "latitude=0&longitude=%09"])
    assert.equal((await fetch(url + query)).status, 400);
  assert.deepEqual(asked, []);
  assert.equal((await fetch(url + "latitude=0&longitude=0")).status, 200);
});

test("Terrain retries invalid indexes and replaces a broken cached copy", async (t) => {
  const f = fixture(t);
  const serve = await provider();
  const folder = join(f.data, "maps/mapterhorn");
  const file = join(folder, "download_urls.json");
  const point = { latitude: 38.5, longitude: -100.5 };
  let calls = 0;
  const mapFetch = async (url) => {
    if (url.endsWith("download_urls.json")) {
      calls++;
      if (calls === 1) return new Response("bad");
      if (calls === 2) return Response.json({ items: [{}] });
    }
    return serve(url);
  };
  const admin = await connect((await f.start(true, { mapFetch })).url, desk);
  t.after(admin.close);
  for (let i = 0; i < 2; i++) {
    await assert.rejects(admin.heightAt(point), /503/);
    assert.equal(existsSync(file), false);
  }
  mkdirSync(folder, { recursive: true });
  writeFileSync(file, "broken");
  const next = await connect((await f.restart({ mapFetch })).url, desk);
  t.after(next.close);
  assert.equal(await next.heightAt(point), 100.5);
  assert.equal(calls, 3);
  assert.deepEqual(JSON.parse(readFileSync(file)), { items: [] });
});

test("A successful HTML response cannot populate vector cache or finish an area", async (t) => {
  const f = fixture(t);
  const serve = await provider();
  let invalid = true;
  const mapFetch = (url) =>
    invalid && url.endsWith(".pbf") ? new Response("<html>unavailable</html>") : serve(url);
  const { url } = await f.start(true, { mapFetch });
  const admin = await connect(url, desk);
  t.after(admin.close);
  await assert.rejects(admin.vectorTile(0, 0, 0), /503/);
  const folder = join(f.data, "maps/openfreemap/0/0");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "0.pbf"), "<html>unavailable</html>");
  await selectArea(admin);
  assert.equal((await untilArea(admin, "failed")).percent, 0);
  assert.equal(existsSync(join(folder, "0.pbf")), false);
  invalid = false;
  await selectArea(admin);
  assert.equal((await untilArea(admin, "ready")).percent, 100);
  invalid = true;
  assert.deepEqual(await admin.vectorTile(0, 0, 0), vector);
});

test("OpenFreeMap counts zero-byte tiles toward readiness and serves them offline", async (t) => {
  const f = fixture(t);
  const serve = await provider();
  const empty = new Uint8Array();
  let tile = new Uint8Array([0x1a, 0x80]); // Truncated layer length.
  const mapFetch = async (url) => (url.endsWith(".pbf") ? new Response(tile) : serve(url));
  const { url } = await f.start(true, { mapFetch });
  const admin = await connect(url, desk);
  t.after(admin.close);
  await assert.rejects(admin.vectorTile(0, 0, 0), /503/);
  await selectArea(admin);
  assert.equal((await untilArea(admin, "failed")).percent, 0);

  tile = empty;
  assert.deepEqual(await admin.vectorTile(0, 0, 0), empty);
  await selectArea(admin);
  assert.equal((await untilArea(admin, "ready")).percent, 100);
  const offline = await connect((await f.restart()).url, desk);
  t.after(offline.close);
  assert.deepEqual(await offline.vectorTile(0, 0, 0), empty);
  assert.deepEqual(await offline.vectorTile(14, 3618, 6290), empty);
});
