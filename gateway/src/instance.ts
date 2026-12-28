import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Value } from "@atlas-field-systems/protocol";
import type { Assignment } from "@atlas-field-systems/gateway/sdk";

export type Instance = {
  restart?: { managementId: string; assetIds: string[] };
  remote?: { diagnosticInterval: number; fieldlink: Record<string, Value> };
  run: string;
  gatewayId: string;
  assets: [string, Assignment][];
};

export function readInstance(dir: string): Instance | undefined {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const file = join(dir, "instance.json");
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
}

export function save(file: string, data: unknown) {
  writeFileSync(file + ".tmp", JSON.stringify(data), { flush: true, mode: 0o600 });
  renameSync(file + ".tmp", file);
}
