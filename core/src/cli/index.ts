#!/usr/bin/env node
import { version, isProgramKey } from "@atlas-field-systems/api";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { configure, docker, inspect, type Installation } from "./plugins.js";
import { start, stop, running, containerName, type Core } from "./containers.js";

const home = process.env.ATLAS_HOME ?? join(homedir(), ".atlas");
const file = join(home, "plugins.json");
const configFile = join(home, "core.json");
const json = process.argv.includes("--json");

function argumentsForCommand() {
  return parseArgs({
    allowPositionals: true,
    options: { json: { type: "boolean" }, "key-file": { type: "string" } },
  });
}
function credential(path?: string) {
  if (!path) return {};
  const key = readFileSync(path, "utf8").trim();
  if (!isProgramKey(key)) throw Error("Invalid Plugin API key");
  return { key };
}

function summary({ key, ...plugin }: Installation) {
  const update = plugin.api > version ? "Core" : "Plugin";
  const warning =
    plugin.api === version
      ? undefined
      : `${plugin.settings.name} API ${plugin.api}, Core API ${version} - update ${update}`;
  return { ...plugin, running: running(containerName(plugin)), warning };
}

function core(): Core {
  return JSON.parse(readFileSync(configFile, "utf8"));
}

async function command() {
  const {
    positionals: [group, action, target],
    values,
  } = argumentsForCommand();
  const plugins: Installation[] = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
  if (group === "start" || group === "stop") {
    const config = core();
    const enabled = plugins.filter((p) => p.enabled);
    if (group === "start") {
      docker(["start", config.container]);
      for (const p of enabled) start(config, p);
    } else {
      for (const p of plugins) stop(p);
      docker(["stop", config.container]);
    }
    return { running: running(config.container), plugins: enabled.map(summary) };
  }
  if (group !== "plugin") throw Error("Expected plugin command");
  if (action === "list") return plugins.map(summary);
  let plugin = plugins.find((p) => p.id === target);
  if (action === "install" && target) {
    const identity = credential(values["key-file"]);
    if (!identity.key && existsSync(configFile) && core().mode === "normal")
      throw Error("Use --key-file PATH for a normal Run");
    docker(["pull", "--", target]);
    const { fields, ...image } = inspect(target);
    plugin = {
      id: randomUUID(),
      image: target,
      ...identity,
      ...image,
      enabled: false,
      settings: await configure(fields),
    };
    plugins.push(plugin);
  } else if (!plugin) throw Error("Unknown installation");
  else if (action === "edit") {
    Object.assign(plugin, credential(values["key-file"]));
    plugin.settings = await configure(inspect(plugin.imageId).fields, plugin.settings);
  } else if (action === "update") {
    docker(["pull", "--", plugin.image]);
    const { fields, ...image } = inspect(plugin.image);
    Object.assign(plugin, image);
    const previous = plugin.settings;
    plugin.settings = Object.fromEntries(
      fields.map((f) => [f.name, Object.hasOwn(previous, f.name) ? previous[f.name] : f.default]),
    );
  } else if (action === "start" || action === "enable") {
    const config = core();
    if (action === "start" && !plugin.enabled) throw Error("Enable the Plugin first");
    plugin.enabled = true;
    if (running(config.container)) start(config, plugin);
    else if (action === "start") throw Error("Start Core first");
  } else if (action === "stop" || action === "disable" || action === "remove") {
    stop(plugin);
    if (action !== "stop") plugin.enabled = false;
    if (action === "remove") plugins.splice(plugins.indexOf(plugin), 1);
  } else throw Error("Unknown plugin command");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(plugins), { mode: 0o600 });
  return { ...summary(plugin), removed: action === "remove" || undefined };
}
try {
  const result = await command();
  if (json) console.log(JSON.stringify(result));
  else {
    if ("plugins" in result) console.log(result.running ? "Core running" : "Core stopped");
    for (const p of Array.isArray(result) ? result : (result.plugins ?? [result]))
      console.log(
        p.id,
        p.settings.name,
        "removed" in p && p.removed ? "removed" : p.enabled ? "enabled" : "disabled",
        p.running ? "running" : "stopped",
        p.image,
        "API",
        p.api,
        p.warning ?? "",
      );
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(json ? JSON.stringify({ error: message }) : message);
  process.exitCode = 1;
}
