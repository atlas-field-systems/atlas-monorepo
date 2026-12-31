import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { readlinkSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import test, { type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { clear, type Link } from "../model.ts";
import { Network } from "../network.ts";

const local = "127.0.0.1";
const namespace = readlinkSync("/proc/self/ns/net");
const parent = process.env.ATLAS_NETWORK_TEST_PARENT;

if (!parent) {
  test("Exercise live links on private loopback", () => {
    execFileSync("unshare", ["--map-root-user", "--net", process.execPath, import.meta.filename], {
      stdio: "inherit",
      env: { ...process.env, ATLAS_NETWORK_TEST_PARENT: namespace, NODE_TEST_CONTEXT: undefined },
      timeout: 20000,
    });
  });
} else {
  assert.notEqual(namespace, parent);
  assert.throws(() => new Network(namespace), /private network namespace/);
  execFileSync("ip", ["link", "set", "lo", "up"]);
  const network = new Network(parent);

  test("A delayed rover leaves a second rover free to report. Cuts override live edits until restore.", async t => {
    const link: Link = { kind: "field", rover: "scout" };
    const address = network.rover("scout");
    const scout = await udp(t, address);
    const north = await udp(t, "0.0.0.0", 42310);
    network.profile({ link, up: { ...clear, delayMs: 300, jitterMs: 10 }, down: clear });
    const mule = await udp(t, network.rover("mule"));
    assert.equal(network.rover("scout"), address);
    const reports: string[] = [];
    north.on("message", data => reports.push(data.toString()));
    scout.send("delayed", 42310, local);
    mule.send("independent", 42310, local);
    await once(north, "message");
    assert.deepEqual(reports, ["independent"]);

    network.cut(link, true);
    network.profile({ link, up: { ...clear, lossPercent: 100 }, down: { ...clear, delayMs: 100 } });
    scout.send("cut", 42310, local);
    north.send("cut", scout.address().port, address);
    await sleep(350);
    assert.deepEqual(reports, ["independent"]);
    const [cut, live] = network.sample();
    assert.deepEqual(cut.link, link);
    assert.deepEqual(cut.up, { bytesPerSecond: 0, dropped: 1 });
    assert.deepEqual(cut.down, { bytesPerSecond: 0, dropped: 1 });
    assert.ok(live.up.bytesPerSecond > 0);
    assert.equal(live.up.dropped, 0);

    network.cut(link, false);
    scout.send("lost", 42310, local);
    const start = performance.now();
    north.send("restored", scout.address().port, address);
    const [reply, peer] = await once(scout, "message");
    assert.ok(performance.now() - start >= 95);
    assert.equal(reply.toString(), "restored");
    assert.equal(peer.address, local);
    const [restored] = network.sample();
    assert.equal(restored.up.dropped, 1);
    assert.equal(restored.down.dropped, 0);
    assert.ok(restored.intervalMs >= 95 && restored.down.bytesPerSecond > 0);
    assert.deepEqual(reports, ["independent"]);
    assert.deepEqual(network.sample()[0].down, { bytesPerSecond: 0, dropped: 0 });

    async function duration(rateKbps: number) {
      network.profile({ link, up: { ...clear, rateKbps }, down: clear });
      const start = performance.now();
      scout.send(Buffer.alloc(6000), 42310, local);
      await once(north, "message");
      return performance.now() - start;
    }
    // 48 kilobits at 160 kbit/s takes at least 300 ms.
    assert.ok(await duration(160) >= 295);
    assert.ok(await duration(0) < 200);
  });

  test("One relay shapes both TCP streams while a second Gateway and the observer stay live", async t => {
    const link: Link = { kind: "uplink", gateway: "north" };
    const north = await listener(t);
    network.gateway("north", north.port);
    const a = await north.pair();
    const b = await north.pair();
    network.profile({ link, up: { ...clear, rateKbps: 160 }, down: { ...clear, delayMs: 150 } });
    const south = await listener(t);
    network.gateway("south", south.port);
    const other = await south.pair();
    const core = await listener(t);
    const observer = await core.pair();
    const start = performance.now();
    a.server.write("command");
    await once(a.client, "data");
    assert.ok(performance.now() - start >= 145);

    // Both 48-kilobit uploads share the same 160 kbit/s uplink.
    const uploading = performance.now();
    a.client.write(Buffer.alloc(6000));
    b.client.write(Buffer.alloc(6000));
    await Promise.all([once(a.server, "data"), once(b.server, "data")]);
    assert.ok(performance.now() - uploading >= 590);

    network.sample();
    network.cut(link, true);
    a.client.write("one");
    b.client.write("two");
    b.server.write("reply");
    for (const { client, server } of [other, observer]) {
      client.write("live");
      assert.equal((await once(server, "data"))[0].toString(), "live");
    }
    const measured = network.sample().find(m => m.link.kind === "uplink" && m.link.gateway === "north")!;
    assert.ok(measured.up.dropped >= 2 && measured.down.dropped >= 1);
    network.cut(link, false);
    const delivered = await Promise.all([once(a.server, "data"), once(b.server, "data"), once(b.client, "data")]);
    assert.deepEqual(delivered.map(([data]) => data.toString()), ["one", "two", "reply"]);
  });

  test("Disconnect closes just Scout's TCP stream and pauses its discovery until reconnect", async t => {
    const gateway = await listener(t);
    const scout = await gateway.pair(network.rover("scout"));
    const mule = await gateway.pair(network.rover("mule"));
    const north = await udp(t, local, 42310);
    const discovery = await udp(t, network.rover("scout"));
    const reset = once(scout.server, "error");
    const aborted = once(scout.client, "error");
    network.disconnect("scout", true);
    assert.equal((await reset)[0].code, "ECONNRESET");
    assert.equal((await aborted)[0].code, "ECONNABORTED");
    const next = once(north, "message");
    discovery.send("blocked", 42310, local);
    mule.client.write("live");
    await once(mule.server, "data");
    network.disconnect("scout", false);
    discovery.send("resumed", 42310, local);
    assert.equal((await next)[0].toString(), "resumed");
  });
}

async function udp(t: TestContext, address: string, port = 0) {
  const socket = createSocket("udp4");
  t.after(() => { socket.close(); });
  socket.bind(port, address);
  await once(socket, "listening");
  return socket;
}

async function listener(t: TestContext) {
  const listener = createServer().listen(0, local);
  await once(listener, "listening");
  const port = (listener.address() as AddressInfo).port;
  t.after(() => { listener.close(); });
  async function pair(localAddress = local) {
    const client = connect({ host: local, port, localAddress });
    const [server] = await once(listener, "connection") as [Socket];
    t.after(() => { client.destroy(); server.destroy(); });
    return { client, server };
  }
  return { port, pair };
}
