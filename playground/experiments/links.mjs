// Design experiment only. Run from the repository root, in a disposable network.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync, readdirSync, readlinkSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { saved } from "../../gateway/test/saved.js";
import { launchFrom, issue } from "../../gateway/test/fixture.js";
import { relay } from "../../gateway/test/core-relay.js";

const run = (program, ...args) => execFileSync(program, args, { encoding: "utf8" }).trim();
if (!process.env.ATLAS_PROBE_PARENT_NET) {
  runIsolated();
} else {
  assert.notEqual(process.env.ATLAS_PROBE_PARENT_NET, readlinkSync("/proc/self/ns/net"));
  process.chdir("gateway");
  run("ip", "link", "set", "lo", "up");
  test("Trace both connections separately in a private network", experiment);
}

function runIsolated() {
  execFileSync(
    "unshare",
    ["--map-root-user", "--net", process.execPath, "--test", "--test-timeout=60000", import.meta.filename],
    {
      stdio: "inherit",
      env: { ...process.env, ATLAS_PROBE_PARENT_NET: readlinkSync("/proc/self/ns/net") },
    },
  );
}

async function experiment(t) {
  const f = await saved(t);
  const cable = await relay(t, f.url);
  const gateway = await f.start({ url: cable.url });
  const fieldPort = run("ss", "-ltnpH")
    .split("\n")
    .find((line) => line.includes("pid=" + gateway.child.pid + ","))
    .split(/\s+/)[3]
    .split(":")
    .at(-1);
  const ports = [fieldPort, new URL(cable.url).port];
  const tc = (command) => run("tc", ...command.split(" "));
  tc("qdisc add dev lo root handle 1: prio bands 5 priomap " + Array(16).fill(0).join(" "));
  // First match the two destinations, then their replies.
  for (const [index, port] of [...ports, ...ports].entries()) {
    tc(
      "filter add dev lo protocol ip parent 1: prio " +
        (index + 1) +
        " flower ip_proto tcp " +
        (index < 2 ? "dst" : "src") +
        "_port " +
        port +
        " classid 1:" +
        (index + 2),
    );
  }
  const shape = (index, profile) => {
    const leaf = "dev lo parent 1:" + (index + 2);
    tc(
      profile ? "qdisc add " + leaf + " handle " + (index + 2) + "0: netem " + profile : "qdisc del " + leaf,
    );
  };
  const stats = (index) => {
    const { bytes, packets, drops } = JSON.parse(tc("-j -s qdisc show dev lo")).find(
      (q) => q.handle === index + 2 + "0:",
    );
    return { bytes, packets, drops };
  };
  const file = f.dir + "/data.bin";
  const payload = Buffer.alloc(48 * 1024, 17);
  writeFileSync(file, payload);
  async function device(path, address = "127.0.0.1") {
    const p = launchFrom(t, address, "--import", "./test/wire.js", "test/sensor.js", path, file);
    await p.wait("work");
    return { sensor: p, send: (report) => p.child.stdin.write(JSON.stringify(report) + "\n") };
  }
  const { sensor, send } = await device(f.file);
  let n = 0;
  async function fix(hold = 0) {
    const id = "p" + ++n;
    const start = Date.now();
    const measurement = {
      report: "position",
      measuredAt: new Date(start).toISOString(),
      position: { latitude: 35, longitude: -81 + n / 1000 },
    };
    if (hold) await sleep(hold);
    send({ reportId: id, measurement });
    await f.asset((a) => a.reports.some((m) => m.position?.longitude === measurement.position.longitude));
    const end = Date.now();
    const wire = gateway.log.find((e) => e.frame?.reportId === id);
    assert.deepEqual(wire.frame.measurement, measurement);
    return [Date.parse(wire.at) - start, end - start];
  }
  for (const [name, i, profile] of [
    ["baseline"],
    ["delay before send"],
    ["Fieldlink", 0, "delay 100ms"],
    ["Gateway to Core", 1, "delay 100ms"],
    ["Fieldlink jitter", 0, "delay 100ms 25ms"],
  ]) {
    if (profile) shape(i, profile);
    const pairs = [];
    for (let j = 0; j < 9; j++) pairs.push(await fix(name === "delay before send" ? 100 : 0));
    const median = [0, 1].map((k) => pairs.map((row) => row[k]).sort((a, b) => a - b)[4]);
    console.log(
      JSON.stringify({ name, msToGatewayAndObserver: pairs, median, network: profile && stats(i) }),
    );
    if (profile) shape(i, null);
  }
  for (const i of [0, 1]) {
    const start = Date.now();
    shape(i, "loss 100%");
    await f.asset((a) => a.contact.status === "no");
    const detected = Date.now() - start;
    const pending = fix();
    const id = "p" + n;
    await sleep(350);
    const atGateway = gateway.log.some((e) => e.frame?.reportId === id);
    const onDisk = readdirSync(f.instance).filter((s) => s.startsWith("report-")).length;
    const network = stats(i);
    const gwContact = f.desk.gateway("G1").contact;
    const before = (await f.desk.trail("A1")).points.length;
    shape(i, null);
    const [, observed] = await pending;
    await f.asset((a) => a.contact.status === "yes" && !a.catchingUp);
    const after = (await f.desk.trail("A1")).points.length;
    console.log(
      JSON.stringify({
        cut: i ? "Gateway to Core" : "Fieldlink",
        id,
        detected,
        atGateway,
        onDisk,
        gwContact,
        network,
        before,
        after,
        msToObserver: observed,
      }),
    );
    assert.equal(atGateway, !!i);
    assert.equal(onDisk > 0, !!i);
    assert.equal(after, before + 1);
  }
  const sentBefore = n;
  shape(0, "loss 5% seed 57");
  const times = [];
  for (let j = 0; j < 100; j++) times.push((await fix())[1]);
  const counters = stats(0);
  shape(0, null);
  const received = (await f.desk.trail("A1")).points.filter(
    (p) => p.measurement.position.longitude > -81 + sentBefore / 1000,
  );
  console.log(
    JSON.stringify({ loss: "5%", counters, positions: received.length, slowestMs: Math.max(...times) }),
  );
  assert.equal(received.length, 100);

  // One delay in the command direction at a time. Sensor supports Pause.
  let value = false;
  for (const [index, path] of [
    [null, "baseline"],
    [2, "North to Asset"],
    [3, "Core to North"],
  ]) {
    if (index !== null) shape(index, "delay 100ms");
    const times = [];
    for (let j = 0; j < 5; j++) {
      value = !value;
      const start = Date.now();
      const response = await f.desk.request({
        type: "setting",
        requestId: crypto.randomUUID(),
        assetId: "A1",
        setting: { setting: "pause", value },
      });
      assert.equal(response.type, "accepted");
      const accepted = Date.now() - start;
      await sensor.wait((e) => e.event === "work" && e.work.requestedSettings.pause === value);
      times.push([accepted, Date.now() - start]);
    }
    console.log(JSON.stringify({ path, msToAcceptanceAndAsset: times }));
    if (index !== null) shape(index, null);
  }
  issue(f.trust, f.dir + "/other", "rover-2");
  const address = "127.0.0.2";
  run("ip", "addr", "add", address + "/32", "dev", "lo");
  // Discovery must reply from the address where North accepts the TLS connection.
  run("ip", "route", "replace", "local", address + "/32", "dev", "lo", "src", "127.0.0.1", "table", "local");
  const { send: other } = await device(f.dir + "/other", address);
  let count = 0;
  for (const mbps of [0, 1, 2]) {
    if (mbps) shape(0, "rate " + mbps + "mbit");
    const start = performance.now();
    for (const emit of [send, other]) {
      const reportId = "upload" + ++count;
      emit({ reportId, upload: { name: reportId + ".bin" } });
    }
    await gateway.wait((r) => r.event === "uploaded");
    await gateway.wait((r) => r.event === "uploaded");
    const ms = Math.round(performance.now() - start);
    const network = mbps && stats(0);
    if (mbps) shape(0, null);
    for (const id of [count - 1, count]) assert.ok(payload.equals(await f.desk.download("F" + id)));
    console.log(JSON.stringify({ mbps, ms, payloadBytes: payload.length * 2, network }));
  }

  // A private address follows one Asset even when it reconnects on a new port.
  tc("filter del dev lo protocol ip parent 1: prio 1");
  for (const side of ["src", "dst"]) {
    tc("filter add dev lo protocol ip parent 1: prio 1 flower " + side + "_ip " + address + " classid 1:2");
  }
  shape(0, "loss 100%");
  await f.asset((a) => a.contact.status === "no", "A2");
  const point = { latitude: 36, longitude: -82 };
  other({
    reportId: "isolated",
    measurement: { report: "position", position: point, measuredAt: new Date().toISOString() },
  });
  await fix();
  assert.equal(f.desk.asset("A1").contact.status, "yes");
  assert.equal(f.desk.asset("A2").reports.length, 0);
  console.log(JSON.stringify({ isolated: "A2", unaffected: "A1", network: stats(0) }));
  shape(0, null);
  await f.asset(
    (a) => a.contact.status === "yes" && a.reports.some((m) => m.position?.latitude === 36),
    "A2",
  );
  console.log("The isolated Asset rejoined with its buffered fix.");
}
