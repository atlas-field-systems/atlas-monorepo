import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { plan, pyramid, type Outline } from "../area.js";
import type { Cache, MapFetch } from "../cache.js";

export const tiles = {
  provider: "openfreemap",
  maxZoom: 14,
  credits: [
    { name: "OpenFreeMap", url: "https://openfreemap.org" },
    { name: "© OpenMapTiles", url: "https://www.openmaptiles.org/" },
    { name: "OpenStreetMap", url: "https://www.openstreetmap.org/copyright" },
  ],
} as const;

function validTile(bytes: Buffer) {
  if (bytes.length === 0) return true;
  try {
    const reader = new PbfReader(bytes);
    const layers = Object.values(new VectorTile(reader).layers);
    if (reader.pos !== bytes.length || !layers.length) return false;
    // The decoder reads feature geometry lazily.
    for (const layer of layers)
      for (let i = 0; i < layer.length; i++) layer.feature(i).loadGeometry();
    return true;
  } catch {
    return false;
  }
}

function vectorSource(get: MapFetch) {
  const planet = "https://tiles.openfreemap.org/planet";
  let template: string | undefined;
  return async (z: number, x: number, y: number) => {
    if (!template) {
      const metadata = await get(planet);
      if (!metadata.ok) throw Error("TileJSON unavailable");
      const {
        tiles: [url],
      } = await metadata.json();
      if (!url.startsWith(planet + "/")) throw Error("Invalid tile source");
      template = url as string;
    }
    const response = await get(
      template.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y)),
    );
    if (!response.ok) {
      template = undefined;
      throw Error("Map unavailable");
    }
    return Buffer.from(await response.arrayBuffer());
  };
}

function tilePlan(outline: Outline) {
  return plan(pyramid(outline, tiles.maxZoom), 3000);
}

export function openFreeMap(get: MapFetch, cached: Cache) {
  const vector = vectorSource(get);
  return {
    info: tiles,
    plan: tilePlan,
    tile: (z: number, x: number, y: number) =>
      cached(
        tiles.provider + "/" + z + "/" + x + "/" + y + ".pbf",
        () => vector(z, x, y),
        validTile,
      ),
  };
}
