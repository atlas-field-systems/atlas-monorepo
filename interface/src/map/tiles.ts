// Map tiles and terrain come from Core through the shared client.
import { addProtocol } from "maplibre-gl";
import type { ElevationSampler } from "ridgeline-map";
import { create } from "zustand";
import { desk } from "../core";

const kept = new Map<string, Promise<ArrayBuffer>>();
function tile(kind: string, z: number, x: number, y: number) {
  const key = [kind, z, x, y].join("/");
  let bytes = kept.get(key);
  if (!bytes) {
    bytes = (kind === "terrain" ? desk.terrainTile(z, x, y) : desk.vectorTile(z, x, y)).then(b => b.buffer);
    bytes.catch(() => kept.delete(key));
    kept.set(key, bytes);
    if (kept.size > 160) kept.delete(kept.keys().next().value!);
  }
  return bytes;
}
addProtocol("atlas", async ({ url }) => {
  const { hostname, pathname } = new URL(url);
  const [, z, x, y] = pathname.split("/");
  // MapLibre hands the buffer to a worker, so give it a copy.
  return { data: (await tile(hostname, Number(z), Number(x), Number(y))).slice(0) };
});

const zoom = 12;
const size = 512;
const heights = new Map<string, Float32Array>();
/** Goes up whenever more ground is known. */
export const useHeights = create(() => 0);
function locate(lng: number, lat: number) {
  const n = 2 ** zoom;
  const x = ((lng + 180) / 360) * n;
  const y = ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n;
  return { x: Math.floor(x), y: Math.floor(y), px: (x % 1) * size - 0.5, py: (y % 1) * size - 0.5 };
}
/** Ground heights for drawing aircraft above the terrain. */
export const sampler = {
  sample(lng, lat) {
    const { x, y, px, py } = locate(lng, lat);
    const known = heights.get(x + "/" + y);
    if (!known) return null;
    const inside = (value: number) => Math.min(size - 1, Math.max(0, value));
    const left = Math.floor(px), top = Math.floor(py);
    const row = (line: number) => {
      const a = known[inside(line) * size + inside(left)]!, b = known[inside(line) * size + inside(left + 1)]!;
      return a + (b - a) * (px - left);
    };
    return row(top) + (row(top + 1) - row(top)) * (py - top);
  },
  async prepare(positions) {
    const wanted = new Map(positions.map(([lng, lat]) => {
      const { x, y } = locate(lng, lat);
      return [x + "/" + y, [x, y]] as const;
    }));
    const missing = [...wanted].filter(([key]) => !heights.has(key));
    if (!missing.length) return;
    const loaded = await Promise.all(missing.map(async ([key, [x, y]]) => {
      const bytes = await tile("terrain", zoom, x, y).catch(() => undefined);
      if (!bytes) return false;
      const bitmap = await createImageBitmap(new Blob([bytes]), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
      const context = new OffscreenCanvas(size, size).getContext("2d")!;
      context.drawImage(bitmap, 0, 0);
      const { data } = context.getImageData(0, 0, size, size);
      // Terrarium encodes (height + 32768) * 256 in the RGB bytes. Discard alpha.
      const rgba = new DataView(data.buffer, data.byteOffset, data.byteLength);
      heights.set(key, Float32Array.from({ length: size * size }, (_, i) => (rgba.getUint32(i * 4) >>> 8) / 256 - 32768));
      return true;
    }));
    if (loaded.some(Boolean)) useHeights.setState(known => known + 1, true);
  },
} satisfies ElevationSampler;
