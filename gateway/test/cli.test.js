import { edit, request, result, untilGateway } from "./management.js";
import assert from "node:assert/strict";
import { execFileSync, execFile, spawnSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, renameSync, globSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { once } from "node:events";
import { createServer } from "node:https";
import { WebSocketServer } from "ws";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { launch } from "./fixture.js";
import { saved } from "./saved.js";

function install(t) {
  const root = mkdtempSync(join(tmpdir(), "atlas-cli-test-"));
  t.after(() => {
    for (const file of globSync("home/gateways/*/atlas-gateway-*.service", { cwd: root })) {
      const unit = basename(file);
      spawnSync("systemctl", ["--user", "reset-failed", unit]);
      spawnSync("systemctl", ["--user", "disable", "--now", unit]);
    }
    rmSync(root, { recursive: true });
  });
  const pack = execFileSync("npm", ["pack", "./dist/package", "--silent", "--pack-destination", root], { encoding: "utf8" }).trim();
  execFileSync("npm", ["install", "--offline", "-g", "--prefix", root, join(root, pack)]);
  const home = join(root, "home");
  const bin = join(root, "bin/atlas-gateway");
  const env = { ...process.env, ATLAS_HOME: home, ATLAS_IP_INTERFACE: "127.0.0.1" };
  function run(args, input = "") {
    return new Promise((resolve, reject) => {
      const child = execFile(bin, args, { cwd: root, env }, (error, stdout, stderr) => {
        if (error) reject(Object.assign(error, { stderr }));
        else resolve({ stdout: stdout.trim(), stderr });
      });
      child.stdin.end(input);
    });
  }
  return { root, home, bin, env, run };
}

test("A technician installs offline and sets up a private Gateway from the prompts", async t => {
  const { run, home } = install(t);
  const f = await saved(t, true);
  const { stdout, stderr } = await run(["setup", "--json"],
    ["North", f.url, join(f.data, "cert"), f.key, "ip", f.trust, ""].join("\n"));
  assert.match(stderr, /name.*Core.*CA file.*key.*Fieldlink.*trust file/is);
  assert.ok(!(stderr + stdout).includes(f.key));
  assert.equal(JSON.parse(stdout).name, "North");
  for (const path of readdirSync(home, { recursive: true })) {
    const stat = statSync(join(home, path));
    assert.equal(stat.mode & 0o777, stat.isDirectory() ? 0o700 : 0o600);
  }
});

function system(...args) {
  return execFileSync("systemctl", ["--user", ...args], { encoding: "utf8" }).trim();
}

async function eventually(read, matches) {
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    const value = await read();
    if (matches(value)) return value;
    await delay(100);
  }
  assert.fail("Timed out waiting for " + matches);
}

test("Two saved Gateways run independently and keep the rover's report ID after stop", { timeout: 60000 }, async t => {
  const { root, run } = install(t);
  const f = await saved(t);
  const json = async (...args) => JSON.parse((await run([...args, "--json"])).stdout);
  const units = [];
  for (const name of ["North", "South"]) {
    const { unit } = await json("setup", "--name", name, "--core", f.url, "--ca", join(f.data, "cert"),
      "--open", "--fieldlink", "ip", "--trust", name + ".trust");
    assert.match(unit, /^atlas-gateway-.*\.service$/);
    units.push(unit);
    assert.match((await run(["start", name])).stdout, /running/);
    assert.equal(system("is-active", unit), "active");
  }
  assert.equal(f.desk.picture().gateways.length, 2);
  const file = join(root, "private.rover");
  const result = await json("rover-file", "North", "--id", "field-rover", "--out", file);
  assert.ok(result.created);
  const rover = f.scout(file);
  const { reportId } = await rover.wait("measured");
  const rows = await eventually(() => json("logs", "North"), rows =>
    rows.some(r => r.event === "forwarded" && r.reportId === reportId));
  for (const row of rows) assert.equal(new Date(row.at).toISOString(), row.at);
  assert.equal((await json("stop", "North")).running, false);
  assert.equal(system("is-active", units[1]), "active");
  const logs = (await run(["logs", "North"])).stdout;
  assert.ok(logs.includes(reportId) && !logs.includes("field-rover"));
  assert.match(logs, /forwarded .*assetId=A1 .*reportId=/);
  assert.ok(!logs.includes(JSON.parse(readFileSync(file, "utf8")).key));
});

