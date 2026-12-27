import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { version } from "@atlas-field-systems/api";
import { docker, inspect, type Installation } from "./plugins.js";

export type Core = {
  container: string;
  network: string;
  mode: "open" | "normal";
  port: number;
  ca: string;
  tls?: string;
  address?: string;
  data?: string;
};
export const containerName = (plugin: Installation) => "atlas-plugin-" + plugin.id;
export function running(container: string) {
  return docker(["ps", "-q", "--filter", "name=^/" + container + "$"]) !== "";
}
export function stop(plugin: Installation) {
  const container = containerName(plugin);
  if (running(container)) docker(["stop", container]);
}

export function start(core: Core, plugin: Installation) {
  const { api } = inspect(plugin.imageId);
  if (api !== version || running(containerName(plugin))) return;
  const ca = "/atlas/ca.pem";
  const open = core.mode === "open";
  if (!open && !plugin.key) throw Error(plugin.settings.name + " needs a Plugin API key");
  const address = "https://" + (open ? "127.0.0.1" : core.container) + ":" + core.port;
  const environment = [
    "ATLAS_CORE=" + address,
    "NODE_EXTRA_CA_CERTS=" + ca,
    "ATLAS_CA=" + ca,
    "ATLAS_SETTINGS=" + JSON.stringify(plugin.settings),
    open ? "ATLAS_INSTALLATION_ID=" + plugin.id : "ATLAS_API_KEY=" + plugin.key,
  ];
  const dir = mkdtempSync(join(tmpdir(), "atlas-env-"));
  try {
    const file = join(dir, "env");
    writeFileSync(file, environment.join("\n") + "\n", { mode: 0o600 });
    docker([
      "run",
      "-d",
      "--init",
      "--rm",
      "--pull=never",
      "--name",
      containerName(plugin),
      "--network",
      open ? "container:" + core.container : core.network,
      "--mount",
      "type=bind,src=" + core.ca + ",dst=" + ca + ",readonly",
      "--env-file",
      file,
      plugin.imageId,
    ]);
  } finally {
    rmSync(dir, { recursive: true });
  }
}
