#!/usr/bin/env node
import * as z from "zod/mini";
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { setDefaultCACertificates } from "node:tls";
import { parseArgs } from "node:util";
import { temporaryStorage } from "../src/reports.js";
import { start } from "../src/gateway.js";
import { createRoverFile } from "../fieldlinks/ip/files.js";
import { fieldlink, install, links, loadFieldlinks } from "./fieldlinks.js";
import { directory, setup, readKey, trusted, settings as settingsFile, type Settings } from "./setup.js";
import { service } from "./service.js";

const json = process.argv.includes("--json");
const commandName = process.argv[2] ?? "";
function output(message: string, fields: unknown) {
  console.log(json ? JSON.stringify(fields) : message);
}

function settings(dir: string): Settings {
  return settingsFile.parse(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")));
}

async function run(config: Settings, dir?: string, ready?: (reason?: string) => void) {
  if (config.ca) setDefaultCACertificates([config.ca]);
  async function startup(failure?: string) {
    let reason = failure;
    if (failure) {
      if (failure === "Connection failed.") {
        reason = await trusted(config.core, config.ca) === false
          ? "Untrusted Core certificate. Check the CA file."
          : "Cannot reach Core. Check the address and network.";
      }
      console.log(JSON.stringify({ at: new Date().toISOString(), event: "waiting", reason }));
    }
    ready?.(reason);
  }
  const storage = dir ?? temporaryStorage();
  for (;;) {
    const link = fieldlink(config.fieldlink).default(config.options);
    await start(config, link, storage, startup);
    // systemd replaces the saved process. Keep the foreground terminal and piped key.
    if (ready) process.exit(75);
  }
}

async function command() {
  if (["setup", "start", "serve"].includes(commandName)) await loadFieldlinks();
  const optionFlags = Object.fromEntries(Array.from(links.values()).flatMap(link =>
    link.options.map(({ name }) => [name, { type: "string" as const }])
  ));
  const { positionals: [action, name, target], values } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean" },
      instance: { type: "string" },
      "key-file": { type: "string" },
      fieldlink: { type: "string" },
      name: { type: "string" },
      core: { type: "string" },
      id: { type: "string" },
      ...optionFlags,
      open: { type: "boolean" },
      json: { type: "boolean" },
      out: { type: "string" },
      ca: { type: "string" },
    },
  });
  if (!action || action === "help" || values.help) {
    const commands = ["setup", "rover-file NAME", "start NAME", "stop NAME", "logs NAME", "boot enable|disable NAME", "fieldlink install FILE.tgz", "update FILE.tgz"];
    return output(commands.map(command => "atlas-gateway " + command).join("\n"), { commands });
  }
  const flags: Record<string, string | boolean | undefined> = values;
  if (action === "fieldlink") {
    if (name !== "install" || !target) throw Error("Expected fieldlink install FILE.tgz");
    const installed = await install(target);
    return output("Installed Fieldlinks: " + installed.join(", "), { installed });
  }
  if (action === "setup") {
    const saved = await setup(values);
    return output(saved.name + " set up", saved);
  }
  if (action === "rover-file") {
    const trust = name ? settings(directory(name)).options.trust : flags.trust;
    return createRoverFile({ ...values, trust: typeof trust === "string" ? trust : undefined });
  }
  if (action === "serve") {
    let previous: string | undefined;
    return run(settings(name!), name, (status = "") => {
      if (status !== previous) execFileSync("systemd-notify", ["--ready", "--status=" + status]);
      previous = status;
    });
  }
  if (action === "start" && !name) {
    const { core, name, fieldlink: link, ca } = values;
    if (!core || !name || !link) throw Error("Expected start NAME or start --name NAME --fieldlink ip --core URL --trust FILE");
    const options: Record<string, string> = {};
    for (const option of fieldlink(link).options) {
      if (!flags[option.name]) throw Error("Expected --" + option.name);
      options[option.name] = String(flags[option.name]);
    }
    const file = values["key-file"];
    return run({ core, name, fieldlink: link, options, ca: ca && readFileSync(ca, "utf8"),
      key: file && await readKey(file) }, values.instance);
  }
  if (action === "update") {
    if (!name) throw Error("Expected update FILE.tgz");
    // npm installs the scoped package in PREFIX/lib/node_modules/@atlas-field-systems/gateway-cli.
    const prefix = resolve(import.meta.dirname, "../../../..");
    execFileSync("npm", ["install", "--global", "--prefix", prefix, "--offline", "--no-audit",
      "--ignore-scripts", "--no-update-notifier", realpathSync(name)], { stdio: "pipe" });
    const manifest = readFileSync(join(import.meta.dirname, "package.json"), "utf8");
    const { version } = z.object({ version: z.string() }).parse(JSON.parse(manifest));
    return output("Gateway " + version + " installed. Restart each Gateway when ready.", { version });
  }
  if (action === "boot") {
    const result = service(directory(target)).boot(name);
    return output("Boot startup " + name + "d for " + target, result);
  }
  const gateway = service(directory(name));
  if (action === "logs") {
    const rows = gateway.logs();
    const lines = rows.map(({ at, event, ...fields }) => {
      const details = Object.entries(fields).map(([key, value]) => key + "=" + value);
      return [at, event, ...details].join(" ");
    });
    return output(lines.join("\n"), rows);
  }
  if (action !== "start" && action !== "stop") throw Error("Expected setup, start, stop, boot, fieldlink, update, logs or rover-file");
  const running = action === "start";
  const warning = gateway[action]() || undefined;
  const status = running ? " running" : " stopped";
  output(name + status + (warning ? ". " + warning : ""), { name, running, unit: gateway.unit, warning });
}

try {
  await command();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  if (commandName === "serve") console.log(JSON.stringify({ at: new Date().toISOString(), event: "error", error: message }));
  else console.error(json ? JSON.stringify({ error: message }) : message);
  process.exit(commandName === "serve" ? 78 : 1);
}
