import { existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { isMapSelection, type Api } from "@atlas-field-systems/api";
import { cache, type MapFetch } from "./cache.js";
import { tiles, openFreeMap } from "./openfreemap/index.js";
import { terrain, mapterhorn } from "./mapterhorn/index.js";

export function openMaps(
  data: string,
  get: MapFetch = (url) => fetch(url, { signal: AbortSignal.timeout(60000) }),
) {
  const root = join(data, "maps");
  const cached = cache(root);
  const vectors = openFreeMap(get, cached);
  const ground = mapterhorn(get, cached, root);

  const file = join(data, "providers.json");
  let selection: Api["MapSelection"] = {
    tiles: { provider: tiles.provider },
    terrain: { provider: terrain.provider },
  };
  if (existsSync(file)) {
    const saved: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!isMapSelection(saved)) throw Error("Invalid map settings");
    selection = saved;
  }
  function providers() {
    return {
      tiles: { provider: selection.tiles.provider, keySet: !!selection.tiles.key },
      terrain: { provider: selection.terrain.provider, keySet: !!selection.terrain.key },
    };
  }
  return {
    async prepare(
      outline: Api["AreaOutline"],
      signal: AbortSignal,
      progress: (percent: number) => void,
    ) {
      const base = vectors.plan(outline);
      const surface = await ground.plan(outline);
      const total = base.count + surface.count;
      let done = 0;
      for (const [source, work] of [[vectors, base], [ground, surface]] as const) {
        for (const xyz of work.tiles()) {
          signal.throwIfAborted();
          await source.tile(...xyz);
          signal.throwIfAborted();
          progress(Math.floor((++done * 100) / total));
        }
      }
    },
    terrainTile: ground.tile,
    vectorTile: vectors.tile,
    heightAt: ground.heightAt,
    info: { tiles, terrain },
    providers,
    select(input: Api["MapSelection"]) {
      for (const kind of ["tiles", "terrain"] as const) {
        if (input[kind].key === undefined) input[kind].key = selection[kind].key;
      }
      writeFileSync(file + ".tmp", JSON.stringify(input), { mode: 0o600 });
      renameSync(file + ".tmp", file);
      selection = input;
      return providers();
    },
  };
}
