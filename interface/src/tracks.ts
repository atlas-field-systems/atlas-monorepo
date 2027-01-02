// Stand-in. Core does not build Tracks yet, so the page pairs up Observations of one kind that were seen close together,
// and adds the ones that only know a direction to the Track they point at.
import type { Sighting } from "./core";
import { inside, metres, type Point } from "./geo";
import { openReports, useReports, useSeen } from "./seen";
import { idOf, spotOf, timeOf, titleOf } from "./sightings";

export type Track = {
  id: string; name: string; kind: string; position: Point & { altitude?: number }; accuracy: number;
  speed?: number; heading?: number; time: number; from: [Sighting, ...Sighting[]];
};
const kindOf = ({ measurement }: Sighting) => measurement.classification.kind;
const foe = ({ measurement: { classification: { affiliation } } }: Sighting) => affiliation === "suspect" || affiliation === "hostile";
type Part = { sighting: Sighting; position: Point & { altitude?: number }; error: number };

function pointsAt(bearing: Sighting, fix: Part) {
  return bearing.measurement.location.form === "bearing" && kindOf(fix.sighting) === kindOf(bearing)
    && foe(fix.sighting) === foe(bearing) && inside(fix.position, bearing.region.outline.coordinates);
}

// The map and panels share one calculation for the visible sightings and their history.
let built: { sightings: Sighting[]; reports: ReturnType<typeof useReports.getState>; tracks: Track[] } | undefined;
export function tracksOf(sightings: Sighting[], reports = useReports.getState()): Track[] {
  if (built?.sightings === sightings && built.reports === reports) return built.tracks;
  // The picture orders sightings by source and thread. The first position gives each group its identity.
  const groups: { first: Part; parts: Part[]; from: Track["from"] }[] = [];
  for (const sighting of sightings) {
    const spot = spotOf(sighting.measurement.location);
    if (!spot) continue;
    const part = { sighting, ...spot };
    const time = timeOf(sighting);
    const group = groups.find(({ first }) => kindOf(first.sighting) === kindOf(sighting)
      && Math.abs(timeOf(first.sighting) - time) < 30_000 && metres(first.position, spot.position) < 150);
    if (group) {
      group.parts.push(part);
      group.from.push(sighting);
    } else groups.push({ first: part, parts: [part], from: [sighting] });
  }
  // The first sighting represents the Track. Only fixes the bearing covers can give it priority.
  const fixes = groups.flatMap(group => group.parts.map(fix => ({ group, fix, time: timeOf(fix.sighting) })))
    .sort((a, b) => b.time - a.time);
  const match = (bearing: Sighting) => fixes.find(({ group, fix, time }) =>
    time - timeOf(bearing) < 30_000 && pointsAt(bearing, fix) && (fix === group.first || pointsAt(bearing, group.first)));
  for (const sighting of sightings) {
    if (sighting.measurement.location.form !== "bearing") continue;
    const found = match(sighting);
    if (!found) continue;
    const { group, time } = found;
    if (timeOf(sighting) - time >= 30_000) {
      // An old fix needs a bearing from this thread that picked the same Track at the time.
      openReports(sighting);
      const continued = reports[idOf(sighting)]?.some(earlier => {
        if (timeOf(earlier) >= timeOf(sighting)) return false;
        const previous = match(earlier);
        return previous?.group === group && Math.abs(timeOf(earlier) - previous.time) < 30_000;
      });
      if (!continued) continue;
    }
    group.from.push(sighting);
  }
  const tracks = groups.map(({ parts: all, from }) => {
    const anchor = idOf(from[0]);
    const lastPosition = Math.max(...all.map(p => timeOf(p.sighting)));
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
  built = { sightings, reports, tracks };
  return tracks;
}
export function useTracks() {
  return tracksOf(useSeen(), useReports());
}