test("A saved key can come from stdin. Invalid keys, certificates and addresses give a diagnosis", async t => {
  const { run, env } = install(t);
  const f = await saved(t, true);
  const flags = ["--core", f.url, "--fieldlink", "ip", "--trust", f.trust, "--json"];
  const ca = join(f.data, "cert");
  async function failure(args, reason) {
    await assert.rejects(run([...args, ...flags]), error => {
      assert.match(JSON.parse(error.stderr).error, reason);
      assert.ok(!error.stderr.includes(f.key));
      return true;
    });
  }
  await failure(["setup", "--name", "Bad", "--ca", f.file, "--open"], /untrusted.*certificate/i);
  env.NODE_EXTRA_CA_CERTS = ca;
  const hosted = await run(["setup", "--name", "Hosted", "--open", ...flags]);
  assert.equal(hosted.stderr, "");
  delete env.NODE_EXTRA_CA_CERTS;
  const { stdout, stderr } = await run(["setup", "--name", "Normal", "--ca", ca, "--key-file", "-", ...flags], f.key + "\n");
  assert.equal(stderr, "");
  const { unit } = JSON.parse(stdout);
  await run(["start", "Normal"]);
  const pid = system("show", unit, "-p", "MainPID", "--value");
  const output = [stdout, (await run(["logs", "Normal"])).stdout, system("cat", unit),
    readFileSync("/proc/" + pid + "/cmdline", "utf8")].join("\n");
  assert.ok(!output.includes(f.key));
  await run(["stop", "Normal"]);
  await failure(["start", "--name", "Wrong", "--ca", ca, "--key-file", f.file], /invalid gateway key/i);
  await f.stopCore();
  await failure(["setup", "--name", "Offline", "--open"], /cannot reach core/i);
  assert.match((await run(["start", "Normal"])).stdout, /cannot reach core/i);
});

test("Foreground waits for Core, rejects untrusted certificates and stops without saved files", async t => {
  const { root, bin, env, run } = install(t);
  const f = await saved(t, true);
  const flags = ["start", "--core", f.url, "--name", "Field", "--fieldlink", "ip", "--trust", f.trust,
    "--key-file", join(f.dir, "key"), "--json"];
  const wrong = join(root, "wrong");
  writeFileSync(wrong, "a".repeat(43), { mode: 0o600 });
  const ca = ["--ca", join(f.data, "cert")];
  await assert.rejects(run([...flags, ...ca, "--key-file", wrong]), /Invalid Gateway key/);
  const before = readdirSync(root);
  async function foreground(args, event, reason) {
    const child = spawn(bin, args, { env: { ...env, TMPDIR: root }, cwd: root });
    const closed = once(child, "close");
    try {
      const lines = createInterface({ input: child.stdout });
      const row = JSON.parse((await once(lines, "line"))[0]);
      assert.equal(row.event, event);
      if (reason) assert.match(row.reason, reason);
      assert.ok(!readFileSync("/proc/" + child.pid + "/cmdline", "utf8").includes(f.key));
    } finally {
      child.kill();
      await closed;
    }
    assert.deepEqual(readdirSync(root), before);
  }
  await foreground(flags, "waiting", /untrusted.*certificate/i);
  await foreground([...flags, ...ca], "listening");
  await f.stopCore();
  await foreground([...flags, ...ca], "waiting", /cannot reach core/i);
});

test("A real terminal hides the Gateway key", async t => {
  const { root, env } = install(t);
  const f = await saved(t, true);
  const terminal = spawn("script", ["-qec", "bin/atlas-gateway setup", "/dev/null"], { env, cwd: root });
  const closed = once(terminal, "close");
  const prompts = [
    ["Gateway name", "North"], ["Core HTTPS", f.url], ["CA file", join(f.data, "cert")],
    ["Gateway key", f.key], ["Fieldlink", "ip"], ["trust file", f.trust],
  ];
  let output = "";
  terminal.stdout.on("data", data => {
    output += data;
    if (prompts.length && output.includes(prompts[0][0])) terminal.stdin.write(prompts.shift()[1] + "\n");
  });
  t.after(() => terminal.kill());
  assert.equal((await closed)[0], 0);
  assert.ok(!output.includes(f.key));
  assert.match(output, /North set up/);
});

