import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { heights } from "./heights.js";
import { plan, pyramid, range, type Outline } from "../area.js";
import sharp from "sharp";
import { glo30Mask } from "./coverage.js";
import { geoid } from "./geoid.js";
import type { Cache, MapFetch } from "../cache.js";

export const terrain = {
  provider: "mapterhorn",
  maxZoom: 18,
  credits: [{ name: "© Mapterhorn", url: "https://mapterhorn.com/attribution" }],
} as const;

function elevationSource(get: MapFetch, cached: Cache) {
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
function validIndex(bytes: Buffer) {
  try {
    const { items } = JSON.parse(bytes.toString());
    return (
      Array.isArray(items) &&
      items.every(
        (a: Archive) =>
          Number.isFinite(a.min_lon) &&
          Number.isFinite(a.max_lon) &&
          Number.isFinite(a.min_lat) &&
          Number.isFinite(a.max_lat) &&
          Number.isInteger(a.max_zoom),
      )
    );
  } catch {
    return false;
  }
}

function detail(get: MapFetch, cached: Cache) {
  let archives: Archive[] | undefined;
  async function index() {
    if (!archives) {
      const bytes = await cached(
        "mapterhorn/download_urls.json",
        async () => {
          const response = await get("https://download.mapterhorn.com/download_urls.json");
          if (!response.ok) throw Error("Detail index unavailable");
          return Buffer.from(await response.arrayBuffer());
        },
        validIndex,
      );
      archives = JSON.parse(bytes.toString()).items as Archive[];
    }
    return archives;
  }
  async function at(latitude: number, longitude: number) {
    const archives = await index();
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
  }
  async function terrainPlan(outline: Outline) {
    const ranges = pyramid(outline, 12);
    for (const a of await index()) {
      const clipped = {
        west: Math.max(outline.west, a.min_lon),
        east: Math.min(outline.east, a.max_lon),
        south: Math.max(outline.south, a.min_lat),
        north: Math.min(outline.north, a.max_lat),
      };
      if (clipped.west > clipped.east || clipped.south > clipped.north) continue;
      for (let z = 13; z <= Math.min(a.max_zoom, terrain.maxZoom); z++)
        ranges.push(range(clipped, z));
    }
    return plan(disjoint(ranges));
  }
  return { at, terrainPlan };
}

// Archive bounds overlap. Split at column boundaries, then merge the row spans
// within each strip so shared tiles contribute to progress just once.
function disjoint(ranges: ReturnType<typeof range>[]) {
  const result: typeof ranges = [];
  for (const z of new Set(ranges.map((r) => r.z))) {
    const group = ranges.filter((r) => r.z === z);
    const edges = [...new Set(group.flatMap((r) => [r.left, r.right + 1]))].sort((a, b) => a - b);
    for (let i = 1; i < edges.length; i++) {
      const left = edges[i - 1],
        right = edges[i] - 1;
      const spans = group
        .filter((r) => r.left <= left && r.right >= right)
        .sort((a, b) => a.top - b.top);
      let current: ReturnType<typeof range> | undefined;
      for (const span of spans) {
        if (current && span.top <= current.bottom + 1)
          current.bottom = Math.max(current.bottom, span.bottom);
        else {
          current = { ...span, left, right };
          result.push(current);
        }
      }
    }
  }
  return result;
}

export function mapterhorn(get: MapFetch, cached: Cache, root: string) {
  const { at, terrainPlan } = detail(get, cached);
  const elevation = elevationSource(get, cached);
  const path = (z: number, x: number, y: number) =>
    terrain.provider + "/" + z + "/" + x + "/" + y + ".png";
  const stored = (z: number, x: number, y: number) => readFile(join(root, path(z, x, y)));
  const load = (z: number, x: number, y: number) => cached(path(z, x, y), () => elevation(z, x, y));
  return {
    info: terrain,
    plan: terrainPlan,
    heightAt: heights(at, load, stored),
    async tile(z: number, x: number, y: number) {
      const bytes = await load(z, x, y);
      return bytes.length ? bytes : undefined;
    },
  };
}
