import { fromArrayBuffer } from "geotiff";
import { onceLoaded, type Cache } from "../cache.js";

// NGA's global point grids start at 90 N, 180 W. The final longitude wraps to column zero.
async function grid(file: string, { download }: Cache) {
  const bytes = await download(file, "https://cdn.proj.org/" + file, "NGA grid unavailable");
  const source = bytes.buffer instanceof ArrayBuffer && bytes.byteLength === bytes.buffer.byteLength
    ? bytes.buffer : Uint8Array.from(bytes).buffer;
  const image = await (await fromArrayBuffer(source)).getImage();
  const width = image.getWidth(),
    height = image.getHeight();
  return async (longitudes: number[], latitudes: number[]) => {
    const xs = longitudes.map((lon) => ((lon + 180) / 360) * width);
    const ys = latitudes.map((lat) => ((90 - lat) / 180) * (height - 1));
    const left = Math.floor(Math.min(...xs)), top = Math.floor(Math.min(...ys));
    const right = Math.floor(Math.max(...xs)) + 2, bottom = Math.floor(Math.max(...ys)) + 2;
    const samples = await image.readRasters({
      window: [left, top, Math.min(width, right), bottom],
      interleave: true,
    });
    const seam =
      right > width
        ? await image.readRasters({ window: [0, top, 1, bottom], interleave: true })
        : undefined;
    function sample(x: number, y: number) {
      return x === width ? seam![y - top]! : samples[(y - top) * samples.width + x - left]!;
    }
    return (column: number, row: number) => {
      const x = xs[column]!, y = ys[row]!;
      const i = Math.floor(x), j = Math.floor(y);
      const a = sample(i, j) * (1 - x + i) + sample(i + 1, j) * (x - i);
      const b = sample(i, j + 1) * (1 - x + i) + sample(i + 1, j + 1) * (x - i);
      return a * (1 - y + j) + b * (y - j);
    };
  };
}

export function geoid(files: Cache) {
  const grids = onceLoaded(() => Promise.all([
    grid("us_nga_egm08_25.tif", files), grid("us_nga_egm96_15.tif", files),
  ]));
  return async (longitudes: number[], latitudes: number[]) => {
    const [egm08, egm96] = await grids();
    const [n08, n96] = await Promise.all([egm08(longitudes, latitudes), egm96(longitudes, latitudes)]);
    return (x: number, y: number) => n08(x, y) - n96(x, y);
  };
}
