import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import assert from "node:assert/strict";
import { registry } from "../docker/registry.js";
import { once } from "node:events";
import { createServer } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { promisify } from "node:util";
import { execFile, execFileSync } from "node:child_process";
import { randomUUID, X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir, hostname, networkInterfaces } from "node:os";
import { join } from "node:path";
import { setDefaultCACertificates } from "node:tls";
import { connect, login } from "@atlas-field-systems/client";

test("The packed CLI installs independent Cores with local trust and one-time passwords", async (t) => {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  probe.close();
  const root = mkdtempSync(join(tmpdir(), "atlas-core-"));
  const image = "ghcr.io/atlas-field-systems/atlas-core:" + randomUUID();
  const env = { ...process.env, ATLAS_HOME: join(root, "normal") };
  if (process.env.DOCKER_SUDO) {
    writeFileSync(join(root, "docker"), '#!/bin/sh\nexec sudo -n docker "$@"\n', { mode: 0o700 });
    env.PATH = root + ":" + env.PATH;
  }
  const run = (bin, ...args) =>
    execFileSync(bin, args, { env, encoding: "utf8", stdio: "pipe" }).trim();
  const docker = (...args) => run("docker", ...args);
  const cli = (...args) => run(join(root, "bin/atlas-core"), ...args);
  const json = (...args) => {
    const raw = cli(...args, "--json");
    const result = JSON.parse(raw);
    if (result.password) assert.equal(raw.split(result.password).length, 2);
    return result;
  };
  const installs = [];
  const worker = await registry(t, root, env);
  let plugin;
  t.after(() => {
    if (plugin && docker("ps", "-aq", "--filter", "name=atlas-plugin-" + plugin.id))
      docker("rm", "-f", "atlas-plugin-" + plugin.id);
    if (docker("images", "-q", worker.image)) docker("image", "rm", worker.image);
    for (const { container, network, mode } of installs) {
      docker("rm", "-f", container);
      if (mode === "normal") docker("network", "rm", network);
    }
    if (docker("images", "-q", image)) docker("image", "rm", image);
    rmSync(root, { recursive: true, force: true });
  });
  const pack = run("npm", "pack", "./core/dist/package", "--silent", "--pack-destination", root);
  run("npm", "install", "--offline", "-g", "--prefix", root, join(root, pack));
  docker("build", "-t", image, "-f", "core/Dockerfile", "core/dist/image");
  const data = join(root, "state");
  const config = json(
    "setup",
    "--image",
    image,
    "--data",
    data,
    "--port",
    String(port),
    "--address",
    "127.0.0.2",
    "--interface",
    "https://localhost:9999",
  );
  installs.push(config);
  assert.equal(config.username, "admin");
  assert.ok(config.password);
  assert.equal(config.data, data);
  const ca = join(root, "trust.pem");
  cli("ca", ca);
  const trust = readFileSync(ca, "utf8");
  const authority = new X509Certificate(trust);
  assert.ok(authority.ca);
  assert.equal(
    authority.validToDate.getUTCFullYear() - authority.validFromDate.getUTCFullYear(),
    10,
  );
  const tls = json("certificate");
  const certificate = () => new X509Certificate(readFileSync(tls.cert));
  const first = certificate();
  assert.ok(first.verify(authority.publicKey));
  for (const host of [hostname(), "localhost", config.container]) assert.ok(first.checkHost(host));
  for (const { address } of Object.values(networkInterfaces()).flat())
    assert.ok(first.checkIP(address));
  assert.ok(first.checkIP("127.0.0.2"));
  assert.match(readFileSync(tls.key, "utf8"), /PRIVATE KEY/);
  setDefaultCACertificates([trust]);
  const url = "https://127.0.0.1:" + port;
  assert.match(cli("start"), /Core running/);
  const session = async (username, password) =>
    connect(url, { kind: "interface", name: "Desk", token: await login(url, username, password) });
  const desk = await session("admin", config.password);
  t.after(desk.close);
  assert.equal(desk.session.role, "admin");
  const origin = async (origin) =>
    (await fetch(url + "/login", { method: "OPTIONS", headers: { origin } })).status;
  assert.equal(await origin("https://localhost:9999"), 204);
  assert.equal(await origin("https://localhost:9998"), 403);
  await login("https://127.0.0.2:" + port, "admin", config.password);
  const closed = new Promise((resolve) =>
    desk.watchStatus((s) => {
      if (s === "closed") resolve();
    }),
  );
  const reset = json("reset-password", "admin");
  await closed;
  await assert.rejects(login(url, "admin", config.password));
  await login(url, "admin", reset.password);
  const file = join(root, "password");
  const supplied = randomUUID();
  writeFileSync(file, supplied, { mode: 0o600 });
  assert.ok(!cli("add-admin", "Second", "--password-file", file).includes(supplied));
  const second = await session("second", supplied);
  t.after(second.close);
  assert.equal(second.session.role, "admin");
  const { key } = await second.request({
    type: "createKey",
    kind: "plugin",
    label: "Radar",
    requestId: "1",
  });
  const keyFile = join(root, "key");
  writeFileSync(keyFile, key, { mode: 0o600 });
  const pull = promisify(execFile)(
    join(root, "bin/atlas-core"),
    ["plugin", "install", worker.image, "--key-file", keyFile, "--json"],
    { env },
  );
  pull.child.stdin.end("Radar\n\n\n");
  plugin = JSON.parse((await pull).stdout);
  cli("plugin", "enable", plugin.id);
  async function report() {
    for (let i = 0; i < 50; i++) {
      const log = docker("logs", "atlas-plugin-" + plugin.id);
      if (log) return JSON.parse(log);
      await delay(100);
    }
    throw Error("Expected Plugin contact");
  }
  assert.equal((await report()).thread, 1);
  docker("exec", config.container, "sh", "-c", "echo Core-stderr >/proc/1/fd/2");
  const activeLogs = cli("logs");
  assert.match(activeLogs, /Core-stderr/);
  assert.match(json("logs").logs, /Core-stderr/);
  assert.match(activeLogs, /Radar/);
  assert.match(activeLogs, /Worker stderr \[redacted\]/);
  assert.match(json("logs").plugins[0].logs, /Worker stderr \[redacted\]/);
  assert.ok(!activeLogs.includes(key));
  assert.match(json("logs").plugins[0].logs, /observed/);
  second.close();
  assert.equal(json("stop").running, false);
  await assert.rejects(login(url, "admin", reset.password));
  const logs = cli("logs");
  assert.match(logs, /Core ready/);
  assert.match(logs, /Core stopped/);
  const all =
    logs +
    readdirSync(data)
      .filter((n) => /jsonl$|log$/.test(n))
      .map((n) => readFileSync(join(data, n), "utf8"))
      .join("");
  for (const secret of [key, supplied, reset.password, config.password, "PRIVATE KEY"])
    assert.ok(!all.includes(secret));
  const next = json("reset-password", "second");
  cli("start");
  assert.equal((await report()).thread, 2);
  cli("plugin", "disable", plugin.id);
  const returned = await session("second", next.password);
  assert.equal(returned.run, second.run);
  returned.close();
  const previous = certificate();
  cli("certificate", "renew");
  const renewed = certificate();
  assert.notEqual(renewed.serialNumber, previous.serialNumber);
  assert.ok(renewed.verify(authority.publicKey));
  const wire = tlsConnect({ host: "127.0.0.1", port, ca: trust });
  await once(wire, "secureConnect");
  assert.equal(wire.getPeerX509Certificate().serialNumber, renewed.serialNumber);
  wire.destroy();
  cli("stop");
  await delay(20);
  // Present a matching, short-lived certificate to exercise the startup expiry check.
  run(
    "openssl",
    "x509",
    "-in",
    tls.cert,
    "-signkey",
    tls.key,
    "-days",
    "1",
    "-out",
    join(root, "short.pem"),
  );
  writeFileSync(tls.cert, readFileSync(join(root, "short.pem")));
  cli("start");
  assert.ok(certificate().validToDate.getTime() > Date.now() + 300 * 86400000);
  await login(url, "admin", reset.password);
  cli("stop");
  await delay(20);
  const network = docker("network", "create", "test-" + randomUUID());
  const peer = docker("run", "-d", "--rm", "--network", network, "node:26-slim", "sleep", "60");
  try {
    const ip = docker("network", "inspect", "-f", "{{(index .IPAM.Config 0).Gateway}}", network);
    assert.ok(!certificate().checkIP(ip));
    cli("start");
    assert.ok(certificate().checkIP(ip));
    await login(url, "admin", reset.password);
    cli("stop");
    await delay(20);
  } finally {
    docker("rm", "-f", peer);
    docker("network", "rm", network);
  }

  env.ATLAS_HOME = join(root, "second");
  const other = json("setup", "--image", image, "--port", String(port));
  installs.push(other);
  assert.ok(other.password && other.password !== config.password);
  setDefaultCACertificates([readFileSync(other.ca, "utf8")]);
  assert.ok(!cli("start").includes(other.password));
  await login(url, "admin", other.password);
  cli("stop");
  await delay(20);
  assert.ok(!cli("logs").includes(other.password));
  env.ATLAS_HOME = join(root, "open");
  assert.throws(
    () => cli("setup", "--image", image, "--open", "--address", "127.0.0.2"),
    /normal mode/,
  );
  const open = json(
    "setup",
    "--image",
    image,
    "--open",
    "--password-file",
    file,
    "--port",
    String(port),
  );
  installs.push(open);
  assert.throws(() => cli("configure", "--address", "127.0.0.2"), /normal mode/);
  assert.equal(open.password, undefined);
  setDefaultCACertificates([readFileSync(open.ca, "utf8")]);
  assert.ok(!cli("start").includes(supplied));
  const local = await connect(url, { kind: "interface", name: "Local", deviceId: "test" });
  assert.equal(local.session.role, "admin");
  local.close();
  await assert.rejects(
    fetch("https://127.0.0.2:" + port),
    (error) => error.cause.code === "ECONNREFUSED",
  );
  cli("stop");
  await delay(20);
  assert.ok(!cli("logs").includes(supplied));
});
