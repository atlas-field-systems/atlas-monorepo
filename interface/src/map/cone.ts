// A camera knows its bearing and how far up or down it points, so its sighting is a cone through the air.
// The thing is somewhere on the ground that the cone lands on.
import { report, usePicture, type Sighting } from "../core";
import { offset, type Point } from "../geo";
import type { Corner, Piece } from "./solids";
import { sampler } from "./tiles";

export type Cone = {
  /** Degrees above the horizon, negative below it. */
  tilt: number;
  lens: Corner; rim: Corner[];
  /** The ground it lands on, and the spot in the middle. */
  landing: [number, number][]; middle: Point; reach: number;
};

/** Stand-in. Protocol's bearing has no elevation yet, so it comes from the source's own camera when that points the same way. */
function tiltOf({ measurement: { sourceId, sensor, location } }: Sighting) {
  if (location.form !== "bearing" || sensor !== "camera" && sensor !== "thermal") return;
  const asset = usePicture.getState().assets.find(a => a.id === sourceId);
  const camera = asset && report(asset, "camera");
  if (camera && Math.abs(camera.orientation.bearing - location.bearing) <= location.uncertainty.bearingError) return camera.orientation.elevation;
}

const radians = Math.PI / 180;
const cones = new WeakMap<Sighting, Cone>();
export function coneOf(sighting: Sighting): Cone | undefined {
  const known = cones.get(sighting);
  if (known) return known;
  const { location } = sighting.measurement;
  const tilt = tiltOf(sighting);
  if (tilt === undefined || location.form !== "bearing" || location.origin.altitude === undefined) return;
  const { origin, bearing, maxRange, uncertainty: { bearingError } } = location;
  const ground: [number, number][] = [-1, 0, 1].flatMap(side => [0, 0.25, 0.5, 0.75, 1].map((part): [number, number] => {
    const { latitude, longitude } = offset(origin, bearing + side * bearingError, part * maxRange);
    return [longitude, latitude];
  }));
  if (ground.some(([lng, lat]) => sampler.sample(lng, lat) === null)) return void sampler.prepare!(ground, new AbortController().signal);

  const lens = { ...origin, altitude: origin.altitude! };
  /** Follows one line of sight until the ground stops it. */
  function follow(turn: number, tilt: number) {
    const along = Math.cos(tilt * radians), up = Math.sin(tilt * radians);
    const at = (far: number): Corner => ({ ...offset(lens, turn, far * along), altitude: lens.altitude + far * up });
    for (let far = 20; far < maxRange; far += 5) {
      const here = at(far);
      if (sampler.sample(here.longitude, here.latitude)! >= here.altitude) return { end: here, past: at(far + 25), far, lands: true };
    }
    return { end: at(maxRange), past: at(maxRange), far: maxRange, lands: false };
  }
  const center = follow(bearing, tilt);
  const lines = Array.from({ length: 48 }, (_, i) => {
    const around = (i / 48) * 2 * Math.PI;
    return follow(bearing + (bearingError * Math.sin(around)) / Math.cos(tilt * radians), tilt + bearingError * Math.cos(around));
  });
  const landing = lines.filter(line => line.lands).map(({ end }): [number, number] => [end.longitude, end.latitude]);
  const cone = { tilt, lens, rim: lines.map(line => line.past), landing: landing.length > 2 ? [...landing, landing[0]] : [], middle: center.end, reach: center.far };
  cones.set(sighting, cone);
  return cone;
}
export function conePieces({ lens, rim }: Cone, color: string, strong: boolean): Piece[] {
  const bold = strong ? 1.6 : 1;
  return rim.flatMap((here, i) => [
    { color, opacity: 0.05 * bold, corners: [lens, here, rim[(i + 1) % rim.length]] },
    ...(i % 12 ? [] : [{ color, opacity: 0.5 * bold, corners: [lens, here] }]),
  ]);
}
