// A camera knows its bearing and how far up or down it points, each with its own margin. Together they make a four-sided
// beam through the air. Core works out the ground it lands on, and the thing is somewhere in there.
import type { Sighting } from "../core";
import { offset, type Point } from "../geo";
import { landingOf } from "../sightings";
import type { Corner, Piece } from "./solids";
import { sampler } from "./tiles";

/** The beam from the lens to the ground, or as far as the camera reaches when it lands on none. */
export function beamPieces(sighting: Sighting, color: string, strong: boolean): Piece[] {
  const { location } = sighting.measurement;
  if (location.form !== "bearing" || location.elevation === undefined || location.origin.altitude === undefined) return [];
  const { origin, bearing, elevation, maxRange, uncertainty: { bearingError, elevationError } } = location;
  const lens: Corner = { ...origin, altitude: location.origin.altitude };
  const landing = landingOf(sighting);
  let top: Corner[], bottom: Corner[];
  if (landing) {
    const ground = [...landing.far, ...landing.near].map(({ latitude, longitude }): [number, number] => [longitude, latitude]);
    if (ground.some(([lng, lat]) => sampler.sample(lng, lat) === null)) {
      void sampler.prepare!(ground, new AbortController().signal);
      return [];
    }
    // A little past the surface, so the beam never stops short of the ground the map draws.
    const into = (spot: Point): Corner => {
      const altitude = sampler.sample(spot.longitude, spot.latitude)!;
      const past = (from: number, to: number) => to + (to - from) * 0.015;
      return { latitude: past(lens.latitude, spot.latitude), longitude: past(lens.longitude, spot.longitude), altitude: past(lens.altitude, altitude) };
    };
    [top, bottom] = [landing.far.map(into), landing.near.map(into)];
  } else {
    const edge = (tilt: number) => [-1, -0.5, 0, 0.5, 1].map((side): Corner => {
      const angle = (tilt * Math.PI) / 180;
      return { ...offset(origin, bearing + side * bearingError, maxRange * Math.cos(angle)), altitude: lens.altitude + maxRange * Math.sin(angle) };
    });
    [top, bottom] = [edge(elevation + elevationError), edge(elevation - elevationError)];
  }
  const bold = strong ? 1.6 : 1;
  // The top and bottom are a little brighter than the sides, which makes the four corners readable.
  const fan = (line: Corner[], opacity: number) => line.slice(1).map((here, i): Piece => ({ color, opacity: opacity * bold, corners: [lens, line[i], here] }));
  const ends = [top[0], top.at(-1)!, bottom.at(-1)!, bottom[0]];
  return [
    ...fan(top, 0.09), ...fan(bottom, 0.09), ...fan([ends[1], ends[2]], 0.05), ...fan([ends[3], ends[0]], 0.05),
    ...ends.map((end): Piece => ({ color, opacity: 0.55 * bold, corners: [lens, end] })),
  ];
}
