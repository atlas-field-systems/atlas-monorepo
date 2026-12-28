// Map tiles and terrain come from Core through the shared client.
import { addProtocol } from "maplibre-gl";
import type { ElevationSampler } from "ridgeline-map";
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
  const [, kind, z, x, y] = /atlas:\/\/(\w+)\/(\d+)\/(\d+)\/(\d+)/.exec(url)!;
  // MapLibre hands the buffer to a worker, so give it a copy.
  return { data: (await tile(kind, Number(z), Number(x), Number(y))).slice(0) };
});

const zoom = 12;
const size = 512;
const heights = new Map<string, Float32Array>();
function locate(lng: number, lat: number) {
  const n = 2 ** zoom;
  const x = ((lng + 180) / 360) * n;
  const y = ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n;
  return { x: Math.floor(x), y: Math.floor(y), px: Math.floor((x % 1) * size), py: Math.floor((y % 1) * size) };
}
/** Ground heights for drawing aircraft above the terrain. */
export const sampler: ElevationSampler = {
  sample(lng, lat) {
    const { x, y, px, py } = locate(lng, lat);
    return heights.get(x + "/" + y)?.[py * size + px] ?? null;
  },
  async prepare(positions) {
    const wanted = new Map(positions.map(([lng, lat]) => {
      const { x, y } = locate(lng, lat);
      return [x + "/" + y, [x, y]] as const;
    }));
    await Promise.all([...wanted].filter(([key]) => !heights.has(key)).map(async ([key, [x, y]]) => {
      const bitmap = await createImageBitmap(new Blob([await tile("terrain", zoom, x, y)]), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
      const context = new OffscreenCanvas(size, size).getContext("2d")!;
      context.drawImage(bitmap, 0, 0);
      const { data } = context.getImageData(0, 0, size, size);
      heights.set(key, Float32Array.from({ length: size * size }, (_, i) => data[i * 4] * 256 + data[i * 4 + 1] + data[i * 4 + 2] / 256 - 32768));
    }));
  },
};
