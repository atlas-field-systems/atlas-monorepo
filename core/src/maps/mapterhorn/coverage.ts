import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import type { Cache, MapFetch } from "../cache.js";

// The coverage layer includes GLO-30 beneath regional polygons. Fill each
// survey separately so overlapping surveys remain covered and holes stay open.
export async function glo30Mask(get: MapFetch, cached: Cache, z: number, x: number, y: number) {
  const zoom = Math.min(z, 14),
    scale = 2 ** (z - zoom);
  const tx = Math.floor(x / scale),
    ty = Math.floor(y / scale);
  const path = "coverage/" + zoom + "/" + tx + "/" + ty + ".mvt";
  const bytes = await cached(path, async () => {
    const response = await get("https://single-archive-tiles.mapterhorn.com/" + path);
    if (!response.ok) throw Error("Coverage unavailable");
    return Buffer.from(await response.arrayBuffer());
  });
  const layers: Partial<VectorTile["layers"]> = new VectorTile(new PbfReader(bytes)).layers;
  const layer = layers.coverage;
  const mask = new Uint8Array(512 * 512);
  if (!layer) return mask;
  // Mark the global layer first, then erase each survey footprint.
  for (const global of [true, false])
    for (let i = 0; i < layer.length; i++) {
      const feature = layer.feature(i);
      if ((feature.properties.source === "glo30") !== global) continue;
      const rings = feature.loadGeometry();
      const unit = (512 * scale) / feature.extent;
      for (let row = 0; row < 512; row++) {
        const line = (row + 0.5 + 512 * (y % scale)) / unit;
        const hits: number[] = [];
        for (const ring of rings) {
          for (let j = 1; j < ring.length; j++) {
            const a = ring[j - 1]!, b = ring[j]!;
            if (a.y > line === b.y > line) continue;
            const cross = a.x + ((line - a.y) * (b.x - a.x)) / (b.y - a.y);
            hits.push(Math.max(0, Math.min(512, Math.ceil(cross * unit - 512 * (x % scale) - 0.5))));
          }
        }
        hits.sort((a, b) => a - b);
        for (let j = 0; j < hits.length; j += 2)
          mask.fill(global ? 1 : 0, row * 512 + hits[j]!, row * 512 + hits[j + 1]!);
      }
    }
  return mask;
}
