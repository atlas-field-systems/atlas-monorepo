import { readdirSync } from "node:fs";
import { isInstant } from "@atlas-field-systems/api";

export function activeRun(data: string) {
  return readdirSync(data)
    .filter((name) => name.endsWith(".jsonl"))
    .map((name) => name.slice(0, -".jsonl".length))
    .find(isInstant);
}
