import { activeRun } from "../active.js";
import { request } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { cpSync, renameSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { isIPv4 } from "node:net";
import { connect } from "node:tls";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { isLogin } from "@atlas-field-systems/api";
import { access } from "../access.js";
import { createAuthority, machineCertificate } from "./certificates.js";
import { apiLabel, docker } from "./plugins.js";
import { running, type Core } from "./containers.js";

export const setupOptions = {
  image: { type: "string" },
  data: { type: "string" },
  port: { type: "string" },
  tls: { type: "string" },
  address: { type: "string" },
  interface: { type: "string", multiple: true },
  open: { type: "boolean" },
  username: { type: "string" },
  "password-file": { type: "string" },
} as const;

export function credentials(username: string, file?: string) {
  const supplied = file && readFileSync(file, "utf8").replace(/\r?\n$/, "");
  const password = supplied || randomBytes(24).toString("base64url");
  const login = { username: username.toLowerCase(), password };
  if (!isLogin(login)) throw Error("Invalid username or password");
  return { login, output: { username: login.username, password: supplied ? undefined : password } };
}

function networkSettings(options: {
  port?: string;
  address?: string;
  interface?: string[];
  open?: boolean;
}) {
  const port = Number(options.port ?? 8443);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("Invalid port");
  const address = options.address;
  if (address && (options.open || !isIPv4(address) || address === "0.0.0.0"))
    throw Error("Network address requires normal mode and a specific IPv4 address");
  const interfaces = (options.interface ?? []).map((value) => {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.origin !== value) throw Error("Expected HTTPS origin");
    return value;
  });
  return { port, address, interfaces };
}

export function setup(
  home: string,
  options: {
    data?: string;
    tls?: string;
    port?: string;
    address?: string;
    open?: boolean;
    image?: string;
    interface?: string[];
    username?: string;
    "password-file"?: string;
  },
) {
  const file = join(home, "core.json");
  const data = resolve(options.data ?? join(home, "data"));
  const tls = resolve(options.tls ?? join(home, "tls"));
  const database = join(data, "atlas.sqlite");
  if (existsSync(file) || existsSync(database)) throw Error("Core is already set up");
  const { port, address, interfaces } = networkSettings(options);
  const { login, output } = credentials(options.username ?? "admin", options["password-file"]);
  const image = options.image ?? "ghcr.io/atlas-field-systems/atlas-core";
  const { api, imageId } = coreImage(image);
  const container = "atlas-core-" + randomUUID();
  const network = container + "-net";
  const mode: Core["mode"] = options.open ? "open" : "normal";
  mkdirSync(home, { recursive: true, mode: 0o700 });
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const ca = createAuthority(home);
  const config = { container, network, image, data, tls, ca, mode, port, address, interfaces };
  if (!options.open) docker(["network", "create", network]);
  try {
    machineCertificate(config);
    createContainer(config, imageId);
  } catch (error) {
    if (!options.open) docker(["network", "rm", network]);
    throw error;
  }
  const db = new DatabaseSync(database);
  access(db, () => new Date(), login);
  db.close();
  writeFileSync(file, JSON.stringify(config), { mode: 0o600 });
  return {
    ...config,
    ...output,
    api,
    message:
      "Core API " +
      api +
      " installed at " +
      data +
      "\nAdmin: " +
      output.username +
      (output.password ? "\nPassword: " + output.password : ""),
  };
}

function coreImage(image: string) {
  const info = JSON.parse(docker(["image", "inspect", "-f", "{{json .}}", "--", image]));
  return { api: apiLabel(info.Config.Labels?.["org.atlas.api"]), imageId: info.Id as string };
}

function createContainer(config: Core, image: string) {
  const { container, network, mode, port, interfaces, data, tls, address } = config;
  const bindings = ["--network", mode === "open" ? "host" : network];
  if (mode === "normal") {
    for (const ip of new Set(["127.0.0.1", address]))
      if (ip) bindings.push("-p", ip + ":" + port + ":" + port);
  }
  docker([
    "create",
    "--pull=never",
    "--name",
    container,
    "--init",
    "--restart=on-failure",
    "--user",
    process.getuid!() + ":" + process.getgid!(),
    ...bindings,
    "-v",
    data + ":/data",
    "-v",
    tls + ":/tls:ro",
    "-e",
    "ATLAS_CONFIG=" + JSON.stringify({ mode, port, interfaces }),
    "--",
    image,
  ]);
}

export function betweenRuns(config: Core, container = config.container) {
  if (!config.data || !config.tls) throw Error("Expected CLI setup");
  if (running(container) || activeRun(config.data))
    throw Error("End the active Run with atlas-core end-run --stop before maintenance");
}

