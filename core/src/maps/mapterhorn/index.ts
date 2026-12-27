import sharp from "sharp";
import { glo30Mask } from "./coverage.js";
import { geoid } from "./geoid.js";
import type { Cache, MapFetch } from "../cache.js";

export const terrain = {
  provider: "mapterhorn",
  maxZoom: 18,
  credits: [{ name: "© Mapterhorn", url: "https://mapterhorn.com/attribution" }],
} as const;

export function mapterhorn(get: MapFetch, cached: Cache) {
  const correction = geoid(get, cached);
  return async (z: number, x: number, y: number) => {
    const response = await get("https://tiles.mapterhorn.com/" + z + "/" + x + "/" + y + ".webp");
    if (response.status === 404 && z > 12) return Buffer.alloc(0);
    if (!response.ok) throw Error("Terrain unavailable");
    const { data, info } = await sharp(await response.arrayBuffer())
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (info.width !== 512 || info.height !== 512 || info.channels !== 3)
      throw Error("Invalid terrain");
    const mask = await glo30Mask(get, cached, z, x, y);
    if (mask.includes(1)) {
      const centres = Array.from({ length: 512 }, (_, i) => (i + 0.5) / 512);
      const delta = await correction(
        centres.map((v) => ((x + v) / 2 ** z) * 360 - 180),
        centres.map(
          (v) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + v)) / 2 ** z))) * 180) / Math.PI,
        ),
      );
      // Terrarium stores (H + 32768) * 256 as a big-endian RGB integer.
      for (let i = 0; i < mask.length; i++) {
        if (!mask[i]) continue;
        data.writeUIntBE(
          data.readUIntBE(3 * i, 3) + Math.round(256 * delta(i % 512, Math.floor(i / 512))),
          3 * i,
          3,
        );
      }
    }
    return sharp(data, { raw: info }).png().toBuffer();
  };
}

type Archive = {
  min_lon: number;
  max_lon: number;
  min_lat: number;
  max_lat: number;
  max_zoom: number;
};
export function detail(get: MapFetch, cached: Cache) {
  let archives: Archive[] | undefined;
  return async (latitude: number, longitude: number) => {
    if (!archives) {
      const bytes = await cached("mapterhorn/download_urls.json", async () => {
        const response = await get("https://download.mapterhorn.com/download_urls.json");
        if (!response.ok) throw Error("Detail index unavailable");
        return Buffer.from(await response.arrayBuffer());
      });
      archives = JSON.parse(bytes.toString()).items as Archive[];
    }
    let zoom = 12;
    for (const a of archives) {
      if (
        longitude >= a.min_lon &&
        longitude < a.max_lon &&
        latitude > a.min_lat &&
        latitude <= a.max_lat
      )
        zoom = Math.max(zoom, a.max_zoom);
    }
    return Math.min(zoom, terrain.maxZoom);
  };
}