test("Start reports Core rejecting a saved key without printing it", async t => {
  const { root, run } = install(t);
  const f = await saved(t, true);
  const key = "a".repeat(43);
  writeFileSync(join(root, "bad.key"), key, { mode: 0o600 });
  await run(["setup", "--name", "Wrong", "--core", f.url, "--ca", join(f.data, "cert"),
    "--fieldlink", "ip", "--trust", f.trust, "--key-file", "bad.key", "--json"]);
  await assert.rejects(run(["start", "Wrong", "--json"]), error => {
    assert.match(JSON.parse(error.stderr).error, /invalid gateway key/i);
    assert.ok(!error.stderr.includes(key));
    return true;
  });
  const logs = (await run(["logs", "Wrong"])).stdout;
  assert.match(logs, /invalid gateway key/i);
  assert.ok(!logs.includes(key));
});

test("Boot is per Gateway. A crash restores Scout and a deliberate stop stays stopped", { timeout: 60000 }, async t => {
  const { run } = install(t);
  const f = await saved(t);
  const json = async (...args) => JSON.parse((await run([...args, "--json"])).stdout);
  const setup = name => json("setup", "--name", name, "--open", "--core", f.url, "--ca", join(f.data, "cert"),
    "--fieldlink", "ip", "--trust", f.trust);
  const { unit } = await setup("North");
  const south = await setup("South");
  assert.equal((await json("boot", "enable", "North")).enabled, true);
  assert.equal(system("is-enabled", unit), "enabled");
  assert.notEqual(spawnSync("systemctl", ["--user", "is-enabled", south.unit]).status, 0);
  const definition = system("cat", unit);
  assert.match(definition, /WantedBy=default.target/);
  assert.match(definition, /Restart=on-failure/);
  await run(["start", "North"]);
  const pid = () => system("show", unit, "-p", "MainPID", "--value");
  const first = pid();
  const rover = f.scout();
  const { assetId, run: current } = await rover.wait("assigned");
  await f.asset(a => a.reports.length);
  system("kill", "--kill-whom=main", "--signal=KILL", unit);
  await rover.wait("looking");
  await eventually(pid, value => value !== "0" && value !== first);
  await eventually(() => json("logs", "North"), rows => rows.filter(r => r.event === "listening").length === 2);
  rover.child.stdin.write("step");
  const returned = await rover.wait(r => r.frame?.assetId);
  assert.equal(returned.frame.assetId, assetId);
  assert.equal(returned.frame.run, current);
  assert.deepEqual(f.desk.gateway("G1").assetIds, [assetId]);
  await run(["stop", "North"]);
  assert.equal(system("show", unit, "-p", "ActiveState", "--value"), "inactive");
  assert.equal(pid(), "0");
  assert.equal((await json("boot", "disable", "North")).enabled, false);
  assert.notEqual(spawnSync("systemctl", ["--user", "is-enabled", unit]).status, 0);
});

test("An offline update leaves the process alone and keeps North's Run, Scout and pending Position", { timeout: 60000 }, async t => {
  const { run, root } = install(t);
  const f = await saved(t, true);
  const { stdout } = await run(["setup", "--name", "North", "--core", f.url, "--ca", join(f.data, "cert"),
    "--key-file", join(f.dir, "key"), "--fieldlink", "ip", "--trust", f.trust, "--json"]);
  const { unit } = JSON.parse(stdout);
  const release = join(root, "release");
  cpSync("dist/package", release, { recursive: true });
  const manifest = join(release, "package.json");
  const next = { ...JSON.parse(readFileSync(manifest)), version: "0.0.0-next" };
  writeFileSync(manifest, JSON.stringify(next));
  const pack = execFileSync("npm", ["pack", release, "--silent", "--pack-destination", root], { encoding: "utf8" }).trim();
  await run(["start", "North"]);
  const pid = () => system("show", unit, "-p", "MainPID", "--value");
  const first = pid();
  const scout = f.scout();
  const { run: current, assetId } = await scout.wait("assigned");
  await f.asset(a => a.reports.length);
  await f.stopCore();
  await eventually(() => run(["logs", "North"]), r => r.stdout.includes("offline"));
  scout.child.stdin.write("step");
  const position = await scout.wait(r => r.measurement?.position.latitude === 35.00001);
  await scout.wait(r => r.frame?.received === 3);
  scout.child.kill();
  await scout.closed;
  const result = await run(["update", pack, "--json"]);
  assert.equal(JSON.parse(result.stdout).version, next.version);
  assert.equal(pid(), first);
  const installed = JSON.parse(readFileSync(join(root, "lib/node_modules", next.name, "package.json")));
  assert.equal(installed.version, next.version);
  await run(["stop", "North"]);
  await f.restartCore();
  await run(["start", "North"]);
  await eventually(() => run(["logs", "North"]), r => r.stdout.includes(position.reportId));
  const returned = f.scout();
  const assignment = await returned.wait("assigned");
  assert.equal(assignment.assetId, assetId);
  assert.equal(assignment.run, current);
});

