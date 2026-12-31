#!/usr/bin/env node
import { boot } from "./boot.js";
import { execFileSync, spawnSync } from "node:child_process";
import {
  configureCore,
  setupOptions,
  setup,
  launch,
  recover,
  local,
  betweenRuns,
  replaceCore,
} from "./setup.js";
import { machineCertificate } from "./certificates.js";
import { createInterface } from "node:readline";
import { isRunInspection, isProgramKey } from "@atlas-field-systems/api";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { configure, docker, inspect, type Installation } from "./plugins.js";
import { coreApi, start, stop, running, containerName, type Core } from "./containers.js";

const home = resolve(process.env.ATLAS_HOME ?? join(homedir(), ".atlas"));
const file = join(home, "plugins.json");
const configFile = join(home, "core.json");
const json = process.argv.includes("--json");

function argumentsForCommand() {
  return parseArgs({
    allowPositionals: true,
    options: {
      ...setupOptions,
      "clear-address": { type: "boolean" },
      "clear-interfaces": { type: "boolean" },
      stop: { type: "boolean" },
      json: { type: "boolean" },
      "key-file": { type: "string" },
    },
  });
}
function credential(path?: string) {
  if (!path) return {};
  const key = readFileSync(path, "utf8").trim();
  if (!isProgramKey(key)) throw Error("Invalid Plugin API key");
  return { key };
}

