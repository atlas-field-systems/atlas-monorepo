import * as z from "zod/mini";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import * as ip from "@atlas-field-systems/gateway/ip";
import type { FieldlinkModule } from "@atlas-field-systems/gateway/sdk";

export const home = resolve(process.env.ATLAS_HOME ?? join(homedir(), ".atlas"));
const folder = join(home, "fieldlinks");
const failures: string[] = [];
export const links = new Map<string, FieldlinkModule>([[ip.type, ip]]);

function packages(dir: string) {
  const manifest = join(dir, "package.json");
  if (!existsSync(manifest)) return [];
  const data = z.object({ dependencies: z.record(z.string(), z.string()) });
  return Object.keys(data.parse(JSON.parse(readFileSync(manifest, "utf8"))).dependencies);
}

async function load(dir: string, name: string) {
  const require = createRequire(join(dir, "package.json"));
  const module: unknown = await import(pathToFileURL(require.resolve(name)).href);
  const text = z.string().check(z.minLength(1));
  const result = z.object({
    default: z.custom<FieldlinkModule["default"]>(value => typeof value === "function"),
    type: text, options: z.array(z.object({ name: text, label: text, path: z.optional(z.boolean()) })),
  }).safeParse(module);
  if (!result.success) throw Error("Expected a type, options and a Fieldlink factory.");
  return result.data;
}

export async function loadFieldlinks() {
  for (const name of packages(folder)) {
    try {
      const link = await load(folder, name);
      links.set(link.type, link);
    } catch (error) {
      failures.push(name + " could not load. " + (error instanceof Error ? error.message : String(error)));
    }
  }
}

export async function install(file: string) {
  const add = (dir: string) => execFileSync("npm", ["install", "--prefix", dir, "--offline", "--no-audit",
    "--ignore-scripts", "--no-update-notifier", realpathSync(file)], { stdio: "pipe" });
  // Probe in a fresh installation so even a bad upgrade leaves the working version intact.
  const trial = mkdtempSync(join(tmpdir(), "atlas-fieldlink-"));
  try {
    add(trial);
    await load(trial, packages(trial)[0]!);
  } catch (error) {
    const reason = error instanceof Error && "code" in error && error.code === "MODULE_NOT_FOUND"
      ? "No loadable entry point." : (error instanceof Error ? error.message : String(error)).split("\n")[0];
    throw Error(basename(file) + " is not a usable Fieldlink. " + reason);
  } finally {
    rmSync(trial, { recursive: true, force: true });
  }
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  add(folder);
  await loadFieldlinks();
  return [...links.keys()].filter(name => name !== ip.type);
}

export function fieldlink(name: string) {
  const link = links.get(name);
  if (!link) throw Error(["Unavailable Fieldlink " + name, ...failures].join(". "));
  return link;
}
