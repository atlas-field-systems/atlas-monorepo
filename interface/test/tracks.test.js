import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

// Run the calculation without starting the live connection or the map.
const { outputFiles: [bundle] } = await build({
  entryPoints: [import.meta.dirname + "/../src/tracks.ts"], bundle: true, write: false, format: "esm",
  plugins: [{
    name: "no-map",
    setup(build) {
      build.onLoad({ filter: /\/seen\.ts$/ }, () => ({ contents: `
        export function useSeen() {}
        export function openReports() {}
        export const useReports = { getState: () => ({}) };
      ` }));
    },
  }],
});
const url = "data:text/javascript;base64," + Buffer.from(bundle.contents).toString("base64");
const { tracksOf } = await import(url);

function sighting(sourceId, seconds, location) {
  const observedAt = new Date(seconds * 1000).toISOString();
  return { measurement: { sourceId, thread: 1, observedAt, classification: { kind: "rover" }, location } };
}
const position = { latitude: -35, longitude: 145, altitude: 12 };
const point = error => ({ form: "point", position, uncertainty: { latitudeError: error, longitudeError: error } });

test("Direction updates keep a Track at its last known position", () => {
  const fix = sighting("A1", 0, point(2));
  const bearing = seconds => ({
    ...sighting("A2", seconds, { form: "bearing" }),
    region: { outline: { coordinates: [[[144, -36], [146, -36], [145, -33], [144, -36]]] } },
  });
  const first = bearing(1);
  const [initial] = tracksOf([fix, first]);
  assert.equal(initial.from.length, 2);
  const [later] = tracksOf([fix, bearing(31)], { "A2.1": [first] });
  assert.equal(later.time, 31_000);
  assert.deepEqual(later.position, position);
  assert.equal(later.accuracy, 2);

  const confirmed = [sighting("A1", 10, point(2)), sighting("A3", 33, point(2))];
  const update = bearing(64);
  const [continued] = tracksOf([confirmed[0], update, confirmed[1]], { "A2.1": [first, update] });
  assert.deepEqual(continued.from, [...confirmed, update]);

  const recent = sighting("A3", 60, point(2));
  const direction = bearing(61);
  assert.deepEqual(tracksOf([fix, direction, recent]).map(t => t.from), [[fix], [recent, direction]]);
  assert.deepEqual(tracksOf([bearing(1), recent])[0].from, [recent]);
  assert.deepEqual(tracksOf([fix, bearing(3600)])[0].from, [fix]);
});

test("A bearing follows the newest matching Track and cannot revive another one", () => {
  const at = (source, seconds, latitude, longitude) => sighting(source, seconds, { ...point(2), position: { latitude, longitude } });
  const first = at("A1", 0, -35, 145);
  const second = at("A2", 10, -34.995, 145);
  const outside = at("A3", 20, -35, 145.001);
  const bearing = {
    ...sighting("A4", 21, { form: "bearing" }),
    region: { outline: { coordinates: [[[145, -35.01], [145.001, -34.99], [144.999, -34.99], [145, -35.01]]] } },
  };
  const tracks = tracksOf([first, second, outside, bearing]);
  assert.deepEqual(tracks.map(t => t.from), [[first, outside], [second, bearing]]);
  const inside = at("A3", 20, -35, 145);
  const updated = tracksOf([first, second, inside, bearing]);
  assert.deepEqual(updated.map(t => t.from), [[first, inside, bearing], [second]]);

  const shorter = {
    ...sighting("A4", 3600, { form: "bearing" }),
    region: { outline: { coordinates: [[[145, -35.01], [145.001, -34.999], [144.999, -34.999], [145, -35.01]]] } },
  };
  const later = tracksOf([first, second, outside, shorter], { "A4.1": [bearing, shorter] });
  assert.deepEqual(later.map(t => t.from), [[first, outside], [second]]);
});

test("An exact point and a range error rounded to zero both give finite Track positions", () => {
  const range = {
    form: "bearing-range", origin: position, bearing: 0, distance: 10,
    uncertainty: { bearingError: 1, distanceError: 0.2 },
  };
  for (const location of [point(0), range]) {
    const [track] = tracksOf([sighting("A3", 0, location)]);
    const latitude = location === range ? position.latitude + 10 / 111_320 : position.latitude;
    assert.ok(Math.abs(track.position.latitude - latitude) < 1e-10);
    assert.ok(Math.abs(track.position.longitude - position.longitude) < 1e-10);
    assert.equal(track.accuracy, 0);
  }
});

test("Live and late browsers agree when two sightings separate", async () => {
  const { tracksOf: live } = await import(url + "#live");
  const { tracksOf: late } = await import(url + "#late");
  const at = (source, seconds, latitude) => sighting(source, seconds, { ...point(10), position: { latitude, longitude: -81.88 } });
  const radar = at("A1", 0, 35.9), lens = at("A2", 1, 35.9001), other = at("A3", 1, 35.92);
  live([lens]);
  const close = live([radar, lens, other]);
  assert.deepEqual(close.map(t => t.from), [[radar, lens], [other]]);

  const moved = at("A2", 2, 35.91);
  const apart = [radar, moved, other];
  const split = live(apart);
  assert.deepEqual(split.map(t => t.from), [[radar], [moved], [other]]);
  assert.deepEqual(split, late(apart));
  assert.deepEqual(split[2], close[1]);
});
