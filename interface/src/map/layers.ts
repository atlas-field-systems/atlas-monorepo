import { shallow } from "zustand/shallow";
import type { GeoJSONSource, Map as MapLibre } from "maplibre-gl";
import type { FeatureGroup, MapFeature } from "ridgeline-map";
import { lngLat, type Point } from "../geo";
import type { Variant } from "./symbols";

export type Group = FeatureGroup<Properties>;
export type SymbolIcon = (sidc: string, variant: Variant, size?: number) => string;
export type Properties = { name: string; icon: string; rotation?: number; label?: string };
export type Line = { type: "Feature"; properties: Record<string, unknown>; geometry: { type: "Point"; coordinates: number[] } | { type: "LineString" | "MultiPoint"; coordinates: [number, number][] } | { type: "Polygon"; coordinates: number[][][] } };
export type Marker = MapFeature<Properties>;
export function marker(id: string, point: Point, properties: Properties, altitude?: number): Marker {
  return {
    type: "Feature", id, geometry: { type: "Point", coordinates: lngLat(point) }, properties,
    ...(altitude !== undefined && { entity: { altitude: { meters: altitude, reference: "sea-level" } } }),
  };
}
export function heading({ id, geometry, properties, entity }: Marker, rotation: number): Marker {
  return {
    type: "Feature", id: id + "/heading", geometry, properties: { name: properties.name, icon: "heading", rotation },
    ...(entity && { entity: { altitude: entity.altitude } }),
  };
}
export const lineOf = (points: Point[]): Line => ({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: points.map(lngLat) } });
export const round = { "line-cap": "round", "line-join": "round" } as const;
export const byField = { equalityFn: shallow };

export function shifted(point: Point, old: Point | undefined, threshold: number) {
  return !old || Math.abs(old.longitude - point.longitude) > threshold || Math.abs(old.latitude - point.latitude) > threshold;
}

// Reports and ground heights come in bursts. One redraw covers all that came since the last frame.
export function coalesce(draw: FrameRequestCallback) {
  let due = 0;
  return () => { due ||= requestAnimationFrame(time => { due = 0; draw(time); }); };
}

export type Layers = ReturnType<typeof layersOf>;
export function layersOf(map: MapLibre) {
  // Lines that belong to the Interface sit under every symbol. MapLibre lays areas and lines over the terrain in one go as long
  // as nothing else comes between them. Every extra go is drawn again for all of the ground whenever an Asset moves.
  const { layers: stock } = map.getStyle();
  const under = stock.find(l => l.id.startsWith("rl:") && l.type !== "hillshade")?.id, flat = stock.find(l => l.type === "symbol")?.id;
  // Handing the map something it already shows makes it rebuild every symbol, so only changes go through.
  const drawn = new Map<unknown, string>();
  function changed(what: unknown, features: unknown[]) {
    const text = JSON.stringify(features);
    if (drawn.get(what) === text) return false;
    drawn.set(what, text);
    return true;
  }
  function sources<Id extends string>(...ids: Id[]) {
    for (const id of ids)
      map.addSource(id, { type: "geojson", tolerance: 0.2, data: { type: "FeatureCollection", features: [] } });
    return function put(id: Id, ...features: Line[]) {
      if (changed(id, features)) void map.getSource<GeoJSONSource>(id)!.setData({ type: "FeatureCollection", features });
    };
  }
  const fill = (group: Group, features: Marker[]) => { if (changed(group, features)) group.set(features); };
  return { map, flat, under, sources, fill };
}