test("A version mismatch names both APIs and the component to update on start and reconnect", { timeout: 60000 }, async t => {
  const { run } = install(t);
  const f = await saved(t);
  const ca = join(f.data, "cert");
  const flags = ["--name", "North", "--open", "--core", f.url, "--ca", ca, "--fieldlink", "ip", "--trust", f.trust];
  await run(["setup", ...flags]);
  const server = createServer({ cert: readFileSync(ca), key: readFileSync(join(f.data, "key")) });
  const wss = new WebSocketServer({ server });
  let version = 2;
  wss.on("connection", socket => socket.once("message", () =>
    socket.send(JSON.stringify({ type: "versionMismatch", version }))));
  t.after(() => { wss.close(); server.close(); });
  await run(["start", "North"]);
  await f.stopCore();
  server.listen(Number(new URL(f.url).port), "127.0.0.1");
  await once(server, "listening");
  const problem = /Core API 2, Gateway API 1. Update Gateway/;
  await assert.rejects(run(["start", ...flags]), problem);
  await eventually(() => run(["logs", "North"]), logs => problem.test(logs.stdout));
  await run(["stop", "North"]);
  version = 0;
  await assert.rejects(run(["start", "North"]), /Core API 0, Gateway API 1. Update Core/);
});

test("Reading a foreground key from a terminal never echoes it", async t => {
  const { root, env } = install(t);
  const f = await saved(t, true);
  const command = 'bin/atlas-gateway start --core "$CORE" --ca "$CA" --name North --fieldlink ip --trust north.trust --key-file -';
  const terminal = spawn("script", ["-qec", command, "/dev/null"], {
    cwd: root, env: { ...env, CORE: f.url, CA: join(f.data, "cert"), TMPDIR: root },
  });
  const closed = once(terminal, "close");
  let output = "";
  terminal.stdout.on("data", data => {
    output += data;
    if (data.includes("Gateway key")) terminal.stdin.write(f.key + "\n");
    if (data.includes("listening")) terminal.stdin.write("\x03");
  });
  t.after(() => terminal.kill());
  await closed;
  assert.ok(!output.includes(f.key));
  assert.match(output, /listening/);
});

test("A startup failure after connecting to Core exits foreground and service processes", async t => {
  const { run, bin, env, home } = install(t);
  const f = await saved(t);
  const flags = ["--name", "Broken", "--open", "--core", f.url, "--ca", join(f.data, "cert"),
    "--fieldlink", "ip", "--trust", f.trust];
  await run(["setup", ...flags]);
  for (const args of [["start", ...flags], ["serve", join(home, "gateways", "Broken")]]) {
    const child = spawn(bin, args, { env: { ...env, ATLAS_IP_INTERFACE: "192.0.2.254" } });
    const timer = setTimeout(() => child.kill(), 3000);
    const [code, signal] = await once(child, "close");
    clearTimeout(timer);
    assert.equal(signal, null);
    assert.equal(code, args[0] === "serve" ? 78 : 1);
  }
});

test("A saved Gateway returns after seven quick crashes", { timeout: 40000 }, async t => {
  const { run } = install(t);
  const f = await saved(t);
  const { unit } = JSON.parse((await run(["setup", "--name", "Crash", "--open", "--core", f.url,
    "--ca", join(f.data, "cert"), "--fieldlink", "ip", "--trust", f.trust, "--json"])).stdout);
  await run(["start", "Crash"]);
  for (let i = 0; i < 7; i++) {
    system("kill", "--kill-whom=main", "--signal=KILL", unit);
    const state = await eventually(() => system("show", unit, "-p", "ActiveState", "--value"),
      value => value === "failed" || value === "active" && Number(system("show", unit, "-p", "NRestarts", "--value")) > i);
    assert.equal(state, "active");
  }
  await run(["stop", "Crash"]);
});

