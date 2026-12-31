import { randomUUID } from "node:crypto";
import { build } from "esbuild";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdirSync, readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { registry } from "./registry.js";

test("Local Plugin installations follow Core and resume their own Jobs and threads", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "atlas-install-"));
  const env = { ...process.env, ATLAS_HOME: home };
  if (process.env.DOCKER_SUDO) {
    writeFileSync(join(home, "docker"), '#!/bin/sh\nexec sudo -n docker "$@"\n', { mode: 0o700 });
    env.PATH = home + ":" + env.PATH;
  }
  const docker = (...args) =>
    execFileSync("docker", args, { env, encoding: "utf8", stdio: "pipe" }).trim();
  const names = [];
  const network = "net-" + randomUUID();
  const { image, release, ids } = await registry(t, home, env);
  t.after(() => {
    try {
      for (const name of names)
        if (docker("ps", "-aq", "--filter", "name=^/" + name + "$")) docker("rm", "-f", name);
      if (docker("network", "ls", "-q", "--filter", "name=^" + network + "$"))
        docker("network", "rm", network);
      if (docker("images", "-q", image)) docker("image", "rm", image);
      for (const id of ids)
        if (docker("images", "-aq", "--no-trunc").includes(id)) docker("image", "rm", id);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
  async function cli(args, input = "") {
    const result = promisify(execFile)(process.execPath, ["core/dist/cli/index.js", ...args], {
      env,
    });
    result.child.stdin.end(input);
    return await result;
  }
  const json = async (...args) => JSON.parse((await cli([...args, "--json"])).stdout);
  const installed = await cli(["plugin", "install", image, "--json"], "Radar\n0\noutline\n");
  assert.match(installed.stderr, /Display name.*Search.*Maximum.*Shape.*point.*outline/s);
  const first = JSON.parse(installed.stdout);
  assert.equal(first.enabled, false);
  assert.equal(first.api, 1);
  assert.deepEqual(first.settings, { name: "Radar", limit: 0, shape: "outline" });
  assert.deepEqual(await json("plugin", "list"), [first]);
  const edited = await cli(["plugin", "edit", first.id], "\n3\npoint\n");
  assert.match(edited.stdout, /Radar.*disabled.*API 1/);
  assert.match(edited.stderr, /Maximum.*0/);
  const [saved] = await json("plugin", "list");
  assert.equal(saved.settings.limit, 3);
  await assert.rejects(
    cli(["plugin", "edit", first.id, "--json"], "\n3\nother\n"),
    /Invalid setting/,
  );
  release(1, ["outline", "line"]);
  const update = ["plugin", "update", first.id, "--json"];
  await assert.rejects(cli(update), /Missing input for Shape/);
  await assert.rejects(cli(update, "point\n"), /Invalid setting/);
  assert.deepEqual(await json("plugin", "list"), [saved]);
  const replaced = await cli(update, "outline\n");
  assert.match(replaced.stderr, /Shape.*outline.*line/);
  assert.doesNotMatch(replaced.stderr, /Display name|Maximum/);
  assert.deepEqual(JSON.parse(replaced.stdout).settings, { ...saved.settings, shape: "outline" });
  release(1);
  await cli(update);
  await cli(["plugin", "edit", first.id], "\n\npoint\n");
  const container = "core-" + randomUUID();
  const folder = join(home, "fixture");
  mkdirSync(folder);
  const ca = join(folder, "ca");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-256",
      "-nodes",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=IP:127.0.0.1,DNS:" + container,
      "-keyout",
      "key",
      "-out",
      "ca",
    ],
    { cwd: folder, stdio: "ignore" },
  );
  for (const name of ["server", "desk"])
    await build({
      entryPoints: ["core/test/docker/" + name + ".js"],
      platform: "node",
      bundle: true,
      // Load sharp and its platform-specific binaries from the installed packages.
      external: ["sharp"],
      format: name === "server" ? "cjs" : "esm",
      outfile: join(folder, name + (name === "server" ? ".cjs" : ".mjs")),
    });
  docker("network", "create", "--internal", network);
  names.push(container);
  function prepare(mode) {
    writeFileSync(
      join(home, "core.json"),
      JSON.stringify({ container, network, mode, port: 8443, ca }),
    );
    docker(
      "create",
      "--name",
      container,
      "--label",
      "org.atlas.api=1",
      "--user",
      process.getuid() + ":" + process.getgid(),
      "--network",
      network,
      "-v",
      folder + ":/fixture",
      "-v",
      join(process.cwd(), "node_modules") + ":/node_modules:ro",
      "-e",
      "MODE=" + mode,
      "-e",
      "NODE_EXTRA_CA_CERTS=/fixture/ca",
      "node:26-slim",
      "node",
      "/fixture/server.cjs",
    );
  }
  prepare("open");
  release(0);
  assert.match((await cli(["plugin", "update", first.id])).stdout, /Radar.*API 0.*update Plugin/);
  release(2);
  const updated = await json("plugin", "update", first.id);
  assert.equal(updated.api, 2);
  assert.match(updated.warning, /Radar.*API 2.*Core.*1.*update Core/);
  assert.deepEqual(updated.settings, saved.settings);
  assert.notEqual(updated.imageId, first.imageId);
  release(1);
  assert.equal((await json("plugin", "update", first.id)).imageId, first.imageId);

  const name = (id) => "atlas-plugin-" + id;
  // Docker removes --rm containers asynchronously after they stop.
  const removed = container => t.waitFor(
    () => assert.equal(docker("ps", "-aq", "--filter", "name=^/" + container + "$"), ""),
    { timeout: 5000, interval: 100 },
  );
  const a = name(first.id);
  names.unshift(a);
  assert.equal((await json("plugin", "enable", first.id)).enabled, true);
  assert.equal(docker("ps", "-aq", "--filter", "name=" + a), "");
  assert.equal((await json("start")).running, true);
  async function report(name) {
    for (let i = 0; i < 50; i++) {
      const log = docker("logs", name);
      if (log) return JSON.parse(log);
      await delay(100);
    }
    throw Error("Worker did not register");
  }
  const initial = await report(a);
  assert.deepEqual(initial, {
    id: "P1",
    thread: 1,
    observed: "accepted",
    jobs: [],
    settings: saved.settings,
    local: true,
    keyed: false,
  });
  assert.match(docker("inspect", "-f", "{{.HostConfig.NetworkMode}}", a), /^container:/);
  const human = await cli(["plugin", "install", image], "Radar\n\n\n");
  const [, second] = await json("plugin", "list");
  assert.ok(human.stdout.includes(second.id));
  assert.equal(second.settings.name, first.settings.name);
  assert.notEqual(first.id, second.id);
  const b = name(second.id);
  names.unshift(b);
  await cli(["plugin", "enable", second.id]);
  assert.equal((await report(b)).id, "P2");
  const instance = docker("inspect", "-f", "{{.Id}}", b);
  assert.equal(docker("exec", container, "node", "/fixture/desk.mjs", "P1"), "J1\nJ2");
  const changed = JSON.parse((await cli(["plugin", "edit", first.id, "--json"], "\n7\n\n")).stdout);
  assert.equal(changed.settings.limit, 7);
  assert.deepEqual(await report(a), initial);
  assert.match((await cli(["plugin", "stop", first.id])).stdout, /Radar.*enabled.*stopped/);
  assert.equal((await json("plugin", "start", first.id)).running, true);
  assert.deepEqual(await report(a), {
    ...initial,
    settings: changed.settings,
    thread: 2,
    jobs: [
      ["J1", "running"],
      ["J2", "pending"],
    ],
  });
  assert.equal(docker("inspect", "-f", "{{.Id}}", b), instance);
  await json("plugin", "disable", second.id);
  await removed(b);
  await cli(["stop"]);
  await removed(a);
  release(2);
  await json("plugin", "update", first.id);
  const started = await json("start");
  assert.match(started.plugins[0].warning, /Radar.*update Core/);
  assert.equal(docker("inspect", "-f", "{{.State.Running}}", container), "true");
  assert.equal(docker("exec", container, "node", "/fixture/desk.mjs"), "running,pending");
  assert.equal(docker("ps", "-aq", "--filter", "name=atlas-plugin-" + first.id), "");
  assert.equal(docker("ps", "-aq", "--filter", "name=" + b), "");
  assert.match((await cli(["plugin", "remove", first.id])).stdout, /removed/);
  await json("plugin", "remove", second.id);
  assert.deepEqual(await json("plugin", "list"), []);
  await json("stop");
  docker("rm", container);
  writeFileSync(join(folder, "password"), randomUUID(), { mode: 0o600 });
  prepare("normal");
  release(1);
  await json("start");
  for (let i = 0; i < 50 && !docker("logs", container).includes("ready"); i++) await delay(100);
  docker("exec", container, "node", "/fixture/desk.mjs");
  const path = join(folder, "program");
  await assert.rejects(cli(["plugin", "install", image, "--json"], "\n\n\n"), /--key-file/);
  const normal = await cli(["plugin", "install", image, "--key-file", path, "--json"], "\n\n\n");
  const third = JSON.parse(normal.stdout);
  names.unshift(name(third.id));
  const enabled = await cli(["plugin", "enable", third.id]);
  assert.ok(
    !(normal.stdout + normal.stderr + enabled.stdout + enabled.stderr).includes(
      readFileSync(path, "utf8"),
    ),
  );
  assert.equal(docker("inspect", "-f", "{{.HostConfig.NetworkMode}}", name(third.id)), network);
  assert.deepEqual(await report(name(third.id)), {
    ...initial,
    settings: third.settings,
    keyed: true,
    local: false,
  });
  await json("stop");
  await cli(["start"]);
  assert.deepEqual(await report(name(third.id)), {
    ...initial,
    thread: 2,
    settings: third.settings,
    keyed: true,
    local: false,
  });
  const originalKey = readFileSync(path, "utf8");
  docker("exec", container, "node", "/fixture/desk.mjs");
  assert.notEqual(readFileSync(path, "utf8"), originalKey);
  await cli(["plugin", "edit", third.id, "--key-file", path], "\n\n\n");
  for (const logs of [(await cli(["logs"])).stdout, (await json("logs")).plugins[0].logs]) {
    assert.ok(!logs.includes(originalKey));
    assert.match(logs, /Worker stderr \[redacted\]/);
  }
  await json("plugin", "remove", third.id);
  await removed(name(third.id));
  await json("stop");
});
