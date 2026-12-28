import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import * as ip from "@atlas-field-systems/gateway/ip";
import type { FieldlinkModule } from "@atlas-field-systems/gateway/sdk";

export const home = resolve(process.env.ATLAS_HOME ?? join(homedir(), ".atlas"));
const folder = join(home, "fieldlinks");
const manifest = join(folder, "package.json");
export const links = new Map<string, FieldlinkModule>([[ip.type, ip]]);

export async function loadFieldlinks() {
  if (!existsSync(manifest)) return;
  const { dependencies } = JSON.parse(readFileSync(manifest, "utf8"));
  const require = createRequire(manifest);
  for (const name of Object.keys(dependencies)) {
    const link: FieldlinkModule = await import(pathToFileURL(require.resolve(name)).href);
    links.set(link.type, link);
  }
}

export async function install(file: string) {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  execFileSync("npm", ["install", "--prefix", folder, "--offline", "--no-audit", "--ignore-scripts",
    "--no-update-notifier", realpathSync(file)], { stdio: "pipe" });
  await loadFieldlinks();
  return [...links.keys()].filter(name => name !== ip.type);
}

export function fieldlink(name: string) {
  const link = links.get(name);
  if (!link) throw Error("Unknown Fieldlink");
  return link;
}
