import { renameSync, writeFileSync } from "node:fs";

export function log(event: string, fields?: object) {
  console.log(JSON.stringify({ event, at: new Date().toISOString(), ...fields }));
}

export function reasonOf(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function save(file: string, data: unknown) {
  writeFileSync(file + ".tmp", JSON.stringify(data), { flush: true, mode: 0o600 });
  renameSync(file + ".tmp", file);
}
