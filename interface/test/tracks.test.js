import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

// Use one Run for the calculation, without starting the live connection or the map.
const { outputFiles: [bundle] } = await build({
  entryPoints: [import.meta.dirname + "/../src/tracks.ts"], bundle: true, write: false, format: "esm",
  plugins: [{
    name: "one-run",
    setup(build) {
      build.onLoad({ filter: /\/core\.ts$/ }, () => ({ contents: 'export const usePicture = { getState: () => ({ run: "test" }) };' }));
      build.onLoad({ filter: /\/seen\.ts$/ }, () => ({ contents: "export function useSeen() {}" }));
    },
  }],
});
const { tracksOf } = await import("data:text/javascript;base64," + Buffer.from(bundle.contents).toString("base64"));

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
});
