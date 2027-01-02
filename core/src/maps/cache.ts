import { mkdir, readFile, rm, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export type MapFetch = (url: string) => Promise<Response>;

type Validate = (bytes: Buffer) => boolean;

export function cache(root: string, get: MapFetch) {
  const pending = new Map<string, Promise<Buffer>>();
  async function load(file: string, produce: () => Promise<Buffer>, valid: Validate) {
    try {
      const bytes = await readFile(file);
      if (valid(bytes)) return bytes;
      await rm(file);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
    const bytes = await produce();
    if (!valid(bytes)) throw Error("Invalid map data");
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file + ".tmp", bytes);
    await rename(file + ".tmp", file);
    return bytes;
  }
  function cached(name: string, produce: () => Promise<Buffer>, valid: Validate = () => true) {
    const active = pending.get(name);
    if (active) return active;
    const work = load(join(root, name), produce, valid).finally(() => pending.delete(name));
    pending.set(name, work);
    return work;
  }
  function download(name: string, url: string, error: string, valid?: Validate) {
    return cached(name, async () => {
      const response = await get(url);
      if (!response.ok) throw Error(error);
      return Buffer.from(await response.arrayBuffer());
    }, valid);
  }
  return { get, cached, download, stored: (name: string) => readFile(join(root, name)) };
}
export type Cache = ReturnType<typeof cache>;

// The grids and index stay in memory after the first successful download.
export function onceLoaded<T>(load: () => Promise<T>) {
  let result: Promise<T> | undefined;
  return () => result ??= load().catch((error: unknown) => {
    result = undefined;
    throw error;
  });
}