function summary({ key, ...plugin }: Installation) {
  const version = existsSync(configFile) ? coreApi(core().container) : undefined;
  const warning =
    version !== undefined && plugin.api !== version
      ? `${plugin.settings.name} API ${plugin.api}, Core API ${version} - update ${plugin.api > version ? "Core" : "Plugin"}`
      : !key && existsSync(configFile) && core().mode === "normal"
        ? plugin.settings.name + " needs a Plugin API key"
        : undefined;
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
  if (group === "install-docker") {
    const os = readFileSync("/etc/os-release", "utf8").match(/^ID="?([a-z]+)/m)?.[1];
    if (os !== "debian" && os !== "ubuntu") throw Error("Expected Debian or Ubuntu");
    function apt(...args: string[]) {
      execFileSync("apt-get", args, {
        env: { ...process.env, DEBIAN_FRONTEND: "noninteractive" },
        stdio: ["ignore", 2, 2],
      });
    }
    apt("update");
    const available = execFileSync("apt-cache", ["pkgnames", "docker-cli"], { encoding: "utf8" });
    const client = available.split("\n").includes("docker-cli") ? ["docker-cli"] : [];
    apt("install", "-y", "--no-install-recommends", "docker.io", "openssl", ...client);
    return { message: docker(["--version"]) };
  }
  if (group === "boot") return boot(home, action);
  if (group === "configure") {
    const settings = [
      "port",
      "data",
      "tls",
      "address",
      "interface",
      "clear-address",
      "clear-interfaces",
    ];
    if (
      action ||
      Object.keys(values).some((key) => key !== "json" && !settings.includes(key)) ||
      !settings.some((key) => key in values)
    )
      throw Error("Expected Core settings only");
    return configureCore(configFile, core(), values);
  }
  if (group === "setup") return setup(home, values);
  if ((group === "add-admin" || group === "reset-password") && action)
    return recover(core(), group === "add-admin", action, values["password-file"]);
  if (group === "ca" && action) {
    copyFileSync(core().ca, action);
    return { message: "CA exported to " + action };
  }
  if (group === "certificate") {
    const config = core();
    if (!config.tls) throw Error("Expected CLI setup");
    const { cert, key } =
      action === "renew"
        ? machineCertificate({ ...config, tls: config.tls }, true)
        : { cert: join(config.tls, "machine.pem"), key: join(config.tls, "machine.key") };
    if (action === "renew" && running(config.container))
      docker(["kill", "--signal=HUP", config.container]);
    return { cert, key, message: cert + "\n" + key };
  }
  const plugins: Installation[] = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
  if (group === "update" || group === "mode") {
    const config = core();
    betweenRuns(config);
    if (group === "mode") {
      if (action !== "normal" && action !== "open") throw Error("Expected mode normal or open");
      return replaceCore(configFile, config, action);
    }
    const image = values.image ?? config.image;
    if (!image) throw Error("Supply --image NAME:TAG");
    if (!values.image) docker(["pull", "--", image]);
    const result = replaceCore(configFile, config, config.mode, image);
    const installed = plugins.map(summary);
    const warnings = installed.map((p) => p.warning).filter(Boolean);
    return { ...result, plugins: installed, message: [result.message, ...warnings].join("\n") };
  }
  if (group === "inspect-run" || group === "end-run") {
    const config = core();
    if (!running(config.container)) throw Error("Start Core first");
    const inspection = JSON.parse(await local(config, { type: "inspectRun" }));
    if (!isRunInspection(inspection)) throw Error("Invalid Run inspection");
    const status = (work: { execution: { state: string; cancelRequested: boolean } }) =>
      work.execution.state + (work.execution.cancelRequested ? ", cancellation requested" : "");
    const message = [
      "Run " + inspection.run,
      "Unfinished Tasks: " + inspection.unfinished.length,
      ...inspection.unfinished.map((t) => [t.id, t.assetId, t.action.command, status(t)].join(" ")),
      "Unfinished Plugin Jobs: " + (inspection.unfinishedJobs?.length ?? 0),
      ...(inspection.unfinishedJobs ?? []).map((j) =>
        [j.id, j.pluginId, j.type, status(j)].join(" "),
      ),
      inspection.warning,
    ].join("\n");
    if (group === "inspect-run") return { ...inspection, message };
    const stopCore = !!values.stop;
    const question = stopCore ? "End Run and stop" : "End Run and start a fresh Run";
    process.stderr.write(message + "\n" + question + "? Type yes to confirm: ");
    const lines = createInterface({ input: process.stdin });
    const answer = await lines[Symbol.asyncIterator]().next();
    lines.close();
    if (answer.value !== "yes") return { ended: false, message: "Run unchanged" };
    await local(config, { type: "endRun", run: inspection.run, stop: stopCore });
    if (stopCore) {
      for (const plugin of plugins) await stop(plugin);
      docker(["wait", config.container]);
    }
    return {
      ended: true,
      run: inspection.run,
      running: !stopCore,
      message: stopCore ? "Run ended and Core stopped" : "Run ended and a fresh Run started",
    };
  }
  if (group === "logs") {
    const config = core();
    const path = config.data && join(config.data, "diagnostics.log");
    function redact(output: string) {
      for (const { key } of plugins) if (key) output = output.replaceAll(key, "[redacted]");
      // Retained output can contain a key that has since been replaced.
      return output.replace(/[A-Za-z0-9_-]+/g, (word) =>
        isProgramKey(word) ? "[redacted]" : word,
      );
    }
    function recent(name: string) {
      const result = spawnSync("docker", ["logs", "--tail", "200", name], { encoding: "utf8" });
      if (result.error) throw result.error;
      if (result.status !== 0) throw Error("Docker logs failed for " + name);
      return redact([result.stdout, result.stderr].filter(Boolean).join("\n").trim());
    }
    const logs = recent(config.container);
    const diagnostics = path && existsSync(path) ? redact(readFileSync(path, "utf8")) : "";
    const enabled = plugins
      .filter((p) => p.enabled)
      .map((p) => {
        const name = containerName(p);
        const output = running(name) ? recent(name) : "";
        return {
          id: p.id,
          name: p.settings.name,
          logs: output,
        };
      });
    return {
      logs,
      diagnostics,
      plugins: enabled,
      message: [logs, diagnostics, ...enabled.map((p) => p.name + "\n" + p.logs)].join("\n"),
    };
  }
  if (group === "start" || group === "stop") {
    const config = core();
    const enabled = plugins.filter((p) => p.enabled);
    if (group === "start") {
      await launch(config);
      for (const p of enabled) start(config, p);
    } else {
      for (const p of plugins) await stop(p);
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
    const settings = await configure(fields, plugin.settings, "update");
    Object.assign(plugin, image, { settings });
  } else if (action === "start" || action === "enable") {
    const config = core();
    if (action === "start" && !plugin.enabled) throw Error("Enable the Plugin first");
    plugin.enabled = true;
    if (running(config.container)) start(config, plugin);
    else if (action === "start") throw Error("Start Core first");
  } else if (action === "stop" || action === "disable" || action === "remove") {
    await stop(plugin);
    if (action !== "stop") plugin.enabled = false;
    if (action === "remove") plugins.splice(plugins.indexOf(plugin), 1);
  } else throw Error("Unknown plugin command");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(plugins), { mode: 0o600 });
  return { ...summary(plugin), removed: action === "remove" || undefined };
}
try {
  const result = await command();
  if (json) {
    if ("message" in result && Object.keys(result).length > 1) {
      const { message, ...fields } = result;
      console.log(JSON.stringify(fields));
    } else console.log(JSON.stringify(result));
  } else if ("message" in result) console.log(result.message);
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
