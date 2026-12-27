import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { statSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { setDefaultCACertificates } from "node:tls";
import { promisify } from "node:util";
import { connect, login } from "@atlas-field-systems/client";
import { registry } from "../docker/registry.js";

test("Installed Core permits maintenance only between Runs", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "atlas-maintenance-"));
  const env = {
    ...process.env,
    ATLAS_HOME: join(root, "home"),
    PATH: root + ":" + process.env.PATH,
  };
  const image = "atlas-maintenance:" + randomUUID();
  const bin = join(root, "bin/atlas-core");
  const run = (file, ...args) =>
    execFileSync(file, args, { env, stdio: "pipe", encoding: "utf8" }).trim();
  const docker = (...args) => run("docker", ...args);
  const cli = (...args) => JSON.parse(run(bin, ...args, "--json"));
  async function prompt(args, input) {
    const call = promisify(execFile)(bin, args, { env });
    call.child.stdin.end(input);
    return await call;
  }
  const trace = join(root, "docker.log");
  env.DOCKER_TRACE = trace;
  writeFileSync(
    join(root, "docker"),
    '#!/bin/sh\necho "$1 $2" >> "$DOCKER_TRACE"' +
      "\nexec " +
      (process.env.DOCKER_SUDO ? "sudo -n docker" : run("which", "docker")) +
      ' "$@"\n',
    { mode: 0o700 },
  );
  let config, worker, releases;
  const plugins = [];
  t.after(() => {
    for (const plugin of plugins) docker("rm", "-f", "atlas-plugin-" + plugin.id);
    if (config) {
      docker("rm", "-f", config.container, config.container + "-previous");
      if (docker("network", "ls", "-q", "--filter", "name=" + config.network))
        docker("network", "rm", config.network);
    }
    for (const ref of [image, worker?.image, releases?.image])
      if (ref && docker("images", "-q", ref)) docker("image", "rm", ref);
    for (const id of [...(worker?.ids ?? []), ...(releases?.ids ?? [])])
      if (docker("images", "-aq", "--no-trunc").includes(id)) docker("image", "rm", id);
    rmSync(root, { recursive: true, force: true });
  });
  const pack = run("npm", "pack", "./core/dist/package", "--silent", "--pack-destination", root);
  run("npm", "install", "--offline", "-g", "--prefix", root, join(root, pack));
  docker("build", "-t", image, "-f", "core/Dockerfile", "core/dist/image");
  const repository = join(root, "releases");
  mkdirSync(repository);
  releases = await registry(t, repository, env, image);
  docker("tag", image, releases.image);
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  probe.close();
  config = cli(
    "setup",
    "--image",
    releases.image,
    "--port",
    String(port),
    "--address",
    "127.0.0.2",
  );
  assert.equal(config.api, 1);
  setDefaultCACertificates([readFileSync(config.ca, "utf8")]);
  const url = "https://127.0.0.1:" + port;
  async function client(options) {
    const peer = await connect(url, options);
    t.after(peer.close);
    return peer;
  }
  const admin = async () =>
    client({ kind: "interface", name: "Desk", token: await login(url, "admin", config.password) });
  cli("start");
  assert.equal(statSync(join(config.data, "admin.sock")).mode & 0o077, 0);
  const desk = await admin();
  const key = async (kind) =>
    (await desk.request({ type: "createKey", requestId: kind, kind, label: kind })).key;
  const gateway = await client({ kind: "gateway", name: "North", key: await key("gateway") });
  const { assetId } = await gateway.request({
    type: "register",
    requestId: "register",
    asset: {
      name: "Scout",
      availableCommands: [],
      description: {
        type: "rover",
        commands: ["land"],
        reports: ["position"],
        settings: [],
        limits: {},
      },
    },
  });
  const { taskId } = await desk.request({
    type: "command",
    requestId: "work",
    assetId,
    action: { command: "land" },
  });
  assert.equal(taskId, "T1");
  await gateway.request({
    type: "task",
    requestId: "task",
    reportId: "trace",
    assetId,
    update: { taskId, state: "running", eventTime: new Date().toISOString() },
  });
  await desk.request({ type: "cancel", taskId, requestId: "cancel" });
  const inspection = () => cli("inspect-run");
  assert.equal(inspection().run, desk.run);
  assert.equal(inspection().unfinished[0].execution.cancelRequested, true);
  const declined = await prompt(["end-run", "--stop"], "no\n");
  assert.match(
    declined.stderr,
    /T1.*A1.*running.*cancellation requested.*cannot stop physical motion.*End Run and stop/s,
  );
  assert.equal(inspection().run, desk.run);
  worker = await registry(t, root, env);
  const secret = await key("plugin");
  const keyFile = join(root, "key");
  writeFileSync(keyFile, secret, { mode: 0o600 });
  async function install(name) {
    const result = await prompt(
      ["plugin", "install", worker.image, "--key-file", keyFile, "--json"],
      name + "\n\n\n",
    );
    const plugin = JSON.parse(result.stdout);
    plugins.push(plugin);
    cli("plugin", "enable", plugin.id);
    return plugin;
  }
  const radar = await install("Radar");
  async function report() {
    for (let i = 0; i < 50; i++) {
      const log = docker("logs", "atlas-plugin-" + radar.id);
      if (log) return JSON.parse(log);
      await delay(100);
    }
    throw Error("Expected Radar to register");
  }
  const { id: pluginId } = await report();
  const { jobId } = await desk.request({
    type: "startJob",
    requestId: "job",
    jobType: "watch-entrance",
    pluginId,
    target: { type: "Point", coordinates: [0, 1] },
    options: {},
  });
  assert.equal(jobId, "J1");
  for (let i = 0; i < 50 && desk.job(jobId).execution.state !== "running"; i++) await delay(100);
  assert.equal(desk.job(jobId).execution.state, "running");
  await desk.request({ type: "cancelJob", jobId, requestId: "stop" });
  assert.match(run(bin, "inspect-run"), /J1.*P1.*watch-entrance.*cancellation requested/);
  async function crash(interfaceClient, relay, workerId) {
    const originalRun = interfaceClient.run;
    const gatewayId = relay.session.id;
    const statuses = [interfaceClient, relay].map((client) => {
      const changes = [];
      client.watchStatus((status) => changes.push(status));
      return changes;
    });
    // Kill Core under Docker's init without issuing an intentional container stop.
    docker("exec", config.container, "sh", "-c", "kill -KILL $(cat /proc/1/task/1/children)");
    for (let i = 0; i < 80 && !statuses.every((changes) => changes.length >= 2); i++)
      await delay(100);
    const normal = interfaceClient === desk;
    assert.deepEqual(statuses, [
      ["stale", normal ? "closed" : "live"],
      ["stale", "live"],
    ]);
    const reader = normal ? await admin() : interfaceClient;
    assert.equal(reader.run, originalRun);
    assert.equal(relay.run, originalRun);
    assert.equal(relay.session.id, gatewayId);
    for (let i = 0; i < 50 && reader.plugin(workerId)?.contact.status !== "yes"; i++)
      await delay(100);
    assert.equal(reader.plugin(workerId).contact.status, "yes");
    assert.equal(docker("inspect", "-f", "{{.RestartCount}}", config.container), "1");
    return reader;
  }
  const signedIn = await crash(desk, gateway, pluginId);
  assert.equal(gateway.task(taskId).execution.cancelRequested, true);
  assert.equal(signedIn.job(jobId).execution.cancelRequested, true);
  signedIn.close();
  async function staysStopped() {
    await delay(1000);
    assert.equal(docker("inspect", "-f", "{{.State.Status}}", config.container), "exited");
  }
  worker.release(2);
  const incompatible = await install("Future");
  worker.requests.length = 0;
  writeFileSync(trace, "");
  const before = inspection();
  assert.equal(before.unfinishedJobs[0].execution.cancelRequested, true);
  gateway.close();
  desk.close();
  for (const operation of [["update"], ["update", "--image", image], ["mode", "open"]]) {
    assert.throws(() => cli(...operation), /active Run/);
  }
  assert.equal(cli("stop").running, false);
  await staysStopped();
  const activeLog = join(config.data, desk.run + ".jsonl");
  const stopped = readFileSync(activeLog);
  for (const operation of [["update"], ["update", "--image", image], ["mode", "open"]]) {
    assert.throws(() => cli(...operation), /active Run/);
  }
  assert.deepEqual(readFileSync(activeLog), stopped);
  cli("start");
  assert.equal((await report()).id, pluginId);
  const resumed = await admin();
  assert.equal(resumed.run, desk.run);
  assert.equal(resumed.task(taskId).execution.cancelRequested, true);
  assert.equal(resumed.picture().jobs[0].execution.cancelRequested, true);
  assert.deepEqual(inspection().unfinished, before.unfinished);
  const { providers } = await resumed.setMapProviders({
    requestId: "maps",
    selection: {
      tiles: { provider: "openfreemap", key: "hidden-map-key" },
      terrain: { provider: "mapterhorn" },
    },
  });
  const cache = join(config.data, "maps/openfreemap/0/0");
  mkdirSync(cache, { recursive: true });
  const vector = Uint8Array.from([
    26, 17, 10, 4, 114, 111, 97, 100, 18, 7, 24, 1, 34, 3, 9, 2, 2, 120, 2,
  ]);
  writeFileSync(join(cache, "0.pbf"), vector);
  assert.deepEqual(await resumed.vectorTile(0, 0, 0), vector);
  const { objectId } = await resumed.upload(
    { requestId: "file", name: "note" },
    new TextEncoder().encode("keep"),
  );
  resumed.close();
  async function end(...args) {
    const result = await prompt(["end-run", ...args, "--json"], "yes\n");
    assert.match(result.stderr, /cannot stop physical motion/);
    return JSON.parse(result.stdout);
  }
  const eof = await prompt(["end-run", "--stop", "--json"], "");
  assert.equal(JSON.parse(eof.stdout).ended, false);
  const ended = await end("--stop");
  assert.equal(ended.ended, true);
  assert.equal(ended.running, false);
  await staysStopped();
  assert.equal(docker("inspect", "-f", "{{.State.Running}}", config.container), "false");
  assert.equal(cli("plugin", "list")[0].running, false);
  const archive = join(config.data, "archives", desk.run);
  const log = readFileSync(join(archive, desk.run + ".jsonl"), "utf8");
  assert.equal(JSON.parse(log.trim().split("\n").at(-1)).stop, true);
  assert.equal(readFileSync(join(archive, "uploads", objectId), "utf8"), "keep");
  const current = () => docker("inspect", "-f", "{{.Image}}", config.container);
  const original = current();
  assert.throws(
    () => cli("update", "--image", "missing-" + randomUUID()),
    /No such image|No such object/,
  );
  assert.equal(current(), original);
  assert.deepEqual(releases.requests, []);
  // Another local start can finish while Docker waits for the explicit download.
  releases.beforeNextRequest(() => cli("start"));
  await assert.rejects(prompt(["update", "--json"], ""), /active Run/);
  assert.equal(current(), original);
  const concurrent = await admin();
  assert.equal(inspection().run, concurrent.run);
  concurrent.close();
  await end("--stop");
  releases.requests.length = 0;
  releases.release(3);
  const pulled = await prompt(["update", "--json"], "");
  assert.equal(JSON.parse(pulled.stdout).running, false);
  assert.ok(releases.requests.some((path) => path.endsWith("/manifests/latest")));
  releases.requests.length = 0;
  assert.match(docker("inspect", "-f", "{{.Config.Labels.fixture}}", config.container), /^core-/);
  assert.notEqual(current(), original);
  assert.equal(JSON.parse(pulled.stdout).api, 3);
  assert.match(JSON.parse(pulled.stdout).plugins[0].warning, /Radar.*Core API 3.*update Plugin/);
  assert.match(run(bin, "plugin", "list"), /Radar.*API 1.*Core API 3.*update Plugin/);
  const mismatched = cli("start");
  assert.equal(mismatched.running, true);
  assert.ok(mismatched.plugins.every((p) => !p.running));
  assert.match(
    cli("plugin", "start", incompatible.id).warning,
    /Future.*API 2.*Core API 3.*update Plugin/,
  );
  await end("--stop");
  cli("update", "--image", image);
  const upgraded = current();
  assert.equal(cli("mode", "open").running, false);
  assert.equal(current(), upgraded);
  assert.equal(docker("inspect", "-f", "{{.State.Running}}", config.container), "false");
  const start = cli("start");
  assert.match(
    start.plugins.find((p) => p.id === incompatible.id).warning,
    /Future.*API 2.*update Core/,
  );
  assert.equal(start.plugins.find((p) => p.id === incompatible.id).running, false);
  const open = await report();
  assert.equal(open.local, true);
  assert.equal(open.keyed, false);
  assert.notEqual(open.id, pluginId);
  const local = await client({ kind: "interface", name: "Local", deviceId: "local" });
  const localGateway = await client({ kind: "gateway", name: "North" });
  await crash(local, localGateway, open.id);
  localGateway.close();
  assert.notEqual(local.run, desk.run);
  assert.deepEqual(local.picture().tasks, []);
  assert.deepEqual(local.picture().jobs ?? [], []);
  await assert.rejects(fetch("https://127.0.0.2:" + port), (e) => e.cause.code === "ECONNREFUSED");
  assert.throws(() => cli("mode", "normal"), /active Run/);
  assert.deepEqual(worker.requests, []);
  worker.release(1);
  const keyless = JSON.parse(
    (await prompt(["plugin", "install", worker.image, "--json"], "Local feed\n\n\n")).stdout,
  );
  plugins.push(keyless);
  cli("plugin", "enable", keyless.id);
  worker.requests.length = 0;
  local.close();
  assert.equal((await end()).running, true);
  assert.notEqual(inspection().run, local.run);
  assert.throws(() => cli("update"), /active Run/);
  await end("--stop");
  assert.equal(cli("mode", "normal").running, false);
  assert.equal(current(), upgraded);
  assert.equal(cli("update", "--image", image).running, false);
  assert.equal(current(), original);
  const startup = run(bin, "start");
  assert.match(startup, /Future.*update Core/);
  assert.match(startup, /Local feed.*needs a Plugin API key/);
  const normal = await report();
  assert.equal(normal.keyed, true);
  assert.equal(normal.local, false);
  const fresh = await admin();
  assert.deepEqual(await fresh.mapProviders(), providers);
  assert.deepEqual(await fresh.vectorTile(0, 0, 0), vector);
  await login("https://127.0.0.2:" + port, "admin", config.password);
  assert.equal(readFileSync(join(archive, desk.run + ".jsonl"), "utf8"), log);
  for (const value of [secret, config.password, "hidden-map-key"])
    assert.ok(!(log + run(bin, "logs") + JSON.stringify(start)).includes(value));
  assert.deepEqual(worker.requests, []);
  assert.deepEqual(releases.requests, []);
  assert.deepEqual(readFileSync(trace, "utf8").match(/^(?:pull|manifest|search|restart) .*/gm), [
    "pull --",
    "pull --",
    "pull --",
  ]);
  const bytes = new TextEncoder().encode("active work");
  const saved = await fresh.upload({ requestId: "keep", name: "notes" }, bytes);
  fresh.close();
  assert.throws(() => cli("configure", "--port", "9443"), /Stop Core/);
  cli("stop");
  const newData = join(root, "relocated");
  const newTls = join(root, "machine");
  assert.throws(() => cli("configure", "--data", archive), /already exists/);
  assert.throws(() => cli("configure", "--open"), /setting/);
  assert.throws(() => cli("configure", "--image", image), /setting/);
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const nextPort = listener.address().port;
  listener.close();
  const changed = cli(
    "configure",
    "--port",
    String(nextPort),
    "--address",
    "127.0.0.3",
    "--data",
    newData,
    "--tls",
    newTls,
    "--interface",
    "https://localhost:9997",
  );
  assert.equal(changed.running, false);
  assert.equal(current(), original);
  assert.equal(cli("certificate").cert, join(newTls, "machine.pem"));
  assert.equal(readFileSync(join(newData, "archives", desk.run, desk.run + ".jsonl"), "utf8"), log);
  cli("start");
  const localUrl = "https://127.0.0.1:" + nextPort;
  const token = await login("https://127.0.0.3:" + nextPort, "admin", config.password);
  const moved = await connect(localUrl, { kind: "interface", name: "Desk", token });
  t.after(moved.close);
  assert.equal(moved.run, fresh.run);
  assert.deepEqual(await moved.download(saved.objectId), bytes);
  assert.deepEqual(await moved.mapProviders(), providers);
  assert.deepEqual(await moved.vectorTile(0, 0, 0), vector);
  const origin = () =>
    fetch(localUrl + "/login", {
      method: "OPTIONS",
      headers: { origin: "https://localhost:9997", connection: "close" },
    });
  assert.equal((await origin()).status, 204);
  moved.close();
  cli("stop");
  await delay(20);
  cli("configure", "--clear-address", "--clear-interfaces");
  cli("start");
  await login(localUrl, "admin", config.password);
  assert.equal((await origin()).status, 403);
  await assert.rejects(
    fetch("https://127.0.0.3:" + nextPort),
    (e) => e.cause.code === "ECONNREFUSED",
  );
  cli("stop");
});
