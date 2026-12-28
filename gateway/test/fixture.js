import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setDefaultCACertificates } from "node:tls";
import { connect, login, resume } from "@atlas-field-systems/client";
import { startCore } from "@atlas-field-systems/core";

const programs = new WeakMap();

export function launch(t, ...args) {
  return launchFrom(t, "127.0.0.1", ...args);
}

export function launchFrom(t, address, ...args) {
  return launchProgram(t, address, process.execPath, ...args);
}

export function launchProgram(t, address, command, ...args) {
  const child = spawn(command, args, {
    env: { ...process.env, ATLAS_IP_INTERFACE: address, TMPDIR: programs.get(t).dir },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let errors = "";
  child.stderr.on("data", data => { errors += data; });
  const log = [];
  const lines = createInterface({ input: child.stdout });
  lines.on("line", line => log.push(JSON.parse(line)));
  const closed = once(child, "close");
  programs.get(t).children.push(async () => {
    child.kill();
    await closed;
    assert.equal(errors, "", args[0] + " wrote to stderr: " + errors);
  });
  const output = lines[Symbol.asyncIterator]();
  async function wait(...events) {
    while (true) {
      const { value, done } = await output.next();
      if (done) break;
      const record = JSON.parse(value);
      if (events.some(e => typeof e === "function" ? e(record) : e === record.event)) return record;
    }
    throw Error(`Exited before ${events} ${errors}`);
  }
  return { child, wait, log, closed };
}

export function issue(trust, file, localId, cli) {
  const [program, ...args] = cli ? [cli] : [process.execPath, "dist/cli/index.js"];
  return execFileSync(program, [...args, "rover-file",
    "--trust", trust, "--id", localId, "--out", file], { encoding: "utf8" });
}

export async function field(t, { start = true, normal = false, network, cli } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "atlas-field-"));
  const data = join(dir, "core");
  const desks = [];
  let core;
  const children = [];
  programs.set(t, { children, dir });
  t.after(async () => {
    const stopped = await Promise.allSettled(children.map(stop => stop()));
    for (const client of desks) client.close();
    await core?.close();
    rmSync(dir, { recursive: true });
    for (const result of stopped) if (result.status === "rejected") throw result.reason;
  });
  const trust = join(dir, "north");
  const file = join(dir, "rover");
  issue(trust, join(dir, "original"), "rover-1", cli);
  copyFileSync(join(dir, "original"), file);
  mkdirSync(data);
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes",
    "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1" + (network ? ",IP:" + network : ""),
    "-keyout", "key", "-out", "cert",
  ], { cwd: data, stdio: "ignore" });
  const ca = join(data, "cert");
  const cert = readFileSync(ca, "utf8");
  setDefaultCACertificates([cert]);
  const initialAdmin = { username: "chief", password: "private-password" };
  const options = { data, cert, key: readFileSync(join(data, "key")),
    ...normal && { mode: "normal", initialAdmin, listenOnNetwork: !!network } };
  core = await startCore(options);
  const url = core.url;
  async function stopCore() {
    await core.close();
    core = undefined;
  }
  async function restartCore() {
    core = await startCore({ ...options, port: Number(new URL(url).port) });
    assert.equal(core.url, url);
  }
  async function desk(deviceId) {
    const client = normal
      ? await resume(core.url, deviceId, await login(core.url, initialAdmin.username, initialAdmin.password))
      : await connect(core.url, { kind: "interface", name: "Desk", deviceId });
    desks.push(client);
    return client;
  }
  async function startGateway(name = "North", registry = trust, address = url, ready = "listening") {
    const gateway = launch(t, "--import", "./test/wire.js", "dist/cli/index.js", "start", "--fieldlink", "ip",
      "--core", address, "--ca", ca, "--name", name, "--trust", registry);
    await gateway.wait(ready);
    return gateway;
  }
  const gateway = start ? await startGateway() : undefined;
  return { data, gateway, desk, dir, file, trust, startGateway, stopCore, restartCore, url };
}

export function untilAsset(client, id, matches) {
  const current = client.asset(id);
  if (current && matches(current)) return Promise.resolve(current);
  return new Promise(resolve => {
    const stop = client.watchAsset(id, asset => {
      if (matches(asset)) {
        stop();
        resolve(asset);
      }
    });
  });
}
