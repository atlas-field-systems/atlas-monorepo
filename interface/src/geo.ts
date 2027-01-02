import type { Coordinate, Geometry, Polygon } from "@atlas-field-systems/api";

export type Point = { latitude: number; longitude: number };

const M = 111_320;
const east = (latitude: number) => M * Math.cos((latitude * Math.PI) / 180);

export function metres(a: Point, b: Point) {
  return Math.hypot((b.latitude - a.latitude) * M, (b.longitude - a.longitude) * east(a.latitude));
}
export function bearing(a: Point, b: Point) {
  const n = (b.latitude - a.latitude) * M, e = (b.longitude - a.longitude) * east(a.latitude);
  return ((Math.atan2(e, n) * 180) / Math.PI + 360) % 360;
}
export function offset({ latitude, longitude }: Point, bearing: number, distance: number): Point {
  const turn = (bearing * Math.PI) / 180;
  return { latitude: latitude + (Math.cos(turn) * distance) / M, longitude: longitude + (Math.sin(turn) * distance) / east(latitude) };
}
export function between(a: Point, b: Point, part: number): Point {
  part = Math.max(0, Math.min(1, part));
  return {
    latitude: a.latitude + (b.latitude - a.latitude) * part,
    longitude: a.longitude + (b.longitude - a.longitude) * part,
  };
}
type Coordinates = readonly Coordinate[];
export const lngLat = ({ latitude, longitude }: Point): [number, number] => [longitude, latitude];
export const point = ([longitude, latitude]: Readonly<Coordinate>): Point => ({ latitude, longitude });
export const segments = <T>(points: readonly T[]) => points.slice(1).map((end, i) => [points[i]!, end] as const);
export const lengthOf = (line: Coordinates) => segments(line).reduce((sum, [a, b]) => sum + metres(point(a), point(b)), 0);
export function areaOf([outer, ...holes]: Polygon["coordinates"]) {
  const ring = (points: Coordinates) => Math.abs(segments(points).reduce(
    (sum, [[left, bottom], [x, y]]) => sum + left * y - x * bottom, 0,
  ) / 2) * M * east(outer[0][1]);
  return holes.reduce((sum, hole) => sum - ring(hole), ring(outer));
}
export function inside({ latitude, longitude }: Point, rings: readonly Coordinates[]) {
  let odd = false;
  for (const ring of rings) segments(ring).forEach(([[fromX, fromY], [x, y]]) => {
    if (y > latitude !== fromY > latitude && longitude < fromX + ((x - fromX) * (latitude - fromY)) / (y - fromY)) odd = !odd;
  });
  return odd;
}
/** The middle of a shape's outline, for centering the map on it. */
export function middleOf(geometry: Geometry): Point {
  if (geometry.type === "Point") return point(geometry.coordinates);
  const all = geometry.type === "Polygon" ? geometry.coordinates[0] : geometry.coordinates;
  const half = (axis: 0 | 1) => { const values = all.map(c => c[axis]); return (Math.min(...values) + Math.max(...values)) / 2; };
  return { latitude: half(1), longitude: half(0) };
}
