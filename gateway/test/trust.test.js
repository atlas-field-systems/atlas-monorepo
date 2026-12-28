import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { field, issue, launch, launchFrom } from "./fixture.js";

async function refused(rover, reason) {
  const [code] = await rover.closed;
  assert.equal(code, 1);
  assert.deepEqual(rover.log.map(row => row.event), ["refused"]);
  assert.match(rover.log[0].reason, reason);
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

test("Each end refuses a different issuer or a changed local ID before registration", async t => {
  const { desk, dir, file, gateway } = await field(t);
  const east = await desk("east");
  const foreign = join(dir, "foreign");
  issue(join(dir, "south"), foreign, "rover-1");
  const changed = join(dir, "changed");
  const original = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(changed, JSON.stringify({ ...original, localId: "another" }), { mode: 0o600 });
  for (const copy of [foreign, changed]) {
    const rover = launch(t, "dist/rover/index.js", "--file", copy);
    await refused(rover, /verify Gateway/);
    const rejection = await gateway.wait("refused");
    assert.match(rejection.reason, /verify rover/);
    const logs = JSON.stringify([rover.log, gateway.log]);
    const { localId, key } = JSON.parse(readFileSync(copy, "utf8"));
    assert.ok(!logs.includes(key) && !logs.includes(localId));
  }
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
