import type { Api } from "@atlas-field-systems/api";
import type { ExpressionSpecification, FillLayerSpecification, FilterSpecification, LineLayerSpecification, StyleSpecification, SymbolLayerSpecification } from "maplibre-gl";
import regular from "@fontsource-variable/archivo/files/archivo-latin-wdth-normal.woff2?url";
import extended from "@fontsource-variable/archivo/files/archivo-latin-ext-wdth-normal.woff2?url";

const source = "map";
const line = (id: string, layer: string, filter: FilterSpecification, color: string, width: number[], extra?: LineLayerSpecification["paint"]): LineLayerSpecification => ({
  id, type: "line", source, "source-layer": layer, filter,
  layout: { "line-cap": "round", "line-join": "round" },
  paint: { "line-color": color, "line-width": ["interpolate", ["exponential", 1.5], ["zoom"], ...width], ...extra },
});
const fill = (id: string, layer: string, color: string, filter?: FilterSpecification, opacity = 1): FillLayerSpecification => ({
  id, type: "fill", source, "source-layer": layer, ...(filter ? { filter } : {}), paint: { "fill-color": color, "fill-opacity": opacity },
});
const text = (id: string, layer: string, filter: FilterSpecification, size: NonNullable<SymbolLayerSpecification["layout"]>["text-size"], color: string, extra?: SymbolLayerSpecification["layout"]): SymbolLayerSpecification => ({
  id, type: "symbol", source, "source-layer": layer, filter,
  layout: { "text-field": ["coalesce", ["get", "name:latin"], ["get", "name"]], "text-font": ["Archivo"], "text-size": size, "text-max-width": 7, ...extra },
  paint: { "text-color": color, "text-halo-color": "#101415", "text-halo-width": 1.2 },
});
const among = (key: string, ...values: string[]): ExpressionSpecification => ["in", ["get", key], ["literal", values]];

const road = "transportation";
export const roadLayers = ["track-case", "track", "path", "minor", "road-case", "road", "highway-case", "highway", "rail"];
export const nameLayers = ["water-names", "road-names", "peaks", "villages", "towns", "states"];

export function basemap({ tiles, terrain }: Api["MapInfo"]): StyleSpecification {
  const attribution = [...tiles.credits, ...terrain.credits].map(({ name, url }) => `<a href="${url}" target="_blank">${name}</a>`).join(" ");
  const href = (path: string) => new URL(path, location.href).href;
  return {
    version: 8,
    sources: { map: { type: "vector", tiles: ["atlas://tiles/{z}/{x}/{y}"], maxzoom: tiles.maxZoom, attribution } },
    "font-faces": { Archivo: [{ url: href(regular) }, { url: href(extended) }] },
    sky: { "sky-color": "#0b0d0e", "horizon-color": "#1a2023", "fog-color": "#14191b", "fog-ground-blend": 0.7, "horizon-fog-blend": 0.6, "sky-horizon-blend": 0.8 },
    layers: [
      { id: "land", type: "background", paint: { "background-color": "#1b2123" } },
      fill("wood", "landcover", "#182120", among("class", "wood", "forest"), 0.9),
      fill("open", "landcover", "#22292a", among("class", "grass", "farmland"), 0.8),
      fill("rock", "landcover", "#2a3031", among("class", "rock", "sand"), 0.8),
      fill("built", "landuse", "#23292c", among("class", "residential", "commercial", "industrial"), 0.7),
      fill("water", "water", "#0c1a22"),
      line("streams", "waterway", true, "#1c3946", [10, 0.4, 14, 1.2, 18, 4]),
      { ...fill("buildings", "building", "#333b3e", undefined, 0.8), minzoom: 14 },
      line("borders", "boundary", ["<=", ["get", "admin_level"], 4], "#5a666a", [4, 0.6, 12, 1.4], { "line-dasharray": [4, 3] }),
      line("track-case", road, among("class", "track"), "#0f1314", [12, 1.2, 14, 3, 18, 9]),
      line("track", road, among("class", "track"), "#7b7a68", [12, 0.5, 14, 1.2, 18, 5], { "line-dasharray": [4, 1.5] }),
      line("path", road, among("class", "path"), "#5b6462", [13, 0.4, 16, 1.2, 18, 2], { "line-dasharray": [2, 2] }),
      line("minor", road, among("class", "minor", "service"), "#5c676b", [11, 0.3, 14, 1.4, 18, 8]),
      line("road-case", road, among("class", "secondary", "tertiary"), "#0f1314", [9, 1, 14, 5, 18, 18]),
      line("road", road, among("class", "secondary", "tertiary"), "#7b878b", [9, 0.5, 14, 2.4, 18, 13]),
      line("highway-case", road, among("class", "primary", "trunk", "motorway"), "#0f1314", [6, 0.8, 14, 7, 18, 24]),
      line("highway", road, among("class", "primary", "trunk", "motorway"), "#99a5a8", [6, 0.4, 14, 3.4, 18, 17]),
      line("rail", road, among("class", "rail"), "#59615f", [10, 0.5, 16, 2], { "line-dasharray": [5, 2] }),
      text("water-names", "water_name", true, 11, "#5d8ba0"),
      text("road-names", "transportation_name", ["!", among("class", "path")], 10.5, "#98a3a6", { "symbol-placement": "line", "text-max-angle": 30 }),
      text("peaks", "mountain_peak", ["<=", ["get", "rank"], 3], 11, "#b3b9b2", {
        "text-field": ["concat", "▲\n", ["coalesce", ["get", "name:latin"], ["get", "name"], ""], "\n", ["case", ["has", "ele"], ["concat", ["to-string", ["round", ["get", "ele"]]], " m"], ""]],
      }),
      text("villages", "place", among("class", "village", "hamlet", "suburb"), 11.5, "#b6c0c2"),
      text("towns", "place", among("class", "town", "city"), ["interpolate", ["linear"], ["zoom"], 5, 11, 12, 16], "#dbe2e2"),
      text("states", "place", among("class", "state", "country"), 13, "#7d888b"),
    ],
  };
}
