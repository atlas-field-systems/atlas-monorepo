// Stand-in. Core does not build Tracks yet, so the page pairs up fresh Observations of one kind that sit close together.
import { useMemo } from "react";
import { usePicture, type Sighting } from "./core";
import { metres, type Point } from "./geo";
import { idOf, spotOf, timeOf, titleOf } from "./sightings";

export type Track = { id: string; name: string; kind: string; position: Point; accuracy: number; speed?: number; time: number; from: Sighting[] };
export function tracksOf(sightings: Sighting[]): Track[] {
  const groups: { sighting: Sighting; position: Point; error: number }[][] = [];
  for (const sighting of sightings) {
    const spot = spotOf(sighting.measurement.location);
    if (!spot) continue;
    const group = groups.find(([first]) => first.sighting.measurement.classification.kind === sighting.measurement.classification.kind
      && metres(first.position, spot.position) < 150 && Math.abs(timeOf(first.sighting) - timeOf(sighting)) < 30_000);
    if (group) group.push({ sighting, ...spot });
    else groups.push([{ sighting, ...spot }]);
  }
  return groups.map((group, index) => {
    const from = group.map(g => g.sighting);
    const parts = group.map(({ position, error }) => ({ position, weight: 1 / error ** 2 }));
    const total = parts.reduce((sum, p) => sum + p.weight, 0);
    const mean = (key: "latitude" | "longitude") => parts.reduce((sum, p) => sum + p.position[key] * p.weight, 0) / total;
    const latest = from.reduce((a, b) => timeOf(a) > timeOf(b) ? a : b);
    const velocity = from.find(s => s.measurement.velocity)?.measurement.velocity;
    return {
      id: idOf(from[0]), name: "Track " + (index + 1), kind: titleOf(from[0]), from,
      position: { latitude: mean("latitude"), longitude: mean("longitude") }, accuracy: Math.round(1 / Math.sqrt(total)),
      speed: velocity && Math.hypot(velocity.east, velocity.north), time: timeOf(latest),
    };
  });
}
export function useTracks() {
  const sightings = usePicture(p => p.sightings);
  return useMemo(() => tracksOf(sightings), [sightings]);
}
