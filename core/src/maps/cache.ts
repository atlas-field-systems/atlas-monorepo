import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export type MapFetch = (url: string) => Promise<Response>;

export function cache(root: string) {
  const pending = new Map<string, Promise<Buffer>>();
  async function load(file: string, produce: () => Promise<Buffer>) {
    try {
      return await readFile(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const bytes = await produce();
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file + ".tmp", bytes);
    await rename(file + ".tmp", file);
    return bytes;
  }
  return (name: string, produce: () => Promise<Buffer>) => {
    const active = pending.get(name);
    if (active) return active;
    const work = load(join(root, name), produce).finally(() => pending.delete(name));
    pending.set(name, work);
    return work;
  };
}
export type Cache = ReturnType<typeof cache>;
