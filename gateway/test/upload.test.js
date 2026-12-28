import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { saved } from "./saved.js";
import { launch } from "./fixture.js";
import { relay } from "./core-relay.js";

test("A large file restarts after a link cut, without blocking Positions, and survives a Gateway kill", async t => {
  const { url, file, dir, instance, start, desk, asset } = await saved(t);
  const path = join(dir, "flight.bin");
  const bytes = randomBytes(8 * 1024 * 1024 + 1);
  writeFileSync(path, bytes);
  const network = await relay(t, url);
  const first = await start({ url: network.url });
  const rover = launch(t, "--import", "./test/slow-file.js", "--import", "./test/wire.js", "test/sensor.js", file, path);
  await rover.wait("work");
  const send = report => rover.child.stdin.write(JSON.stringify(report) + "\n");
  const upload = { name: "flight.bin", note: "Survey flight" };
  send({ reportId: "file", upload });
  await rover.wait("looking");
  await rover.wait("work");
  const begin = await rover.wait(r => r.frame?.more);
  for (const latitude of [35, 36]) {
    const measurement = { report: "position", measuredAt: new Date().toISOString(), position: { latitude, longitude: -81 } };
    send({ reportId: "p" + latitude, measurement });
    await asset(a => a.reports.some(r => r.position?.latitude === latitude));
    await first.wait(r => r.event === "forwarded" && r.reportId === "p" + latitude);
    await rover.wait(r => r.frame?.heartbeat);
  }
  network.stop();
  await first.wait("offline");
  const receipt = await rover.wait(r => r.frame?.received === 1);
  assert.ok(Date.parse(receipt.at) - Date.parse(begin.at) >= 2000);
  assert.ok(readdirSync(instance).some(n => statSync(join(instance, n)).size >= bytes.length));
  first.child.kill("SIGKILL");
  await first.closed;
  const back = await start();
  await back.wait(r => r.event === "uploaded" && r.reportId === "file");
  const object = desk.object("F1") ?? await new Promise(resolve => desk.watchObject("F1", resolve));
  assert.equal(object.attribution.createdBy, "A1");
  assert.equal(object.name, upload.name);
  assert.equal(object.note, upload.note);
  const received = await desk.download("F1");
  assert.ok(bytes.equals(received));
  if (process.env.ATLAS_EVIDENCE) {
    mkdirSync(process.env.ATLAS_EVIDENCE, { recursive: true });
    const digest = data => createHash("sha256").update(data).digest("hex");
    const evidence = {
      object, bytes: bytes.length, sent: digest(bytes), received: digest(received),
      begin, receipt, trail: await desk.trail("A1"),
    };
    writeFileSync(join(process.env.ATLAS_EVIDENCE, "file.json"), JSON.stringify(evidence, null, 2));
    console.log("Core credited Surveyor for the recovered file. Compare both hashes and the trail in file.json");
  }
  assert.deepEqual(readdirSync(instance), ["instance.json"]);
  assert.equal(desk.picture().objects.length, 1);
});

test("Positions pass a blocked Core upload and the interrupted upload retries after reconnect", async t => {
  const { url, file, dir, start, desk, asset } = await saved(t);
  const network = await relay(t, url);
  const gateway = await start({ url: network.url });
  const path = join(dir, "image.bin");
  const bytes = randomBytes(1024 * 1024);
  writeFileSync(path, bytes);
  const rover = launch(t, "--import", "./test/wire.js", "test/sensor.js", file, path);
  await rover.wait("work");
  const blocked = network.holdNextConnection();
  const send = report => rover.child.stdin.write(JSON.stringify(report) + "\n");
  send({ reportId: "blocked", upload: { name: "image.bin" } });
  const cut = await blocked;
  await rover.wait(r => r.frame?.received === 1);
  send({ reportId: "live", measurement: { report: "position", measuredAt: new Date().toISOString(),
    position: { latitude: 35, longitude: -81 } } });
  await asset(a => a.reports.length);
  assert.equal(desk.object("F1"), undefined);
  const interrupted = network.holdNextConnection();
  cut();
  await interrupted;
  network.stop();
  await gateway.wait("offline");
  network.resume();
  await gateway.wait("uploaded");
  assert.ok(bytes.equals(await desk.download("F1")));
});
