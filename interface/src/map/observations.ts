import type { Sighting } from "../core";
import { openReports, useReports, useSeen } from "../seen";
import { lngLat } from "../geo";
import { aimOf, anchorOf, idOf, spotOf, timeOf } from "../sightings";
import { tracksOf, type Track } from "../tracks";
import { useUi } from "../ui";
import { beamPieces } from "./beam";
import { byField, coalesce, heading, lineOf, marker, type Group, type Layers, type Line, type Marker, type SymbolIcon } from "./layers";
import { blockOf, solidLayer, type Piece } from "./solids";
import { colors, sightingSymbol } from "./symbols";
import { useHeights } from "./tiles";

type Symbols = { courses: Group; sightings: Group; tracks: Group; symbol: SymbolIcon };
export function openObservations({ map, flat, under, sources, fill }: Layers, { courses, sightings, tracks, symbol }: Symbols, visible: () => boolean) {
  const put = sources("regions", "reports");
  map.addLayer({ id: "region-fill", type: "fill", source: "regions", paint: { "fill-color": ["get", "color"], "fill-opacity": ["case", ["get", "selected"], 0.2, 0.07] } }, flat);
  map.addLayer({ id: "region-line", type: "line", source: "regions", paint: { "line-color": ["get", "color"], "line-opacity": ["case", ["get", "selected"], 1, 0.55], "line-width": ["case", ["get", "selected"], 1.75, 1] } }, flat);
  map.addLayer({ id: "report", type: "circle", source: "reports", paint: { "circle-color": ["get", "color"], "circle-opacity": 0.85, "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 1.25, 16, 2.5] } }, under);
  const solids = solidLayer(map);
  map.addLayer(solids.layer, under);

  /** Where the thing could be, on the ground and in the air. Core gives the outline and heights. */
  function regionOf(sighting: Sighting, selected: boolean): { ground: Line[]; air: Piece[] } {
    const { outline, height } = sighting.region;
    const color = colors[sightingSymbol(sighting).affiliation];
    const area: Line = { type: "Feature", properties: { color, selected }, geometry: outline };
    const aim = aimOf(sighting);
    const ground = [area, ...(aim ? [{ ...lineOf(aim), properties: { color, selected } }] : [])];
    if (height === "ground") return { ground, air: beamPieces(sighting, color, selected) };
    // An area seen from above stands on the ground. A spot with an altitude hangs in the air.
    const lowest = () => Math.min(...outline.coordinates[0].map(([lng, lat]) => map.queryTerrainElevation([lng, lat]) ?? height.minimum));
    const down = sighting.measurement.location.form === "area" ? lowest() - 50 : undefined;
    return { ground, air: blockOf(outline.coordinates, height.minimum, height.maximum, color, selected, down) };
  }

  /** Every report behind the selected Track or Observation, as a dot where it was seen. */
  function reports() {
    const { selected, seen: { from = -Infinity, to = Infinity } } = useUi.getState();
    const seen = useSeen.getState();
    const behind = selected?.type === "track" ? tracksOf(seen).find(t => t.id === selected.id)?.from ?? []
      : selected?.type === "sighting" ? seen.filter(s => idOf(s) === selected.id) : [];
    behind.forEach(openReports);
    put("reports", ...behind.flatMap((sighting): Line[] => {
      const all = (useReports.getState()[idOf(sighting)] ?? []).filter(report => timeOf(report) >= from && timeOf(report) <= to);
      const spots = all.flatMap(report => spotOf(report.measurement.location)?.position ?? []);
      return [{ type: "Feature", properties: { color: colors[sightingSymbol(sighting).affiliation] }, geometry: { type: "MultiPoint", coordinates: spots.map(lngLat) } }];
    }));
  }

  function observations() {
    if (!visible()) return;
    const { selected, layers } = useUi.getState();

    // One symbol per thing. A Track stands in for the Observations it was built from until one of them is asked for.
    const seen = useSeen.getState();
    const built = layers.tracks ? tracksOf(seen) : [];
    const focused = selected?.type === "sighting" && seen.find(s => idOf(s) === selected.id);
    const group = new Map<Sighting, Track>();
    const standing: Marker[] = [], bearings: Marker[] = [], points: Marker[] = [];
    for (const track of built) {
      const { id, from, name, position } = track;
      for (const sighting of from) group.set(sighting, track);
      if (focused && from.includes(focused)) continue;
      const icon = symbol(sightingSymbol(from[0]).sidc, selected?.id === id ? "selected" : "plain", 17);
      const main = marker(id, position, { name, icon, label: name }, position.altitude);
      standing.push(main);
      if (track.heading !== undefined) bearings.push(heading(main, track.heading));
    }
    const ground: Line[] = [], air: Piece[] = [];
    for (const sighting of seen) {
      const track = group.get(sighting);
      const marked = sighting === focused;
      const highlight = marked || !!track && track.id === selected?.id;
      const { location, sourceId } = sighting.measurement;
      if (!highlight && sourceId !== selected?.id && (track || !layers.sightings)) continue;
      const region = regionOf(sighting, highlight);
      ground.push(...region.ground);
      air.push(...region.air);
      if (!marked && track?.from.length === 1) continue;
      const id = idOf(sighting);
      const altitude = location.form === "point" ? location.position.altitude : location.form === "area" ? location.altitude : undefined;
      const variant = spotOf(location) ? marked ? "selected" : "plain" : marked ? "hollow-selected" : "hollow";
      const icon = symbol(sightingSymbol(sighting).sidc, variant, track && !marked ? 10 : 17);
      points.push(marker(id, anchorOf(sighting), { name: id, icon }, altitude));
    }
    fill(tracks, standing);
    fill(courses, bearings);
    fill(sightings, points);
    put("regions", ...ground);
    solids.set(layers.terrain ? air : []);
  }

  reports();
  const redraw = coalesce(observations);
  useSeen.subscribe(redraw);
  useSeen.subscribe(reports);
  useReports.subscribe(reports);
  useReports.subscribe(redraw);
  useHeights.subscribe(redraw);
  useUi.subscribe(u => [u.selected, u.layers], observations, byField);
  useUi.subscribe(u => [u.selected, u.seen], reports, byField);
  return observations;
}
