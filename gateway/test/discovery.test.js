import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import { field, issue, launch } from "./fixture.js";

test("A rover started first keeps looking until its Gateway starts", async t => {
  const { file, startGateway } = await field(t, { start: false });
  const rover = launch(t, "--import", "./test/drive.js", "dist/atlas-rover.mjs", "--file", file);
  await rover.wait("looking");
  await startGateway();
  rover.child.stdin.write("step");
  assert.equal((await rover.wait("assigned")).assetId, "A1");
});

test("A rover skips South and joins North when both answer", async t => {
  const { desk, dir, file, startGateway } = await field(t, { start: false });
  const south = join(dir, "south");
  issue(south, join(dir, "south-rover"), "rover-1");
  await startGateway("South", south);
  const east = await desk("east");
  const rover = launch(t, "--import", "./test/drive.js", "dist/atlas-rover.mjs", "--file", file);
  assert.match((await rover.wait("refused")).reason, /verify Gateway/);
  assert.deepEqual(east.picture().assets, []);
  await startGateway();
  rover.child.stdin.write("step");
  const { assetId } = await rover.wait("assigned");
  assert.deepEqual(east.gateway("G1").assetIds, []);
  assert.deepEqual(east.gateway("G2").assetIds, [assetId]);
});

test("A Gateway can start before its first rover file is made", async t => {
  const { dir, file, startGateway } = await field(t, { start: false });
  const trust = join(dir, "empty");
  const gateway = await startGateway("Empty", trust);
  const stranger = launch(t, "dist/atlas-rover.mjs", "--file", file);
  await stranger.wait("refused");
  await gateway.wait("refused");
  const first = join(dir, "first");
  issue(trust, first, "first");
  const rover = launch(t, "dist/atlas-rover.mjs", "--file", first);
  assert.equal((await rover.wait("assigned")).assetId, "A1");
});

for (const scenario of ["without a router", "off the default route", "on a second network added after startup"]) {
  test("Scout discovers North " + scenario, () => {
    execFileSync("unshare", ["-rn", process.execPath, "test/multicast.js", scenario], {
      env: { ...process.env, NODE_TEST_CONTEXT: undefined },
      stdio: "inherit",
    });
  });
}
