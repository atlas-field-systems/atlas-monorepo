import * as z from "zod/mini";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isValue, type Value } from "@atlas-field-systems/protocol";
import { assignment } from "../sdk/index.js";

const remote = z.object({
  diagnosticInterval: z.number(), fieldlink: z.record(z.string(), z.custom<Value>(isValue)),
});
const instance = z.object({
  restart: z.optional(z.string()), remote: z.optional(remote), run: z.string(), gatewayId: z.string(),
  assets: z.array(z.tuple([z.string(), assignment])),
});
export type Instance = z.infer<typeof instance>;

export function readInstance(dir: string): Instance | undefined {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const file = join(dir, "instance.json");
  if (existsSync(file)) return instance.parse(JSON.parse(readFileSync(file, "utf8")));
}

export function save(file: string, data: unknown) {
  writeFileSync(file + ".tmp", JSON.stringify(data), { flush: true, mode: 0o600 });
  renameSync(file + ".tmp", file);
}
