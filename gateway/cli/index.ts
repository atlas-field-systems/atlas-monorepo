#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setDefaultCACertificates } from "node:tls";
import { parseArgs } from "node:util";
import { start } from "../src/gateway.js";
import { createRoverFile } from "../fieldlinks/ip/files.js";
import { directory, optionFlags, setup, readKey, trusted, fieldlink, type Settings } from "./setup.js";
import { service } from "./service.js";

const json = process.argv.includes("--json");
function output(message: string, fields: unknown) {
  console.log(json ? JSON.stringify(fields) : message);
}

function settings(dir: string): Settings {
  return JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
}

async function run(config: Settings, dir?: string, ready?: () => void) {
  if (config.ca) setDefaultCACertificates([config.ca]);
  const link = fieldlink(config.fieldlink).default(config.options);
  await start(config.core, config.name, link, dir, config.key, async failure => {
    if (failure) {
      let reason = failure;
      if (failure === "Connection failed.") {
        reason = await trusted(config.core, config.ca) === false
          ? "Untrusted Core certificate. Check the CA file."
          : "Cannot reach Core. Check the address and network.";
      }
      console.log(JSON.stringify({ at: new Date().toISOString(), event: "waiting", reason }));
    }
    ready?.();
  });
}

async function command() {
  const { positionals: [action, name], values } = parseArgs({
    allowPositionals: true,
    options: {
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
  const flags: Record<string, string | boolean | undefined> = values;
  if (action === "setup") {
    const saved = await setup(values);
    return output(saved.name + " set up", saved);
  }
  if (action === "rover-file") {
    const trust = name ? settings(directory(name)).options.trust : flags.trust as string | undefined;
    return createRoverFile({ ...values, trust });
  }
  if (action === "serve") {
    let notified = false;
    return run(settings(name), name, () => {
      if (!notified) execFileSync("systemd-notify", ["--ready"]);
      notified = true;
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
      key: file && readKey(file) }, values.instance);
  }
  const gateway = service(directory(name));
  if (action === "logs") {
    const rows = gateway.logs();
    return output(rows.map(({ at, event, ...fields }) => [at, event, ...Object.values(fields)].join(" ")).join("\n"), rows);
  }
  if (action !== "start" && action !== "stop") throw Error("Expected setup, start, stop, logs or rover-file");
  gateway[action]();
  const running = action === "start";
  output(name + (running ? " running" : " stopped"), { name, running, unit: gateway.unit });
}

try {
  await command();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  if (process.argv[2] === "serve") console.log(JSON.stringify({ at: new Date().toISOString(), event: "error", error: message }));
  else console.error(json ? JSON.stringify({ error: message }) : message);
  process.exitCode = 1;
}
