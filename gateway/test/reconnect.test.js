import assert from "node:assert/strict";
import test from "node:test";
import { relay } from "./core-relay.js";
import { saved } from "./saved.js";

for (const mode of ["open", "normal"]) {
  for (const first of ["Gateway", "Core"]) {
    test(`When ${first} notices first, the ${mode} Run resumes with one delivery`, async t => {
      const { url, start, scout, asset, command, desk } = await saved(t, mode === "normal");
      const network = await relay(t, url);
      const gateway = await start({ url: network.url });
      const rover = scout();
      await gateway.wait("forwarded");
      network.interrupt(first);
      if (first === "Gateway") {
        await gateway.wait("offline");
        assert.equal(desk.asset("A1").contact.status, "yes");
      } else {
        await asset(a => a.contact.status === "no");
        assert.ok(!gateway.log.some(r => r.event === "offline"));
      }
      const id = await command();
      await gateway.wait("online");
      await asset(a => a.queue?.taskIds.includes(id));
      assert.equal(desk.picture().gateways.length, 1);
      assert.deepEqual(desk.gateway("G1").assetIds, ["A1"]);
      assert.equal(rover.log.filter(r => r.frame?.tasks?.some(t => t.id === id)).length, 1);
    });
  }
}

test("A quick restart waits for Core to retire the old connection", async t => {
  const { url, spawn, start, scout, asset, command, desk } = await saved(t);
  const network = await relay(t, url);
  const first = await start({ url: network.url });
  const rover = scout();
  await rover.wait("assigned");
  await first.wait("forwarded");
  network.interrupt("Gateway");
  first.child.kill("SIGKILL");
  await first.closed;
  const next = spawn();
  await rover.wait("looking");
  assert.equal(desk.asset("A1").contact.status, "yes");
  const id = await command();
  await next.wait("listening");
  rover.child.stdin.write("step");
  await asset(a => a.queue?.taskIds.includes(id));
  assert.equal(desk.picture().gateways.length, 1);
});
