import { mkdirSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import test from "node:test";
import { issue, launch } from "./fixture.js";
import { saved } from "./saved.js";
import { edit, request, untilGateway, outcomes, result } from "./management.js";

test("An Admin sees only operational settings and live IP diagnostics, and failed edits leave the value alone", async t => {
  const { start, desk, scout } = await saved(t, true);
  const gateway = await start();
  const initial = desk.gateway("G1");
  assert.equal(initial.health, "healthy");
  assert.equal(initial.fieldlink.type, "ip");
  assert.deepEqual(Object.keys(initial.settings), ["diagnosticInterval"]);
  assert.deepEqual(Object.keys(initial.fieldlink.settings), ["chunkSize"]);
  const interval = initial.settings.diagnosticInterval;
  const chunk = initial.fieldlink.settings.chunkSize;
  assert.deepEqual([interval.value, interval.unit, interval.requiresRestart], [5, "s", false]);
  assert.deepEqual([chunk.value, chunk.unit, chunk.requiresRestart], [64, "KiB", true]);
  assert.ok(interval.description && chunk.description);
  assert.equal(initial.fieldlink.diagnostics.connected.value, 0);
  assert.deepEqual(await edit(desk, "gateway", "diagnosticInterval", 1), { status: "succeeded", value: 1 });
  assert.deepEqual(await edit(desk, "fieldlink", "chunkSize", 16), { status: "succeeded", value: 16 });
  const failure = await edit(desk, "fieldlink", "chunkSize", 0);
  assert.equal(failure.status, "failed");
  assert.match(failure.reason, /KiB/);
  assert.equal(desk.gateway("G1").fieldlink.settings.chunkSize.value, 16);
  assert.equal((await edit(desk, "gateway", "diagnosticInterval", -1)).status, "failed");
  assert.equal(desk.gateway("G1").settings.diagnosticInterval.value, 1);
  await scout().wait("queue");
  await untilGateway(desk, g => g.fieldlink.diagnostics.connected.value === 1);
  gateway.child.kill();
  await gateway.closed;
  await untilGateway(desk, g => g.contact.status === "no");
  assert.equal((await request(desk, { type: "restart", target: "gateway" })).type, "refused");
});

test("Loss of the IP network changes health while Core stays connected", () => {
  execFileSync("unshare", ["-rn", process.execPath, "test/network.js"], { env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
});

test("Both restarts finish while Scout is off and preserve its queue until it returns", async t => {
  const f = await saved(t);
  const { desk } = f;
  const gateway = await f.startGateway();
  const rover = f.scout();
  await rover.wait("assigned");
  const id = await f.command();
  await f.asset(a => a.queue?.taskIds.includes(id));
  await edit(desk, "gateway", "diagnosticInterval", 3);
  await edit(desk, "fieldlink", "chunkSize", 8);
  const contact = [];
  desk.watchGateway("G1", g => contact.push(g.contact.status));
  for (const target of ["fieldlink", "gateway"]) {
    contact.length = 0;
    rover.child.kill("SIGSTOP");
    try {
      const { managementId } = await request(desk, { type: "restart", target });
      assert.ok(managementId);
      await gateway.wait("listening");
      assert.equal(contact.includes("no"), target === "gateway");
      assert.deepEqual(await result(desk, managementId), { status: "succeeded" });
      rover.child.kill("SIGCONT");
      const returned = await rover.wait(r => r.frame?.assetId);
      assert.equal(returned.frame.assetId, "A1");
      assert.equal(returned.frame.chunkSize, 8192);
      assert.deepEqual((await rover.wait("queue")).queue.taskIds, [id]);
      const current = desk.gateway("G1");
      assert.deepEqual(current.assetIds, ["A1"]);
      assert.equal(current.health, "healthy");
      assert.equal(current.settings.diagnosticInterval.value, 3);
      assert.equal(current.fieldlink.settings.chunkSize.value, 8);
      assert.equal(desk.asset("A1").contact.status, "yes");
    } finally {
      rover.child.kill("SIGCONT");
    }
  }
  rover.child.kill();
  gateway.child.kill();
  await gateway.closed;
  await f.startGateway();
  assert.equal(desk.gateway("G2").settings.diagnosticInterval.value, 5);
  assert.equal(desk.gateway("G2").fieldlink.settings.chunkSize.value, 64);
});

test("A setting the Gateway cannot save stays unchanged in the next diagnostics", async t => {
  const { start, desk, instance, scout } = await saved(t);
  await start();
  await edit(desk, "gateway", "diagnosticInterval", 1);
  const blocked = join(instance, "instance.json.tmp");
  mkdirSync(blocked);
  const failed = await edit(desk, "fieldlink", "chunkSize", 8);
  rmdirSync(blocked);
  assert.equal(failed.status, "failed");
  assert.match(failed.reason, /save/);
  await scout().wait("queue");
  const next = await untilGateway(desk, g => g.fieldlink.diagnostics.connected.value === 1);
  assert.equal(next.fieldlink.settings.chunkSize.value, 64);
});

test("IP uses the new file chunk size only after restarting, with both Assets back", async t => {
  const f = await saved(t);
  const gateway = await f.start();
  const data = join(f.dir, "payload");
  writeFileSync(data, Buffer.alloc(65537));
  const second = join(f.dir, "second");
  issue(f.trust, second, "second");
  const sensor = launch(t, "--import", "./test/wire.js", "test/sensor.js", second, data);
  await sensor.wait("work");
  const rover = launch(t, "dist/atlas-rover.mjs", "--file", f.file);
  await rover.wait("queue");
  const send = async name => {
    sensor.child.stdin.write(JSON.stringify({ reportId: name, upload: { name } }) + "\n");
    const first = await sensor.wait(r => r.frame?.more);
    await sensor.wait(r => r.frame?.received);
    await gateway.wait(r => r.event === "uploaded" && r.reportId === name);
    return first.frame.offset;
  };
  await edit(f.desk, "fieldlink", "chunkSize", 4);
  assert.equal(await send("before"), 65536);
  const { managementId } = await request(f.desk, { type: "restart", target: "fieldlink" });
  assert.deepEqual(await result(f.desk, managementId), { status: "succeeded" });
  await f.asset(a => a.contact.status === "yes", "A2");
  await sensor.wait("work");
  assert.deepEqual(f.desk.gateway("G1").assetIds, ["A1", "A2"]);
  assert.equal(await send("after"), 4096);
});

test("An idle Gateway can restart its link and itself before the first rover joins", async t => {
  const f = await saved(t);
  await f.startGateway();
  for (const target of ["fieldlink", "gateway"]) {
    const { managementId } = await request(f.desk, { type: "restart", target });
    assert.deepEqual(await result(f.desk, managementId), { status: "succeeded" });
  }
  assert.equal((await f.scout().wait("assigned")).assetId, "A1");
});

test("Overlapping restarts give each accepted request one answer", async t => {
  const f = await saved(t);
  await f.startGateway();
  for (const targets of [["fieldlink", "fieldlink"], ["fieldlink", "gateway"], ["gateway", "gateway"]]) {
    const replies = await Promise.all(targets.map(target => request(f.desk, { type: "restart", target })));
    for (const { managementId } of replies) {
      assert.deepEqual(await result(f.desk, managementId), { status: "succeeded" });
      assert.deepEqual(await outcomes(f.desk, managementId), [{ status: "relayed" }, { status: "succeeded" }]);
    }
  }
  assert.equal((await f.scout().wait("assigned")).assetId, "A1");
});
