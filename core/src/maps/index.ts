import type { HeightAt } from "../regions.js";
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
  const tileProviders = { [tiles.provider]: openFreeMap(get, cached) };
  const terrainProviders = { [terrain.provider]: mapterhorn(get, cached, root) };

  const file = join(data, "providers.json");
  let selection: Api["MapSelection"] = {
    tiles: { provider: tiles.provider },
    terrain: { provider: terrain.provider },
  };
  if (existsSync(file)) {
    const saved = JSON.parse(readFileSync(file, "utf8"));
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
      const base = tileProviders[selection.tiles.provider];
      const ground = terrainProviders[selection.terrain.provider];
      const vectors = base.plan(outline);
      const surface = await ground.plan(outline);
      const total = vectors.count + surface.count;
      let done = 0;
      for (const [source, work] of [
        [base, vectors],
        [ground, surface],
      ] as const) {
        for (const batch of work.batches()) {
          for (const xyz of batch) {
            if (signal.aborted) return;
            await source.tile(...xyz);
            if (signal.aborted) return;
            progress(Math.floor((++done * 100) / total));
          }
        }
      }
    },
    get terrainTile() {
      return terrainProviders[selection.terrain.provider].tile;
    },
    get vectorTile() {
      return tileProviders[selection.tiles.provider].tile;
    },
    heightAt: (point: Parameters<HeightAt>[0]) =>
      terrainProviders[selection.terrain.provider].heightAt(point),
    get info() {
      return {
        tiles: tileProviders[selection.tiles.provider].info,
        terrain: terrainProviders[selection.terrain.provider].info,
      };
    },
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
