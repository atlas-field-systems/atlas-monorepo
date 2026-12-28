// Stand-in. Core does not build Tracks yet, so the page pairs up Observations of one kind that were seen close together.
import { useMemo } from "react";
import { usePicture, type Sighting } from "./core";
import { metres, type Point } from "./geo";
import { useSeen } from "./seen";
import { idOf, spotOf, timeOf, titleOf } from "./sightings";

export type Track = {
  id: string; name: string; kind: string; position: Point & { altitude?: number }; accuracy: number;
  speed?: number; heading?: number; time: number; from: Sighting[];
};
type Part = { sighting: Sighting; position: Point & { altitude?: number }; error: number };
// Two sources that once saw the same thing stay on one Track, and a Track keeps its number.
let run = "";
const joined = new Map<string, string>();
const numbers = new Map<string, number>();

export function tracksOf(sightings: Sighting[]): Track[] {
  const { run: current } = usePicture.getState();
  if (run !== current) { joined.clear(); numbers.clear(); }
  run = current;
  const groups: Part[][] = [];
  for (const sighting of sightings) {
    const spot = spotOf(sighting.measurement.location);
    if (!spot) continue;
    const id = idOf(sighting);
    const group = groups.find(([first]) => idOf(first.sighting) === joined.get(id)
      || first.sighting.measurement.classification.kind === sighting.measurement.classification.kind
      && metres(first.position, spot.position) < 150 && Math.abs(timeOf(first.sighting) - timeOf(sighting)) < 30_000);
    if (group) joined.set(id, idOf(group[0].sighting));
    if (group) group.push({ sighting, ...spot });
    else groups.push([{ sighting, ...spot }]);
  }
  return groups.map(group => {
    const from = group.map(g => g.sighting);
    const id = "track-" + idOf(from[0]);
    if (!numbers.has(id)) numbers.set(id, numbers.size + 1);
    const latest = from.reduce((a, b) => timeOf(a) > timeOf(b) ? a : b);
    const parts = group.filter(({ sighting }) => timeOf(latest) - timeOf(sighting) < 30_000).map(part => ({ ...part, weight: 1 / part.error ** 2 }));
    const total = parts.reduce((sum, p) => sum + p.weight, 0);
    const mean = (key: "latitude" | "longitude") => parts.reduce((sum, p) => sum + p.position[key] * p.weight, 0) / total;
    const velocity = parts.find(p => p.sighting.measurement.velocity)?.sighting.measurement.velocity;
    return {
      id, name: "Track " + numbers.get(id), kind: titleOf(from[0]), from,
      position: { latitude: mean("latitude"), longitude: mean("longitude"), altitude: parts.find(p => p.position.altitude !== undefined)?.position.altitude },
      accuracy: Math.round(1 / Math.sqrt(total)), time: timeOf(latest),
      ...(velocity && {
        speed: Math.hypot(velocity.east, velocity.north),
        heading: ((Math.atan2(velocity.east, velocity.north) * 180) / Math.PI + 360) % 360,
      }),
    };
  });
}
export function useTracks() {
  const sightings = useSeen();
  return useMemo(() => tracksOf(sightings), [sightings]);
}
