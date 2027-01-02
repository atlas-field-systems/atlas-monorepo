import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { readlinkSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import test, { type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { clear, type Link } from "../model.ts";
import { Network } from "@atlas-field-systems/simulation/field";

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
    assert.ok(cut && live);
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
    assert.ok(restored);
    assert.equal(restored.up.dropped, 1);
    assert.equal(restored.down.dropped, 0);
    assert.ok(restored.intervalMs >= 95 && restored.down.bytesPerSecond > 0);
    assert.deepEqual(reports, ["independent"]);
    assert.deepEqual(network.sample()[0]?.down, { bytesPerSecond: 0, dropped: 0 });

    async function duration(rateKbps: number) {
      network.profile({ link, up: { ...clear, rateKbps }, down: clear });
      const start = performance.now();
      scout.send(Buffer.alloc(6000), 42310, local);
      await once(north, "message");
      return performance.now() - start;
    }
    const limited = await duration(160);
    // 6,000 bytes at 160 kbit/s take 300 ms plus framing and scheduling.
    assert.ok(limited >= 295 && limited < 360, "Fieldlink delivery took " + limited + " ms");
    assert.ok(await duration(0) < 200);
  });

  test("A sample counts bytes sent before a cut and packets dropped during it", async t => {
    const link: Link = { kind: "field", rover: "meter" };
    const asset = await udp(t, network.rover(link.rover));
    const gateway = await udp(t, local);
    const payload = Buffer.alloc(1000);
    asset.send(payload, gateway.address().port, local);
    await once(gateway, "message");
    network.cut(link, true);
    await new Promise<void>(resolve => asset.send(payload, gateway.address().port, local, () => resolve()));

    const { up, down, intervalMs } = network.sample().at(-1)!;
    // Loopback adds 14 bytes of framing, 20 for IPv4 and 8 for UDP.
    assert.equal(up.bytesPerSecond, Math.round((payload.length + 42) * 1000 / intervalMs));
    assert.equal(up.dropped, 1);
    assert.deepEqual(down, { bytesPerSecond: 0, dropped: 0 });
    assert.deepEqual(network.sample().at(-1)!.up, { bytesPerSecond: 0, dropped: 0 });
  });

  test("Bidirectional loss and jitter match independent packet samples", async t => {
    const link: Link = { kind: "field", rover: "probe" };
    const address = network.rover(link.rover);
    const asset = await udp(t, address);
    const gateway = await udp(t, local);
    const up = { ...clear, delayMs: 60, jitterMs: 30, lossPercent: 25 };
    const down = { ...clear, delayMs: 110, jitterMs: 15, lossPercent: 10 };
    network.profile({ link, up, down });
    const count = 1200;
    const sent: number[] = [];
    const samples = { up: [] as number[], down: [] as number[] };
    gateway.on("message", packet => samples.up.push(performance.now() - sent[packet.readUInt32BE()]!));
    asset.on("message", packet => samples.down.push(performance.now() - sent[packet.readUInt32BE()]!));
    for (let i = 0; i < count; i++) {
      const packet = Buffer.alloc(4);
      packet.writeUInt32BE(i);
      sent.push(performance.now());
      asset.send(packet, gateway.address().port, local);
      gateway.send(packet, asset.address().port, address);
      await sleep(2);
    }
    await sleep(down.delayMs + down.jitterMs + 100);
    const counters = network.sample().find(m => m.link.kind === "field" && m.link.rover === link.rover)!;
    for (const direction of ["up", "down"] as const) {
      const { delayMs, jitterMs, lossPercent } = direction === "up" ? up : down;
      const times = samples[direction].sort((a, b) => a - b);
      const q = (fraction: number) => times[Math.floor(times.length * fraction)]!;
      const dropped = count - times.length;
      t.diagnostic(direction + " dropped " + dropped + "/" + count +
        ", p10/50/90 ms " + [q(.1), q(.5), q(.9)].map(Math.round).join("/"));
      assert.equal(counters[direction].dropped, dropped);
      const p = lossPercent / 100;
      // Five standard deviations of the binomial count allow ordinary run-to-run variation.
      assert.ok(Math.abs(dropped - count * p) < 5 * Math.sqrt(count * p * (1 - p)));
      // Uniform netem jitter spans ±jitterMs. The middle 80% should span 1.6 times that setting.
      assert.ok(Math.abs(q(.5) - delayMs) < 6);
      assert.ok(Math.abs(q(.9) - q(.1) - 1.6 * jitterMs) < 0.35 * jitterMs);
    }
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

    const uploading = performance.now();
    a.client.write(Buffer.alloc(6000));
    b.client.write(Buffer.alloc(6000));
    await Promise.all([once(a.server, "data"), once(b.server, "data")]);
    const elapsed = performance.now() - uploading;
    // Both 6,000-byte writes share one 160 kbit/s link.
    assert.ok(elapsed >= 590 && elapsed < 720, "Shared DataLink delivery took " + elapsed + " ms");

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

  test("DataLink delay and jitter follow the configured direction on a live TCP stream", async t => {
    const link: Link = { kind: "uplink", gateway: "timing" };
    const relay = await listener(t);
    network.gateway(link.gateway, relay.port);
    const { client, server } = await relay.pair();
    client.setNoDelay(true);
    server.setNoDelay(true);
    const up = { ...clear, delayMs: 18, jitterMs: 8 };
    const down = { ...clear, delayMs: 35, jitterMs: 14 };
    network.profile({ link, up, down });
    // One message in flight keeps TCP reordering and head-of-line waits out of the measurement.
    const samples = { up: [] as number[], down: [] as number[] };
    async function send(from: Socket, to: Socket) {
      const start = performance.now();
      from.write("x");
      await once(to, "data");
      return performance.now() - start;
    }
    for (let i = 0; i < 100; i++) {
      samples.up.push(await send(client, server));
      samples.down.push(await send(server, client));
    }
    for (const direction of ["up", "down"] as const) {
      const { delayMs, jitterMs } = direction === "up" ? up : down;
      const times = samples[direction].sort((a, b) => a - b);
      const p10 = times[10]!, p50 = times[50]!, p90 = times[90]!;
      t.diagnostic(direction + " TCP p10/50/90 ms " + [p10, p50, p90].map(Math.round).join("/"));
      assert.ok(Math.abs(p50 - delayMs) < jitterMs / 2);
      assert.ok(p90 - p10 > jitterMs && p90 - p10 < 2.2 * jitterMs);
    }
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
