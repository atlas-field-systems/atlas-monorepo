import type { HeightAt } from "../regions.js";
import { existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isMapSelection, type Api } from "@atlas-field-systems/api";
import { cache, type MapFetch } from "./cache.js";
import { tiles, openFreeMap, tilePlan } from "./openfreemap/index.js";
import { terrain, mapterhorn, detail } from "./mapterhorn/index.js";
import { heights } from "./mapterhorn/heights.js";

export function openMaps(
  data: string,
  get: MapFetch = (url) => fetch(url, { signal: AbortSignal.timeout(60000) }),
) {
  const root = join(data, "maps");
  const cached = cache(root);
  const { at, terrainPlan } = detail(get, cached);
  const elevation = mapterhorn(get, cached);
  const vector = openFreeMap(get);
  const path = (z: number, x: number, y: number) =>
    terrain.provider + "/" + z + "/" + x + "/" + y + ".png";
  const stored = (z: number, x: number, y: number) => readFile(join(root, path(z, x, y)));
  const terrainTile = (z: number, x: number, y: number) =>
    cached(path(z, x, y), () => elevation(z, x, y));
  const tileProviders = {
    [tiles.provider]: {
      info: tiles,
      plan: tilePlan,
      tile: (z: number, x: number, y: number) =>
        cached(tiles.provider + "/" + z + "/" + x + "/" + y + ".pbf", () => vector(z, x, y)),
    },
  };
  const terrainProviders = {
    [terrain.provider]: {
      info: terrain,
      plan: terrainPlan,
      tile: terrainTile,
      heightAt: heights(at, terrainTile, stored),
    },
  };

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