test("Help lists commands and ordinary mistakes name the Gateway", async t => {
  const { run } = install(t);
  for (const args of [[], ["help"], ["--help"]]) {
    const { stdout } = await run(args);
    for (const command of ["setup", "start", "stop", "boot", "logs", "rover-file", "update"])
      assert.ok(stdout.includes(command));
  }
  for (const args of [["start"], ["stop"], ["logs"], ["rover-file"], ["boot", "enable"], ["boot", "disable"]]) {
    await assert.rejects(run([...args, "Missing", "--json"]), error => {
      assert.match(JSON.parse(error.stderr).error, /Gateway Missing.*not.*set up/);
      return true;
    });
  }
});

test("A duplicate setup names the existing Gateway", async t => {
  const { run } = install(t);
  const f = await saved(t);
  const flags = ["setup", "--name", "North", "--open", "--core", f.url, "--ca", join(f.data, "cert"),
    "--fieldlink", "ip", "--trust", f.trust];
  await run(flags);
  await assert.rejects(run(flags), /Gateway North.*already.*set up/);
});

test("An Admin restarts the saved service and both settings follow it into the next Run", { timeout: 45000 }, async t => {
  const { run } = install(t);
  const f = await saved(t, true);
  const { desk } = f;
  const { unit } = JSON.parse((await run(["setup", "--name", "North", "--core", f.url,
    "--ca", join(f.data, "cert"), "--key-file", join(f.dir, "key"), "--fieldlink", "ip",
    "--trust", f.trust, "--json"])).stdout);
  await run(["start", "North"]);
  const pid = () => system("show", unit, "-p", "MainPID", "--value");
  const first = pid();
  const rover = launch(t, "--import", "./test/wire.js", "dist/atlas-rover.mjs", "--file", f.file);
  await rover.wait("assigned");
  await desk.request({ type: "setting", requestId: "pause", assetId: "A1", setting: { setting: "pause", value: true } });
  await rover.wait("setting");
  const move = await f.command();
  await f.asset(a => a.queue?.taskIds.includes(move));
  await edit(desk, "gateway", "diagnosticInterval", 2);
  await edit(desk, "fieldlink", "chunkSize", 4);
  const { managementId } = await request(desk, { type: "restart", target: "gateway" });
  await rover.wait("looking");
  assert.equal((await rover.wait(r => r.frame?.assetId)).frame.assetId, "A1");
  assert.deepEqual((await rover.wait("queue")).queue.taskIds, [move]);
  assert.deepEqual(await result(desk, managementId), { status: "succeeded" });
  assert.notEqual(pid(), first);
  function check(gateway) {
    assert.equal(gateway.settings.diagnosticInterval.value, 2);
    assert.equal(gateway.fieldlink.settings.chunkSize.value, 4);
  }
  check(desk.gateway("G1"));
  await desk.request({ type: "endRun", requestId: "end", run: desk.run });
  desk.close();
  const fresh = await f.openDesk("west");
  check(await untilGateway(fresh, g => g.health === "healthy", "G2"));
  await run(["stop", "North"]);
  assert.equal(pid(), "0");
});

