import assert from "node:assert/strict";
import { execFileSync, execFile, spawnSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { saved } from "./saved.js";

function install(t) {
  const root = mkdtempSync(join(tmpdir(), "atlas-cli-test-"));
  t.after(() => rmSync(root, { recursive: true }));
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
  for (;;) {
    const value = await read();
    if (matches(value)) return value;
    await delay(100);
  }
}

test("Two saved Gateways run independently and keep the rover's report ID after stop", { timeout: 60000 }, async t => {
  const { root, run } = install(t);
  const f = await saved(t);
  const json = async (...args) => JSON.parse((await run([...args, "--json"])).stdout);
  const units = [];
  try {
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
    assert.ok(!logs.includes(JSON.parse(readFileSync(file, "utf8")).key));
  } finally {
    for (const unit of units) spawnSync("systemctl", ["--user", "disable", "--now", unit]);
  }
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
  try {
    await run(["start", "Normal"]);
    const pid = system("show", unit, "-p", "MainPID", "--value");
    const output = [stdout, (await run(["logs", "Normal"])).stdout, system("cat", unit),
      readFileSync("/proc/" + pid + "/cmdline", "utf8")].join("\n");
    assert.ok(!output.includes(f.key));
    await run(["stop", "Normal"]);
  } finally {
    spawnSync("systemctl", ["--user", "disable", "--now", unit]);
  }
  await failure(["start", "--name", "Wrong", "--ca", ca, "--key-file", f.file], /invalid gateway key/i);
  await f.stopCore();
  await failure(["setup", "--name", "Offline", "--open"], /cannot reach core/i);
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
  const { stdout } = await run(["setup", "--name", "Wrong", "--core", f.url, "--ca", join(f.data, "cert"),
    "--fieldlink", "ip", "--trust", f.trust, "--key-file", "bad.key", "--json"]);
  const { unit } = JSON.parse(stdout);
  try {
    await assert.rejects(run(["start", "Wrong", "--json"]), error => {
      assert.match(JSON.parse(error.stderr).error, /invalid gateway key/i);
      assert.ok(!error.stderr.includes(key));
      return true;
    });
    const logs = (await run(["logs", "Wrong"])).stdout;
    assert.match(logs, /invalid gateway key/i);
    assert.ok(!logs.includes(key));
  } finally {
    spawnSync("systemctl", ["--user", "reset-failed", unit]);
    spawnSync("systemctl", ["--user", "disable", "--now", unit]);
  }
});
