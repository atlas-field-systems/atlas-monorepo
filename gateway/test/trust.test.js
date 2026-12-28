import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { field, issue, launch, launchFrom } from "./fixture.js";

async function refused(rover, reason) {
  const [code] = await rover.closed;
  assert.equal(code, 1);
  assert.ok(!rover.log.some(row => row.event === "assigned"));
  assert.equal(rover.log.at(-1).event, "refused");
  assert.match(rover.log.at(-1).reason, reason);
}

test("A missing or damaged rover file never registers an Asset", async t => {
  const { desk, dir } = await field(t);
  const east = await desk("east");
  await refused(launch(t, "dist/rover/index.js"), /required/);
  const file = join(dir, "damaged");
  writeFileSync(file, '{"key":"private-but-truncated', { mode: 0o600 });
  const rover = launch(t, "dist/rover/index.js", "--file", file);
  await refused(rover, /damaged/i);
  assert.ok(!JSON.stringify(rover.log).includes("private-but-truncated"));
  assert.deepEqual(east.picture().assets, []);
});

test("A changed local ID damages the copy even when the file is valid JSON", async t => {
  const { dir, file } = await field(t);
  const changed = join(dir, "changed");
  const original = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(changed, JSON.stringify({ ...original, localId: "another" }), { mode: 0o600 });
  const rover = launch(t, "dist/rover/index.js", "--file", changed);
  assert.equal((await rover.wait("looking", "refused")).event, "refused");
  await refused(rover, /damaged/i);
});

test("A foreign file keeps looking without registering or revealing its contents", async t => {
  const { desk, dir, file, gateway } = await field(t);
  const east = await desk("east");
  const foreign = join(dir, "foreign");
  issue(join(dir, "south"), foreign, "rover-1");
  const rover = launch(t, "--import", "./test/drive.js", "dist/rover/index.js", "--file", foreign);
  for (let i = 0; i < 2; i++) {
    if (i) rover.child.stdin.write("step");
    assert.match((await rover.wait("refused")).reason, /verify Gateway/);
    assert.match((await gateway.wait("refused")).reason, /verify rover/);
  }
  const logs = JSON.stringify([rover.log, gateway.log]);
  const { localId, key } = JSON.parse(readFileSync(foreign, "utf8"));
  assert.ok(!logs.includes(key) && !logs.includes(localId));
  assert.deepEqual(east.picture().assets, []);
  const known = launch(t, "dist/rover/index.js", "--file", file);
  assert.equal((await known.wait("assigned")).assetId, "A1");
});

test("A second name and address cannot take over a live local ID", async t => {
  const { desk, gateway, file } = await field(t);
  const east = await desk("east");
  const first = launch(t, "--import", "./test/drive.js", "dist/rover/index.js", "--file", file);
  await first.wait("assigned");
  await gateway.wait("forwarded");
  const other = () => launchFrom(t, "127.0.0.2", "dist/rover/index.js", "--file", file, "--name", "Robin");
  const copy = other();
  await refused(copy, /already connected/);
  assert.match((await gateway.wait("refused")).reason, /already connected/);
  first.child.stdin.write("step");
  await gateway.wait("forwarded");
  assert.deepEqual(east.picture().assets.map(a => a.name), ["Scout"]);
  first.child.kill();
  await first.closed;
  const returned = other();
  assert.equal((await returned.wait("assigned")).assetId, "A1");
  assert.equal(east.picture().assets.length, 1);
});

test("A newly issued file works while the first rover keeps moving", async t => {
  const { desk, dir, file, gateway, trust } = await field(t);
  const east = await desk("east");
  const first = launch(t, "--import", "./test/drive.js", "dist/rover/index.js", "--file", file);
  await first.wait("assigned");
  await gateway.wait("forwarded");
  const second = join(dir, "second");
  issue(trust, second, "rover-2");
  const robin = launch(t, "dist/rover/index.js", "--file", second, "--name", "Robin");
  assert.equal((await robin.wait("assigned")).assetId, "A2");
  await gateway.wait("forwarded");
  const moved = new Promise(resolve => east.watchAsset("A1", resolve));
  first.child.stdin.write("step");
  assert.equal((await moved).reports[0].position.latitude, 35.00001);
  assert.deepEqual(east.picture().assets.map(a => a.name), ["Scout", "Robin"]);
});

test("A rejected declaration reaches its rover and leaves Scout driving", async t => {
  const { desk, dir, file, gateway, trust } = await field(t);
  const east = await desk("east");
  const scout = launch(t, "--import", "./test/drive.js", "dist/rover/index.js", "--file", file);
  await gateway.wait("forwarded");
  const visitor = join(dir, "visitor");
  issue(trust, visitor, "guest");
  const bad = launch(t, "test/visitor.js", visitor, "unknown");
  await refused(bad, /depth/);
  assert.equal((await gateway.wait("refused")).reason, bad.log.at(-1).reason);
  scout.child.stdin.write("step");
  await gateway.wait("forwarded");
  assert.equal((await east.trail("A1")).points.length, 2);
  assert.deepEqual(east.picture().assets.map(a => a.name), ["Scout"]);
});

test("A rover dropping before its declaration frees its connection for a new attempt", async t => {
  const { file, gateway } = await field(t);
  const dropped = launch(t, "test/visitor.js", file, "drop");
  assert.equal((await dropped.closed)[0], 0);
  assert.match((await gateway.wait("refused")).reason, /before.*declaration/);
  const rover = launch(t, "dist/rover/index.js", "--file", file);
  assert.equal((await rover.wait("assigned")).assetId, "A1");
});

test("Replacing a local ID's file allows only the new copy to join", async t => {
  const { file, gateway, dir, trust } = await field(t);
  const replacement = join(dir, "replacement");
  issue(trust, replacement, "rover-1");
  const current = launch(t, "dist/rover/index.js", "--file", replacement);
  await current.wait("assigned");
  await gateway.wait("forwarded");
  current.child.kill();
  await current.closed;
  const old = launch(t, "dist/rover/index.js", "--file", file);
  const result = await gateway.wait("refused", "forwarded");
  assert.match(result.reason, /verify rover/);
  assert.match((await old.wait("refused")).reason, /verify Gateway/);
});
