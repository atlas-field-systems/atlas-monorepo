// Stand-in. Core does not build Tracks yet, so the page pairs up Observations of one kind that were seen close together,
// and adds the ones that only know a direction to the Track they point at.
import { usePicture, type Sighting } from "./core";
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
// Two sources that once saw the same thing stay on one Track, and a Track keeps its number.
let run = "";
const joined = new Map<string, string>();
const numbers = new Map<string, number>();

// The map and the panels use the same Tracks until a sighting or the time filter changes.
let built: { sightings: Sighting[]; tracks: Track[] } | undefined;
export function tracksOf(sightings: Sighting[]): Track[] {
  const { run: current } = usePicture.getState();
  if (run === current && built?.sightings === sightings) return built.tracks;
  if (run !== current) { joined.clear(); numbers.clear(); }
  run = current;
  const groups: { first: Part; parts: Part[]; from: Sighting[] }[] = [];
  /** The Track this one already belongs to, or one of the same kind, seen at about the same time, that fits. */
  const join = (sighting: Sighting, fits: (first: Part) => boolean) => {
    const id = idOf(sighting);
    const group = groups.find(({ first }) => idOf(first.sighting) === joined.get(id)
      || kindOf(first.sighting) === kindOf(sighting) && Math.abs(timeOf(first.sighting) - timeOf(sighting)) < 30_000 && fits(first));
    if (!group) return;
    joined.set(id, idOf(group.first.sighting));
    group.from.push(sighting);
    return group;
  };
  for (const sighting of sightings) {
    const spot = spotOf(sighting.measurement.location);
    if (!spot) continue;
    const part = { sighting, ...spot };
    const group = join(sighting, first => metres(first.position, spot.position) < 150);
    if (group) group.parts.push(part);
    else groups.push({ first: part, parts: [part], from: [sighting] });
  }
  for (const sighting of sightings)
    if (sighting.measurement.location.form === "bearing")
      join(sighting, first => foe(first.sighting) === foe(sighting) && inside(first.position, sighting.region.outline.coordinates));
  const tracks = groups.map(({ parts: all, from }) => {
    const id = "track-" + idOf(from[0]);
    if (!numbers.has(id)) numbers.set(id, numbers.size + 1);
    const lastPosition = Math.max(...all.map(p => timeOf(p.sighting)));
    // Use at least one centimetre for weighting, even when the reported error rounds to zero.
    const parts = all.filter(({ sighting }) => lastPosition - timeOf(sighting) < 30_000)
      .map(part => ({ ...part, weight: 1 / Math.max(part.error, 0.01) ** 2 }));
    const total = parts.reduce((sum, p) => sum + p.weight, 0);
    const mean = (key: "latitude" | "longitude") => parts.reduce((sum, p) => sum + p.position[key] * p.weight, 0) / total;
    const velocity = parts.find(p => p.sighting.measurement.velocity)?.sighting.measurement.velocity;
    return {
      id, name: "Track " + numbers.get(id), kind: titleOf(from[0]), from,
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
