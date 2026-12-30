import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

// Run the calculation without starting the live connection or the map.
const { outputFiles: [bundle] } = await build({
  entryPoints: [import.meta.dirname + "/../src/tracks.ts"], bundle: true, write: false, format: "esm",
  plugins: [{
    name: "no-map",
    setup(build) {
      build.onLoad({ filter: /\/seen\.ts$/ }, () => ({ contents: "export function useSeen() {}" }));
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
  const [initial] = tracksOf([fix, bearing(1)]);
  assert.equal(initial.from.length, 2);
  const [later] = tracksOf([fix, bearing(31)]);
  assert.equal(later.time, 31_000);
  assert.deepEqual(later.position, position);
  assert.equal(later.accuracy, 2);

  const recent = sighting("A3", 60, point(2));
  const direction = bearing(61);
  assert.deepEqual(tracksOf([fix, direction, recent]).map(t => t.from), [[fix], [recent, direction]]);
  assert.deepEqual(tracksOf([bearing(1), recent])[0].from, [recent]);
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