test("An installed Cable runs beside IP, takes remote actions and survives a CLI update", { timeout: 60000 }, async t => {
  const { root, home, run } = install(t);
  const f = await saved(t);
  const { desk } = f;
  const json = async (...args) => JSON.parse((await run([...args, "--json"])).stdout);
  const pack = folder => execFileSync("npm", ["pack", folder, "--silent", "--pack-destination", root],
    { encoding: "utf8" }).trim();
  const file = pack("../examples/fieldlink-cable");
  assert.deepEqual(await json("fieldlink", "install", file), { installed: ["cable"] });
  rmSync(join(root, file));
  const example = join(home, "fieldlinks/node_modules/fieldlink-cable");
  execFileSync(process.execPath, [join(example, "check.js"), join(process.cwd(), "dist/sdk/check.js")]);
  const cable = join(root, "cable");
  mkdirSync(cable, { mode: 0o700 });
  const ca = join(f.data, "cert");
  const { stderr } = await run(["setup"], ["North", f.url, ca, "", "cable", "cable", ""].join("\n"));
  assert.match(stderr, /Fieldlink \(ip, cable\).*Private cable directory/s);
  const setup = (name, ...args) => json("setup", "--name", name, "--core", f.url, "--ca", ca, "--open", ...args);
  await setup("Spare", "--fieldlink", "cable", "--cable", cable);
  await setup("South", "--fieldlink", "ip", "--trust", f.trust);
  await run(["start", "North"]);
  const rover = launch(t, join(example, "rover.js"), cable);
  await rover.wait("assigned");
  await f.asset(a => a.reports.some(r => r.position));
  await run(["start", "South"]);
  const scout = f.scout();
  assert.equal((await scout.wait("assigned")).assetId, "A2");
  const move = await f.command();
  await f.asset(a => desk.task(move).execution.state === "done" && a.reports.some(r => r.position?.latitude === 35.00004));
  assert.equal(desk.gateway("G2").fieldlink.type, "ip");
  assert.equal(desk.gateway("G1").fieldlink.type, "cable");
  assert.deepEqual(await edit(desk, "gateway", "diagnosticInterval", 1), { status: "succeeded", value: 1 });
  assert.deepEqual(await edit(desk, "fieldlink", "checkInterval", 200), { status: "succeeded", value: 200 });
  await untilGateway(desk, g => g.fieldlink.diagnostics.connected.value);
  renameSync(cable, cable + "-out");
  assert.equal((await untilGateway(desk, g => g.health === "unhealthy")).contact.status, "yes");
  renameSync(cable + "-out", cable);
  await untilGateway(desk, g => g.health === "healthy");
  await f.asset(a => a.contact.status === "yes");
  for (const target of ["fieldlink", "gateway"]) {
    const replies = await Promise.all([1, 2].map(() => request(desk, { type: "restart", target })));
    for (const reply of replies)
      assert.deepEqual(await result(desk, reply.managementId), { status: "succeeded" });
    await f.asset(a => a.contact.status === "yes");
    assert.equal(desk.gateway("G1").fieldlink.settings.checkInterval.value, 200);
  }
  await run(["stop", "North"]);
  await f.asset(a => a.contact.status === "no");
  const release = join(root, "release");
  cpSync("dist/package", release, { recursive: true });
  const manifest = join(release, "package.json");
  const next = { ...JSON.parse(readFileSync(manifest)), version: "0.0.0-cable" };
  writeFileSync(manifest, JSON.stringify(next));
  assert.equal((await json("update", pack(release))).version, next.version);
  await run(["start", "North"]);
  await f.asset(a => a.contact.status === "yes");
  assert.deepEqual(desk.gateway("G1").assetIds, ["A1"]);
  assert.equal(desk.gateway("G1").fieldlink.type, "cable");
  assert.equal(desk.gateway("G1").fieldlink.settings.checkInterval.value, 200);
  assert.deepEqual(desk.gateway("G2").assetIds, ["A2"]);
  await run(["stop", "North"]);
  await run(["stop", "South"]);
});

test("A bad Fieldlink cannot replace Cable or stop IP from running", { timeout: 30000 }, async t => {
  const { root, home, run } = install(t);
  const f = await saved(t);
  const pack = folder => execFileSync("npm", ["pack", folder, "--silent", "--pack-destination", root],
    { encoding: "utf8" }).trim();
  const flags = ["--open", "--core", f.url, "--ca", join(f.data, "cert")];
  await run(["setup", "--name", "North", ...flags, "--fieldlink", "ip", "--trust", f.trust]);
  await run(["start", "North"]);
  const installPackage = file => run(["fieldlink", "install", file]);
  await assert.rejects(installPackage(pack("./dist/package")), error => /not a usable Fieldlink/i.test(error.stderr));
  await installPackage(pack("../examples/fieldlink-cable"));
  await run(["setup", "--name", "Cable", ...flags, "--fieldlink", "cable", "--cable", root]);
  const bad = join(root, "bad");
  cpSync("../examples/fieldlink-cable", bad, { recursive: true });
  const source = join(bad, "index.js");
  const broken = 'throw Error("wrong Node version");';
  writeFileSync(source, broken);
  await assert.rejects(installPackage(pack(bad)), error => /not a usable Fieldlink.*wrong Node version/i.test(error.stderr));
  writeFileSync(source, "export const type = 'cable';");
  await assert.rejects(installPackage(pack(bad)), error => /not a usable Fieldlink/i.test(error.stderr));
  await run(["start", "Cable"]);
  await run(["stop", "Cable"]);
  writeFileSync(join(home, "fieldlinks/node_modules/fieldlink-cable/index.js"), broken);
  assert.match((await run(["help"])).stdout, /setup/);
  assert.match((await run(["logs", "North"])).stdout, /listening/);
  await run(["stop", "North"]);
  await run(["start", "North"]);
  assert.equal((await f.scout().wait("assigned")).assetId, "A1");
  await assert.rejects(run(["start", "Cable"]), error => /cable.*wrong Node version/i.test(error.stderr));
});
