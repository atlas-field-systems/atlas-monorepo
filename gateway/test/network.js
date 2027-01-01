import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { connect } from "node:net";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import { field, launchFrom } from "./fixture.js";
import { request, result, untilGateway } from "./management.js";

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
  const rover = launchFrom(t, undefined, "dist/atlas-rover.mjs", "--file", f.file);
  assert.equal((await rover.wait("assigned")).assetId, "A1");
});

test("A foreground restart closes a rover still negotiating TLS", { timeout: 5000 }, async t => {
  const { desk, file, gateway } = await field(t);
  const east = await desk("east");
  const udp = createSocket("udp4");
  udp.bind(0, "127.0.0.1");
  await once(udp, "listening");
  udp.setMulticastInterface("127.0.0.1");
  udp.send("Atlas IP Fieldlink", 42310, "239.255.42.31");
  const [port, peer] = await once(udp, "message");
  udp.close();
  const raw = connect(Number(port), peer.address);
  t.after(() => raw.destroy());
  const closed = once(raw, "close");
  await once(raw, "connect");

  // A later rover completes its handshake while the first connection is still open.
  const scout = launchFrom(t, "127.0.0.1", "dist/atlas-rover.mjs", "--file", file);
  await gateway.wait("forwarded");
  const { managementId } = await request(east, { type: "restart", target: "gateway" });
  assert.deepEqual(await result(east, managementId), { status: "succeeded" });
  await closed;
  await scout.wait("assigned");
  await scout.wait("queue");
  await scout.wait("queue");
  assert.deepEqual(east.gateway("G1").assetIds, ["A1"]);
});
