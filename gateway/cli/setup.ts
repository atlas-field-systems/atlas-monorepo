import * as z from "zod/mini";
import { save } from "../src/io.js";
import { isProgramKey } from "@atlas-field-systems/api";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { once } from "node:events";
import { isIP } from "node:net";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { connect } from "node:tls";
import { service } from "./service.js";
import { fieldlink, links, home } from "./fieldlinks.js";

export function directory(name: string | undefined, creating = false) {
  if (!name || [".", ".."].includes(name) || name.includes("/")) throw Error("Expected a Gateway name");
  const dir = resolve(home, "gateways", name);
  if (creating && existsSync(dir)) throw Error(`Gateway ${name} is already set up.`);
  if (!creating && !existsSync(join(dir, "settings.json"))) throw Error(`Gateway ${name} is not set up.`);
  return dir;
}

export const unreachable = "Cannot reach Core. Check the address and network.";
const untrusted = "Untrusted Core certificate. Check the CA file.";
export async function connectionError(core: string, ca?: string) {
  const { protocol, hostname, port } = new URL(core);
  if (protocol !== "https:") throw Error("Expected Core HTTPS address");
  const socket = connect({
    host: hostname, port: Number(port || 443), servername: isIP(hostname) ? undefined : hostname,
    ca,
  });
  try {
    await once(socket, "secureConnect");
  } catch {
    // A failed TCP connection may have no TLS verdict.
    const result: { authorizationError?: Error | null } = socket;
    return result.authorizationError ? untrusted : unreachable;
  } finally {
    socket.destroy();
  }
}

export const settings = z.object({
  name: z.string(), core: z.string(), ca: z.optional(z.string()), key: z.optional(z.string()),
  fieldlink: z.string(), options: z.record(z.string(), z.string()),
});
export type Settings = z.infer<typeof settings>;

function prompts() {
  let hidden = false;
  const output = new Writable({
    write(chunk: Uint8Array, _, done) {
      if (!hidden) process.stderr.write(chunk);
      done();
    },
  });
  const input = createInterface({ input: process.stdin, terminal: process.stdin.isTTY, output });
  const lines = input[Symbol.asyncIterator]();
  async function ask(label: string, secret = false) {
    hidden = secret;
    if (label) process.stderr.write(label + ": ");
    const answer = await lines.next();
    hidden = false;
    if (secret && process.stdin.isTTY) process.stderr.write("\n");
    if (answer.done || (!secret && !answer.value.trim())) throw Error("Expected " + label);
    return answer.value.trim();
  }
  return { ask, [Symbol.dispose]: () => input.close() };
}

async function keyFrom(file: string | undefined, ask: ReturnType<typeof prompts>["ask"]) {
  const label = file ? "Gateway key" : "Gateway key (Enter for an open Run)";
  const value = file && file !== "-" ? readFileSync(file, "utf8").trim()
    : await ask(file && !process.stdin.isTTY ? "" : label, true);
  if ((file || value) && !isProgramKey(value)) throw Error("Invalid Gateway key");
  return value || undefined;
}

export async function readKey(file: string) {
  using input = prompts();
  return await keyFrom(file, input.ask);
}

export async function setup(flags: Record<string, string | boolean | undefined> & { "key-file"?: string }) {
  using input = prompts();
  const { ask } = input;
  const name = String(flags.name ?? await ask("Gateway name"));
  const dir = directory(name, true);
  const core = String(flags.core ?? await ask("Core HTTPS address"));
  let ca = flags.ca ? readFileSync(String(flags.ca), "utf8") : undefined;
  let error = await connectionError(core, ca);
  if (!ca && error === untrusted) {
    ca = readFileSync(await ask("Core CA file"), "utf8");
    error = await connectionError(core, ca);
  }
  if (error) throw Error(error);
  const key = flags.open ? undefined : await keyFrom(flags["key-file"], ask);
  const link = String(flags.fieldlink ?? await ask("Fieldlink (" + [...links.keys()].join(", ") + ")"));
  const options: Record<string, string> = {};
  for (const option of fieldlink(link).options) {
    const value = String(flags[option.name] ?? await ask(option.label));
    options[option.name] = option.path ? resolve(value) : value;
  }
  mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
  mkdirSync(dir, { mode: 0o700 });
  save(join(dir, "settings.json"), { name, core, ca, key, fieldlink: link, options } satisfies Settings);
  const gateway = service(dir);
  gateway.install();
  return { name, unit: gateway.unit };
}