export function configureCore(
  file: string,
  config: Core,
  options: {
    port?: string;
    data?: string;
    tls?: string;
    address?: string;
    interface?: string[];
    "clear-address"?: boolean;
    "clear-interfaces"?: boolean;
  },
) {
  if (!config.data || !config.tls) throw Error("Expected CLI setup");
  const stopped = (name: string) => {
    if (running(name)) throw Error("Stop Core before configuring settings");
  };
  stopped(config.container);
  const network = networkSettings({
    port: options.port ?? String(config.port),
    address: options["clear-address"] ? undefined : (options.address ?? config.address),
    interface: options["clear-interfaces"] ? [] : (options.interface ?? config.interfaces),
    open: config.mode === "open" && options.address !== undefined,
  });
  const data = resolve(options.data ?? config.data);
  const tls = resolve(options.tls ?? config.tls);
  const next = { ...config, ...network, data, tls };
  const copies = [
    [config.data, data],
    [config.tls, tls],
  ].filter(([from, to]) => from !== to);
  for (const [, to] of copies) {
    if (existsSync(to)) throw Error("Destination already exists: " + to);
    if (
      [config.data, config.tls, data, tls].some((path) => to.startsWith(path + sep)) ||
      data === tls
    )
      throw Error("Use separate data and certificate directories");
  }
  const image = docker(["inspect", "-f", "{{.Image}}", config.container]);
  return recreate(file, config, next, image, stopped, () => {
    for (const [from, to] of copies) {
      cpSync(from, to, {
        recursive: true,
        force: false,
        errorOnExist: true,
        filter: (file) => file !== join(from, "admin.sock"),
      });
    }
  });
}

export function replaceCore(file: string, config: Core, mode: Core["mode"], update?: string) {
  const image = update ?? docker(["inspect", "-f", "{{.Image}}", config.container]);
  const next = { ...config, mode, image: update ?? config.image };
  return recreate(file, config, next, image, (name) => betweenRuns(config, name));
}

function recreate(
  file: string,
  config: Core,
  next: Core,
  image: string,
  check: (name: string) => void,
  prepare?: () => void,
) {
  const { container, network, mode } = next;
  const { api, imageId } = coreImage(image);
  const previous = container + "-previous";
  const addNetwork = config.mode === "open" && mode === "normal";
  // A start may have finished during the pull. Reserve the name before the final check.
  check(container);
  docker(["rename", container, previous]);
  try {
    check(previous);
    prepare?.();
    if (addNetwork) docker(["network", "create", network]);
    try {
      const pending = file + ".tmp";
      writeFileSync(pending, JSON.stringify(next), { mode: 0o600 });
      createContainer(next, imageId);
      try {
        renameSync(pending, file);
      } catch (error) {
        docker(["rm", container]);
        throw error;
      }
    } catch (error) {
      if (addNetwork) docker(["network", "rm", network]);
      throw error;
    }
  } catch (error) {
    docker(["rename", previous, container]);
    throw error;
  }
  docker(["rm", previous]);
  if (config.mode === "normal" && mode === "open") docker(["network", "rm", network]);
  return {
    mode,
    api,
    image,
    running: false,
    message: "Core API " + api + " stopped. Mode: " + mode + ". Image: " + image,
  };
}

export async function launch(config: Core) {
  if (running(config.container)) return;
  if (config.tls) machineCertificate({ ...config, tls: config.tls });
  docker(["start", config.container]);
  if (!config.tls) return;
  const ca = readFileSync(config.ca);
  for (let i = 0; ; i++) {
    const socket = connect({ host: "127.0.0.1", port: config.port, ca });
    try {
      await once(socket, "secureConnect");
      return;
    } catch (error) {
      if (i >= 100 || !running(config.container)) throw error;
      await delay(100);
    } finally {
      socket.destroy();
    }
  }
}

export async function recover(config: Core, add: boolean, username: string, file?: string) {
  if (!config.data) throw Error("Expected CLI setup");
  const { login, output } = credentials(username, file);
  const change = add
    ? ({ type: "createAccount", requestId: "local", role: "admin", ...login } as const)
    : ({ type: "resetPassword", requestId: "local", ...login } as const);
  let reason;
  if (config.mode === "normal" && running(config.container)) {
    reason = await local(config, change);
  } else {
    const db = new DatabaseSync(join(config.data, "atlas.sqlite"));
    try {
      reason = access(db, () => new Date()).change({}, change);
    } finally {
      db.close();
    }
  }
  if (reason) throw Error(reason);
  return {
    ...output,
    message:
      (add ? "Created Admin " : "Reset password for ") +
      output.username +
      (output.password ? "\nPassword: " + output.password : ""),
  };
}

export function local(config: Core, change: object) {
  const socketPath = join(config.data!, "admin.sock");
  return new Promise<string>((resolve, reject) => {
    const req = request({ socketPath, method: "POST" }, async (res) => {
      let result = "";
      for await (const chunk of res) result += chunk;
      if (res.statusCode === 200) resolve(result);
      else reject(Error(result));
    });
    req.on("error", reject);
    req.end(JSON.stringify(change));
  });
}
