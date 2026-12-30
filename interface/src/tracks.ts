// Stand-in. Core does not build Tracks yet, so the page pairs up Observations of one kind that were seen close together,
// and adds the ones that only know a direction to the Track they point at.
import type { Sighting } from "./core";
import { inside, metres, type Point } from "./geo";
import { useSeen } from "./seen";
import { idOf, spotOf, timeOf, titleOf } from "./sightings";

export type Track = {
  id: string; name: string; kind: string; position: Point & { altitude?: number }; accuracy: number;
  speed?: number; heading?: number; time: number; from: Sighting[];
};
const kindOf = ({ measurement }: Sighting) => measurement.classification.kind;
const foe = ({ measurement: { classification: { affiliation } } }: Sighting) => affiliation === "suspect" || affiliation === "hostile";
type Part = { sighting: Sighting; position: Point & { altitude?: number }; error: number };

// The map and the panels use the same Tracks until a sighting or the time filter changes.
let built: { sightings: Sighting[]; tracks: Track[] } | undefined;
export function tracksOf(sightings: Sighting[]): Track[] {
  if (built?.sightings === sightings) return built.tracks;
  // The picture orders sightings by source and thread. The first position gives each group its identity.
  const groups: { first: Part; parts: Part[]; from: Sighting[]; lastPosition: number }[] = [];
  for (const sighting of sightings) {
    const spot = spotOf(sighting.measurement.location);
    if (!spot) continue;
    const part = { sighting, ...spot };
    const time = timeOf(sighting);
    const group = groups.find(({ first }) => kindOf(first.sighting) === kindOf(sighting)
      && Math.abs(timeOf(first.sighting) - time) < 30_000 && metres(first.position, spot.position) < 150);
    if (group) {
      group.lastPosition = Math.max(group.lastPosition, time);
      group.parts.push(part);
      group.from.push(sighting);
    } else groups.push({ first: part, parts: [part], from: [sighting], lastPosition: time });
  }
  // A direction can keep updating a last known position. Prefer the most recent matching fix.
  const newestFirst = groups.toSorted((a, b) => b.lastPosition - a.lastPosition);
  for (const sighting of sightings) {
    if (sighting.measurement.location.form !== "bearing") continue;
    const group = newestFirst.find(({ first, lastPosition }) => kindOf(first.sighting) === kindOf(sighting) && foe(first.sighting) === foe(sighting)
      && lastPosition - timeOf(sighting) < 30_000 && inside(first.position, sighting.region.outline.coordinates));
    group?.from.push(sighting);
  }
  const tracks = groups.map(({ parts: all, from, lastPosition }) => {
    const anchor = idOf(from[0]);
    // Use at least one centimetre for weighting, even when the reported error rounds to zero.
    const parts = all.filter(({ sighting }) => lastPosition - timeOf(sighting) < 30_000)
      .map(part => ({ ...part, weight: 1 / Math.max(part.error, 0.01) ** 2 }));
    const total = parts.reduce((sum, p) => sum + p.weight, 0);
    const mean = (key: "latitude" | "longitude") => parts.reduce((sum, p) => sum + p.position[key] * p.weight, 0) / total;
    const velocity = parts.find(p => p.sighting.measurement.velocity)?.sighting.measurement.velocity;
    return {
      id: "track-" + anchor, name: "Track " + anchor, kind: titleOf(from[0]), from,
      position: { latitude: mean("latitude"), longitude: mean("longitude"), altitude: parts.find(p => p.position.altitude !== undefined)?.position.altitude },
      accuracy: Math.round(1 / Math.sqrt(total)), time: Math.max(...from.map(timeOf)),
      ...(velocity && {
        speed: Math.hypot(velocity.east, velocity.north),
        heading: ((Math.atan2(velocity.east, velocity.north) * 180) / Math.PI + 360) % 360,
      }),
    };
  });
  built = { sightings, tracks };
  return tracks;
}
export function useTracks() {
  return tracksOf(useSeen());
}
