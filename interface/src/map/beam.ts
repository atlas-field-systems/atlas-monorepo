// A camera knows its bearing and how far up or down it points, each with its own margin. Together they make a four-sided
// beam through the air, and the thing is somewhere on the ground inside it.
import { report, usePicture, type Sighting } from "../core";
import { offset, type Point } from "../geo";
import type { Corner, Piece } from "./solids";
import { sampler } from "./tiles";

export type Beam = {
  /** Degrees above the horizon, negative below it. */
  tilt: number; tiltError: number;
  lens: Corner; rim: Corner[];
  /** The ground it lands on, and the spot in the middle. */
  landing: [number, number][]; middle: Point; reach: number;
};

/** Stand-in. Protocol's bearing has no elevation yet, so it comes from the source's own camera when that points the same way. */
function tiltOf({ measurement: { sourceId, sensor, location } }: Sighting) {
  if (location.form !== "bearing" || sensor !== "camera" && sensor !== "thermal") return;
  const asset = usePicture.getState().assets.find(a => a.id === sourceId);
  const camera = asset && report(asset, "camera");
  const { bearingError } = location.uncertainty;
  if (camera && Math.abs(camera.orientation.bearing - location.bearing) <= bearingError) return { tilt: camera.orientation.elevation, tiltError: bearingError };
}

const radians = Math.PI / 180;
const perSide = 12;
const corners = [[-1, 1], [1, 1], [1, -1], [-1, -1]];
/** Walks round the four sides, from corner to corner. */
const round = corners.flatMap(([x, y], i) => {
  const [nextX, nextY] = corners[(i + 1) % 4];
  return Array.from({ length: perSide }, (_, k) => [x + ((nextX - x) * k) / perSide, y + ((nextY - y) * k) / perSide]);
});
const beams = new WeakMap<Sighting, Beam>();
export function beamOf(sighting: Sighting): Beam | undefined {
  const known = beams.get(sighting);
  if (known) return known;
  const { location } = sighting.measurement;
  const aim = tiltOf(sighting);
  if (!aim || location.form !== "bearing" || location.origin.altitude === undefined) return;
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
  const center = follow(bearing, aim.tilt);
  const lines = round.map(([x, y]) => follow(bearing + x * bearingError, aim.tilt + y * aim.tiltError));
  const landing = lines.filter(line => line.lands).map(({ end }): [number, number] => [end.longitude, end.latitude]);
  const beam = { ...aim, lens, rim: lines.map(line => line.past), landing: landing.length > 2 ? [...landing, landing[0]] : [], middle: center.end, reach: center.far };
  beams.set(sighting, beam);
  return beam;
}
export function beamPieces({ lens, rim }: Beam, color: string, strong: boolean): Piece[] {
  const bold = strong ? 1.6 : 1;
  return rim.flatMap((here, i) => [
    // The top and bottom are a little brighter than the sides, which makes the four corners readable.
    { color, opacity: (Math.floor(i / perSide) % 2 ? 0.05 : 0.09) * bold, corners: [lens, here, rim[(i + 1) % rim.length]] },
    ...(i % perSide ? [] : [{ color, opacity: 0.55 * bold, corners: [lens, here] }]),
  ]);
}
