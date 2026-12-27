import { fromArrayBuffer } from "geotiff";
import type { Cache, MapFetch } from "../cache.js";

// NGA's global point grids start at 90 N, 180 W. The final longitude wraps to column zero.
async function grid(file: string, get: MapFetch, cached: Cache) {
  const bytes = await cached(file, async () => {
    const response = await get("https://cdn.proj.org/" + file);
    if (!response.ok) throw Error("NGA grid unavailable");
    return Buffer.from(await response.arrayBuffer());
  });
  const image = await (
    await fromArrayBuffer(
      bytes.byteLength === bytes.buffer.byteLength
        ? (bytes.buffer as ArrayBuffer)
        : Uint8Array.from(bytes).buffer,
    )
  ).getImage();
  const width = image.getWidth(),
    height = image.getHeight();
  return async (longitudes: number[], latitudes: number[]) => {
    const xs = longitudes.map((lon) => ((lon + 180) / 360) * width);
    const ys = latitudes.map((lat) => ((90 - lat) / 180) * (height - 1));
    const left = Math.floor(xs[0]),
      top = Math.floor(ys[0]);
    const right = Math.floor(xs.at(-1)!) + 2,
      bottom = Math.floor(ys.at(-1)!) + 2;
    const samples = await image.readRasters({
      window: [left, top, Math.min(width, right), bottom],
      interleave: true,
    });
    const seam =
      right > width
        ? await image.readRasters({ window: [0, top, 1, bottom], interleave: true })
        : undefined;
    function sample(x: number, y: number) {
      return x === width ? seam![y - top] : samples[(y - top) * samples.width + x - left];
    }
    return (column: number, row: number) => {
      const x = xs[column],
        y = ys[row],
        i = Math.floor(x),
        j = Math.floor(y);
      const a = sample(i, j) * (1 - x + i) + sample(i + 1, j) * (x - i);
      const b = sample(i, j + 1) * (1 - x + i) + sample(i + 1, j + 1) * (x - i);
      return a * (1 - y + j) + b * (y - j);
    };
  };
}

export function geoid(get: MapFetch, cached: Cache) {
  async function load() {
    return Promise.all(
      ["us_nga_egm08_25.tif", "us_nga_egm96_15.tif"].map((file) => grid(file, get, cached)),
    );
  }
  let grids: ReturnType<typeof load> | undefined;
  return async (longitudes: number[], latitudes: number[]) => {
    grids ??= load().catch((error) => {
      grids = undefined;
      throw error;
    });
    const [n08, n96] = await Promise.all(
      (await grids).map((window) => window(longitudes, latitudes)),
    );
    return (x: number, y: number) => n08(x, y) - n96(x, y);
  };
}
