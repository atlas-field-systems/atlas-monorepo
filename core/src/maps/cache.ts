import { mkdir, readFile, rm, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export type MapFetch = (url: string) => Promise<Response>;

type Validate = (bytes: Buffer) => boolean;

export function cache(root: string) {
  const pending = new Map<string, Promise<Buffer>>();
  async function load(file: string, produce: () => Promise<Buffer>, valid?: Validate) {
    try {
      const bytes = await readFile(file);
      if (!valid || valid(bytes)) return bytes;
      await rm(file);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
    const bytes = await produce();
    if (valid && !valid(bytes)) throw Error("Invalid map data");
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file + ".tmp", bytes);
    await rename(file + ".tmp", file);
    return bytes;
  }
  return (name: string, produce: () => Promise<Buffer>, valid?: Validate) => {
    const active = pending.get(name);
    if (active) return active;
    const work = load(join(root, name), produce, valid).finally(() => pending.delete(name));
    pending.set(name, work);
    return work;
  };
}
export type Cache = ReturnType<typeof cache>;
