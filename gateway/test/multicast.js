import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import test from "node:test";
import { field, launchFrom, launchProgram } from "./fixture.js";

const scenario = process.argv[2];
test(scenario, { timeout: 10000 }, async t => {
  const peer = spawn("unshare", ["-n", "sh", "-ec", "ip link set lo up; echo ready; exec sleep infinity"]);
  t.after(() => peer.kill());
  await once(peer.stdout, "data");
  const enter = ["-n", "-t", String(peer.pid)];
  const ip = args => execFileSync("ip", args.split(" "));
  const remote = args => execFileSync("nsenter", [...enter, "ip", ...args.split(" ")]);
  ip("link set lo up");
  function link(n) {
    ip(`link add north${n} type veth peer name scout${n} netns ${peer.pid}`);
    ip(`addr add 10.9.${n}.1/24 dev north${n}`);
    ip(`link set north${n} up`);
    remote(`addr add 10.9.${n}.2/24 dev scout${n}`);
    remote(`link set scout${n} up`);
  }
  if (scenario === "without a router") {
    // Both links reach North. Only one should carry a rover session.
    link(1);
    link(2);
    ip("addr add 10.10.1.1/24 dev north1");
  } else {
    for (const run of [ip, remote]) {
      run("link add internet type dummy");
      run("addr add 172.30.0.2/24 dev internet");
      run("link set internet up");
      run("route add default via 172.30.0.1");
    }
    if (scenario === "off the default route") link(1);
  }

  const f = await field(t, { start: false });
  const desk = await f.desk("east");
  const north = launchFrom(t, undefined, "dist/cli/index.js", "start", "--name", "North",
    "--fieldlink", "ip", "--core", f.url, "--ca", join(f.data, "cert"), "--trust", f.trust);
  await north.wait("listening");
  const scout = launchProgram(t, undefined, "nsenter", ...enter, process.execPath, "dist/atlas-rover.mjs", "--file", f.file);
  await scout.wait("looking");
  if (scenario === "on a second network added after startup") link(1);
  assert.equal((await scout.wait("assigned")).assetId, "A1");
  await north.wait("forwarded");
  assert.deepEqual(desk.gateway("G1").assetIds, ["A1"]);
  assert.equal(desk.gateway("G1").health, "healthy");
  const connections = execFileSync("nsenter", [...enter, "ss", "-Hnt", "state", "established"], { encoding: "utf8" });
  assert.match(connections.trim(), /^\d+\s+\d+\s+10\.9\.([12])\.2:\d+\s+10\.9\.\1\.1:\d+$/);
});
