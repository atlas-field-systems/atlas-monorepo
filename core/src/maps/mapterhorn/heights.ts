import sharp from "sharp";
import type { HeightAt } from "../../regions.js";

type Tile = (z: number, x: number, y: number) => Promise<Buffer>;
export function heights(
  detail: (latitude: number, longitude: number) => Promise<number>,
  tile: Tile,
  stored: Tile,
): HeightAt {
  // Keep a small working set for the ten-metre steps of adjacent rays.
  const recent = new Map<string, Buffer>();
  return async ({ latitude, longitude }) => {
    const u = (longitude + 180) / 360;
    const v = (1 - Math.asinh(Math.tan((latitude * Math.PI) / 180)) / Math.PI) / 2;
    if (v < 0 || v >= 1) return;
    // A direct tile request can populate the cache without the archive index.
    const available = await detail(latitude, longitude).catch(() => undefined);
    const zoom = available ?? 18;
    let offline = available === undefined;
    for (let z = zoom; z >= 12; z--) {
      const size = 512 * 2 ** z;
      const px = Math.min(size - 1, Math.floor(u * size)),
        py = Math.floor(v * size);
      const x = Math.floor(px / 512),
        y = Math.floor(py / 512);
      const key = z + "/" + x + "/" + y;
      let pixels = recent.get(key);
      if (!pixels) {
        let bytes: Buffer;
        if (offline) {
          try {
            bytes = await stored(z, x, y);
          } catch {
            continue;
          }
        } else {
          try {
            bytes = await tile(z, x, y);
          } catch {
            offline = true;
            continue;
          }
        }
        pixels = bytes.length ? await sharp(bytes).raw().toBuffer() : bytes;
        if (recent.size === 16) recent.delete(recent.keys().next().value!);
        recent.set(key, pixels);
      }
      if (!pixels.length) continue;
      return pixels.readUIntBE(((py % 512) * 512 + (px % 512)) * 3, 3) / 256 - 32768;
    }
  };
}
