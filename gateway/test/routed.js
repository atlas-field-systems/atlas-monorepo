import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { launchProgram } from "./fixture.js";
import { saved } from "./saved.js";
import { move } from "./work.js";

test("An installed Gateway reaches a normal Run through a router", async t => {
  const { ATLAS_HOME: root, field, router } = process.env;
  const cli = join(root, "bin/atlas-gateway");
  const network = "10.1.0.2";
  const f = await saved(t, true, { network, cli });
  const { desk, asset } = f;
  assert.equal(desk.mode, "normal");
  const route = state => execFileSync("nsenter", ["-n", "-t", router, "sysctl", "-qw", "net.ipv4.ip_forward=" + state]);
  const enter = ["-n", "-t", field];
  const launch = (...args) => launchProgram(t, "10.2.0.2", "nsenter", ...enter, ...args);
  const flags = [cli, "start", "--fieldlink", "ip", "--core", f.url.replace("127.0.0.1", network),
    "--name", "North", "--instance", f.instance, "--trust", f.trust];
  const key = ["--key-file", join(f.dir, "key")];
  const ca = ["--ca", join(f.data, "cert")];
  const stop = async program => {
    program.child.kill();
    await program.closed;
  };
  const untrusted = launch(...flags, ...key);
  assert.match((await untrusted.wait("waiting")).reason, /untrusted.*certificate/i);
  await stop(untrusted);
  const wrong = join(f.dir, "wrong");
  writeFileSync(wrong, "a".repeat(43), { mode: 0o600 });
  await assert.rejects(promisify(execFile)("nsenter", [...enter, ...flags, ...ca, "--key-file", wrong]),
    /Invalid Gateway key/);
  assert.equal(desk.picture().gateways.length, 0);
  console.log("Refused an untrusted certificate and a wrong Gateway key");

  const gateway = launch(...flags, ...ca, ...key);
  await gateway.wait("listening");
  const scout = launch(process.execPath, join(root, "atlas-rover.mjs"), "--file", f.file);
  assert.equal((await scout.wait("assigned")).assetId, "A1");
  const start = await scout.wait("measured");
  const moved = await scout.wait("measured");
  assert.notDeepEqual(start.measurement.position, moved.measurement.position);
  await asset(a => a.reports[0]?.measuredAt === moved.measurement.measuredAt);
  console.log("North registered Scout as A1 and relayed movement", moved.measurement.position);

  const id = await f.command();
  await asset(a => a.queue?.taskIds.includes(id));
  route(0);
  await gateway.wait("offline");
  await scout.wait(r => r.update?.state === "done" && r.update.taskId === id);
  assert.notEqual(desk.task(id).execution.state, "done");
  const before = await desk.trail("A1");
  const catchingUp = asset(a => a.catchingUp);
  route(1);
  await catchingUp;
  await asset(a => !a.catchingUp && desk.task(id).execution.state === "done");
  const trail = await desk.trail("A1");
  assert.ok(before.points.length < trail.points.length);
  assert.deepEqual(trail.points.map(p => p.measurement), scout.log.filter(r => r.event === "measured").map(r => r.measurement));
  assert.deepEqual(trail.points.at(-1).measurement.position, move.position);
  console.log(id, "completed during the cut. Trail grew from", before.points.length, "to", trail.points.length);

  await stop(gateway);
  await asset(a => a.contact.status === "no");
  const next = launch(...flags, ...ca, ...key);
  await next.wait("listening");
  await asset(a => a.contact.status === "yes");
  assert.deepEqual(desk.gateway("G1").assetIds, ["A1"]);
  assert.equal(desk.picture().gateways.length, 1);
  assert.equal(desk.task(id).execution.state, "done");
  console.log("After restart North kept G1, Scout kept A1 and", id, "stayed done");
});
