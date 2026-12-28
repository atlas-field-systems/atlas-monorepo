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
export function between(a: Point, b: Point, part: number): Point {
  return {
    latitude: a.latitude + (b.latitude - a.latitude) * part,
    longitude: a.longitude + (b.longitude - a.longitude) * part,
  };
}
