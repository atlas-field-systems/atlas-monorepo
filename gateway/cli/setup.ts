import { isProgramKey } from "@atlas-field-systems/api";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { once } from "node:events";
import { isIP } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { connect } from "node:tls";
import { service } from "./service.js";
import { save } from "../src/instance.js";
import * as ip from "@atlas-field-systems/gateway/ip";

export function directory(name: string, creating = false) {
  if (!name || [".", ".."].includes(name) || name.includes("/")) throw Error("Expected a Gateway name");
  const dir = resolve(process.env.ATLAS_HOME ?? join(homedir(), ".atlas"), "gateways", name);
  if (creating && existsSync(dir)) throw Error(`Gateway ${name} is already set up.`);
  if (!creating && !existsSync(join(dir, "settings.json"))) throw Error(`Gateway ${name} is not set up.`);
  return dir;
}

const links = new Map([["ip", ip]]);
export const optionFlags = Object.fromEntries(Array.from(links.values()).flatMap(link =>
  link.options.map(({ name }) => [name, { type: "string" as const }])
));

export function fieldlink(name: string) {
  const link = links.get(name);
  if (!link) throw Error("Unknown Fieldlink");
  return link;
}

export async function trusted(core: string, ca?: string) {
  const { protocol, hostname, port } = new URL(core);
  if (protocol !== "https:") throw Error("Expected Core HTTPS address");
  const socket = connect({
    host: hostname, port: Number(port || 443), servername: isIP(hostname) ? undefined : hostname,
    ca,
  });
  try {
    await once(socket, "secureConnect");
    return true;
  } catch {
    return socket.authorizationError ? false : undefined;
  } finally {
    socket.destroy();
  }
}

export type Settings = {
  name: string;
  core: string;
  ca?: string;
  key?: string;
  fieldlink: string;
  options: Record<string, string>;
};

function prompts() {
  let hidden = false;
  const output = new Writable({
    write(chunk, _, done) {
      if (!hidden) process.stderr.write(chunk);
      done();
    },
  });
  const input = createInterface({ input: process.stdin, terminal: !!process.stdin.isTTY, output });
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
  return { ask, close: () => input.close() };
}

export async function readKey(file?: string, input?: ReturnType<typeof prompts>) {
  const terminal = input ?? prompts();
  try {
    const label = file ? "Gateway key" : "Gateway key (Enter for an open Run)";
    const value = file && file !== "-" ? readFileSync(file, "utf8").trim()
      : await terminal.ask(file && !process.stdin.isTTY ? "" : label, true);
    if ((file || value) && !isProgramKey(value)) throw Error("Invalid Gateway key");
    return value || undefined;
  } finally {
    if (!input) terminal.close();
  }
}

export async function setup(flags: Record<string, string | boolean | undefined>) {
  const input = prompts();
  const { ask } = input;
  try {
    const name = String(flags.name ?? await ask("Gateway name"));
    const dir = directory(name, true);
    const core = String(flags.core ?? await ask("Core HTTPS address"));
    let ca = flags.ca ? readFileSync(String(flags.ca), "utf8") : undefined;
    let valid = await trusted(core, ca);
    if (!ca && valid === false) {
      ca = readFileSync(await ask("Core CA file"), "utf8");
      valid = await trusted(core, ca);
    }
    if (valid === undefined) throw Error("Cannot reach Core. Check the address and network.");
    if (!valid) throw Error("Untrusted Core certificate. Check the CA file.");
    const key = flags.open ? undefined : await readKey(flags["key-file"] as string | undefined, input);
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
  } finally {
    input.close();
  }
}
