// What each kind of Observation location says. Only some of them name a spot.
import type { Sighting } from "./core";
import { degrees, distance, meters } from "./format";
import { areaOf, between, metres, middleOf, offset, point, type Point } from "./geo";

type Location = Sighting["measurement"]["location"];
export const idOf = ({ measurement }: Sighting) => measurement.sourceId + "." + measurement.thread;
export const timeOf = ({ measurement }: Sighting) => Date.parse(measurement.observedAt);
export const sensorName = {
  camera: "Camera", thermal: "Thermal", radar: "Radar", rf: "Radio signal", acoustic: "Sound", lidar: "Lidar", human: "Human", other: "Other sensor",
} as const;
/** What to call it. A kind of "other" says nothing, so the source's note stands in. */
export const titleOf = ({ measurement: { classification: { kind }, note } }: Sighting) => kind === "other" && note ? note : kind;
export const size = (area: number) => area < 100_000 ? meters(area) + "²" : (area / 1e6).toFixed(2) + " km²";

/** The best single position, with its error in meters. */
export function spotOf(location: Location): { position: Point & { altitude?: number }; error: number } | undefined {
  if (location.form === "point") {
    const { latitudeError, longitudeError } = location.uncertainty;
    return { position: location.position, error: Math.max(latitudeError, longitudeError) };
  }
  if (location.form === "bearing-range") {
    const { bearingError, distanceError } = location.uncertainty;
    const sideways = location.distance * Math.sin((bearingError * Math.PI) / 180);
    return { position: offset(location.origin, location.bearing, location.distance), error: Math.round(Math.max(sideways, distanceError)) };
  }
}
/** The ground a camera's beam lands on, as Core sees it. Its outline goes out along the far edge and back along the near one. */
export function landingOf({ measurement: { location }, region }: Sighting) {
  if (location.form !== "bearing" || location.elevation === undefined) return;
  const ring = region.outline.coordinates[0].map(corner => point(corner));
  // Until Core has read the terrain, and when the camera sees no ground, the outline is the flat wedge from the sensor.
  const first = ring[0]!;
  if (first.latitude === location.origin.latitude && first.longitude === location.origin.longitude) return;
  const count = (ring.length - 1) >> 1, half = count >> 1;
  const far = ring.slice(0, count), near = ring.slice(count, 2 * count).reverse();
  const middle = between(near[half]!, far[half]!, 0.5);
  return { far, near, middle, away: metres(location.origin, middle) };
}
/** The line a direction-only sighting points along, as far as Core says it reaches. */
export function aimOf(sighting: Sighting): [Point, Point] | undefined {
  const { measurement: { location }, region } = sighting;
  if (location.form !== "bearing" || landingOf(sighting)) return;
  const [ring] = region.outline.coordinates;
  return [location.origin, point(ring[(ring.length - 1) >> 1]!)];
}
/** Where the symbol goes. Without a spot it sits on the line, on the ring or in the middle of the area. */
export function anchorOf(sighting: Sighting): Point {
  const { location } = sighting.measurement;
  const landing = landingOf(sighting);
  if (landing) return landing.middle;
  const aim = aimOf(sighting);
  if (aim) return between(...aim, 0.7);
  if (location.form === "range") return offset(location.origin, 0, location.distance);
  return spotOf(location)?.position ?? middleOf(sighting.region.outline);
}
/** Where it is, in a few words. */
export function whereabouts(location: Location) {
  switch (location.form) {
    case "point": return `± ${spotOf(location)!.error} m`;
    case "bearing": return "Toward " + degrees(location.bearing);
    case "bearing-range": return distance(location.distance) + " at " + degrees(location.bearing);
    case "range": return distance(location.distance) + " away";
    case "area": return size(areaOf(location.geometry.coordinates)) + " area";
  }
}
