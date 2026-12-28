import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import { field, launchFrom } from "./fixture.js";
import { untilGateway } from "./management.js";

test("The IP network goes up, down and up with a different address", { timeout: 10000 }, async t => {
  const ip = args => execFileSync("ip", args.split(" "));
  ip("link set lo up");
  const f = await field(t, { start: false });
  const desk = await f.desk("east");
  const gateway = launchFrom(t, undefined, "dist/cli/index.js", "start", "--name", "North",
    "--fieldlink", "ip", "--core", f.url, "--ca", join(f.data, "cert"), "--trust", f.trust);
  const state = async health => {
    const current = await untilGateway(desk, g => g.health === health);
    assert.equal(current.contact.status, "yes");
    assert.equal(current.fieldlink.type, "ip");
  };
  await gateway.wait("waiting");
  for (const address of ["10.9.0.1", "10.8.0.1"]) {
    await state("unhealthy");
    ip("link add v0 type dummy");
    ip("addr add " + address + "/24 dev v0");
    ip("link set v0 up");
    ip("route add default dev v0");
    await state("healthy");
    if (address === "10.9.0.1") ip("link del v0");
  }
  const rover = launchFrom(t, undefined, "dist/rover/index.js", "--file", f.file);
  assert.equal((await rover.wait("assigned")).assetId, "A1");
});
