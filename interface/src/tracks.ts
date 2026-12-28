// Stand-in. Core does not build Tracks yet, so the page pairs up fresh Observations of one kind that sit close together.
import { useMemo } from "react";
import { usePicture, type Sighting } from "./core";
import { metres, type Point } from "./geo";

export type Track = { id: string; name: string; kind: string; position: Point; accuracy: number; speed?: number; time: number; from: Sighting[] };
type Spotted = Sighting & { measurement: { location: { form: "point" } } };
export const idOf = ({ measurement }: Sighting) => measurement.sourceId + "." + measurement.thread;
const timeOf = ({ measurement }: Sighting) => Date.parse(measurement.observedAt);

export function tracksOf(sightings: Sighting[]): Track[] {
  const spotted = sightings.filter((s): s is Spotted => s.measurement.location.form === "point")
    .sort((a, b) => idOf(a).localeCompare(idOf(b), undefined, { numeric: true }));
  const groups: Spotted[][] = [];
  for (const sighting of spotted) {
    const { classification, location } = sighting.measurement;
    const group = groups.find(([first]) => first.measurement.classification.kind === classification.kind
      && metres(first.measurement.location.position, location.position) < 150 && Math.abs(timeOf(first) - timeOf(sighting)) < 30_000);
    if (group) group.push(sighting);
    else groups.push([sighting]);
  }
  return groups.map((from, index) => {
    const parts = from.map(({ measurement: { location: { position, uncertainty } } }) => {
      const error = Math.max(uncertainty.latitudeError, uncertainty.longitudeError);
      return { position, weight: 1 / error ** 2 };
    });
    const total = parts.reduce((sum, p) => sum + p.weight, 0);
    const mean = (key: "latitude" | "longitude") => parts.reduce((sum, p) => sum + p.position[key] * p.weight, 0) / total;
    const latest = from.reduce((a, b) => timeOf(a) > timeOf(b) ? a : b);
    const velocity = from.find(s => s.measurement.velocity)?.measurement.velocity;
    return {
      id: idOf(from[0]), name: "Track " + (index + 1), kind: from[0].measurement.classification.kind, from,
      position: { latitude: mean("latitude"), longitude: mean("longitude") }, accuracy: Math.round(1 / Math.sqrt(total)),
      speed: velocity && Math.hypot(velocity.east, velocity.north), time: timeOf(latest),
    };
  });
}
export function useTracks() {
  const sightings = usePicture(p => p.sightings);
  return useMemo(() => tracksOf(sightings), [sightings]);
}
