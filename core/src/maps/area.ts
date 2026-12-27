import type { Api } from "@atlas-field-systems/api";

export type Outline = Api["AreaOutline"];
export type XYZ = [number, number, number];

export function range({ west, east, north, south }: Outline, z: number) {
  const n = 2 ** z;
  const tile = (v: number) => Math.max(0, Math.min(n - 1, Math.floor(n * v)));
  const x = (lon: number) => tile((lon + 180) / 360);
  const y = (lat: number) => tile((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2);
  return { z, left: x(west), right: x(east), top: y(north), bottom: y(south) };
}

type Range = ReturnType<typeof range>;

export function pyramid(outline: Outline, maxZoom: number) {
  return Array.from({ length: maxZoom + 1 }, (_, z) => range(outline, z));
}

// Count without enumerating the tiles. Only the current batch needs to fit in memory.
export function plan(ranges: Range[], limit = 1) {
  const count = ranges.reduce((n, r) => n + (r.right - r.left + 1) * (r.bottom - r.top + 1), 0);
  function* batches() {
    let batch: XYZ[] = [];
    for (const { z, top, bottom, left, right } of ranges)
      for (let x = left; x <= right; x++)
        for (let y = top; y <= bottom; y++) {
          batch.push([z, x, y]);
          if (batch.length === limit) {
            yield batch;
            batch = [];
          }
        }
    if (batch.length) yield batch;
  }
  return { count, batches };
}
