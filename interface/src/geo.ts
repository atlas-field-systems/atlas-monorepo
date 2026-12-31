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
type Coordinates = readonly (readonly number[])[];
export const point = ([longitude, latitude]: readonly number[]): Point => ({ latitude, longitude });
export const lengthOf = (line: Coordinates) => line.slice(1).reduce((sum, here, i) => sum + metres(point(line[i]), point(here)), 0);
export function areaOf([outer, ...holes]: readonly Coordinates[]) {
  const ring = (points: Coordinates) => Math.abs(points.slice(1).reduce((sum, [x, y], i) => sum + points[i][0] * y - x * points[i][1], 0) / 2) * M * east(outer[0][1]);
  return holes.reduce((sum, hole) => sum - ring(hole), ring(outer));
}
export function inside({ latitude, longitude }: Point, rings: readonly Coordinates[]) {
  let odd = false;
  for (const ring of rings) ring.slice(1).forEach(([x, y], i) => {
    const [fromX, fromY] = ring[i];
    if (y > latitude !== fromY > latitude && longitude < fromX + ((x - fromX) * (latitude - fromY)) / (y - fromY)) odd = !odd;
  });
  return odd;
}
/** The middle of a shape's outline, for centering the map on it. */
export function middleOf(geometry: { type: "Point"; coordinates: readonly number[] } | { type: "LineString"; coordinates: Coordinates } | { type: "Polygon"; coordinates: readonly Coordinates[] }): Point {
  if (geometry.type === "Point") return point(geometry.coordinates);
  const all = geometry.type === "Polygon" ? geometry.coordinates[0] : geometry.coordinates;
  const half = (axis: 0 | 1) => { const values = all.map(c => c[axis]); return (Math.min(...values) + Math.max(...values)) / 2; };
  return { latitude: half(1), longitude: half(0) };
}
