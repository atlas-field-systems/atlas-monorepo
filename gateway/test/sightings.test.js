import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import examples from "../../protocol/examples/observations.json" with { type: "json" };
import locations from "../../protocol/examples/locations.json" with { type: "json" };
import { saved } from "./saved.js";
import { launch } from "./fixture.js";
import { relay } from "./core-relay.js";

function surveyor(t, file) {
  const rover = launch(t, "--import", "./test/wire.js", "test/sensor.js", file);
  function send(report) {
    rover.child.stdin.write(JSON.stringify(report) + "\n");
  }
  return { ...rover, send };
}

test("Surveyor numbers new threads while older sightings wait at both ends", async t => {
  const { url, file, start, desk, asset } = await saved(t);
  const network = await relay(t, url);
  const north = await start({ url: network.url });
  const rover = surveyor(t, file);
  await rover.wait("work");
  rover.send({ reportId: "first", measurement: examples[0] });
  await north.wait("forwarded");
  network.stop();
  await north.wait("offline");
  rover.send({ reportId: "second", measurement: examples[1] });
  await rover.wait(r => r.frame?.received === 2);
  north.child.kill("SIGKILL");
  await north.closed;
  await rover.wait("looking");
  const expected = locations.map((location, i) => ({ ...examples[1], sourceId: "A1", location, thread: 13 + i }));
  for (const { thread, ...measurement } of expected) {
    rover.send({ reportId: "thread-" + thread, measurement });
    assert.deepEqual((await rover.wait("measured")).measurement, { ...measurement, thread });
  }
  const back = await start();
  await back.wait(r => r.event === "forwarded" && r.reportId === "thread-17");
  await asset(a => a.contact.status === "yes" && !a.catchingUp);
  for (const sighting of expected) {
    assert.deepEqual(desk.observation("A1", sighting.thread).measurement, sighting);
  }
  assert.deepEqual((await desk.sightings("A1", 12)).map(s => s.measurement),
    examples.map(e => ({ ...e, sourceId: "A1" })));
  if (process.env.ATLAS_EVIDENCE) {
    mkdirSync(process.env.ATLAS_EVIDENCE, { recursive: true });
    writeFileSync(join(process.env.ATLAS_EVIDENCE, "sightings.json"), JSON.stringify({
      earlier: await desk.sightings("A1", 12), current: desk.picture().observations,
    }, null, 2));
    console.log("Surveyor sent all five location forms. See sightings.json");
  }
  rover.child.kill();
  await asset(a => a.contact.status === "no");
  const next = surveyor(t, file);
  assert.equal((await next.wait("assigned")).lastThread, 17);
  next.send({ reportId: "last", measurement: { ...examples[0], thread: undefined } });
  assert.equal((await next.wait("measured")).measurement.thread, 18);
});

test("A rebooted Surveyor leaves room for a thread still on North's disk", async t => {
  const { url, file, start, desk, asset } = await saved(t);
  const network = await relay(t, url);
  const gateway = await start({ url: network.url });
  const first = surveyor(t, file);
  await first.wait("work");
  network.stop();
  await gateway.wait("offline");
  first.send({ reportId: "waiting", measurement: examples[0] });
  await first.wait(r => r.frame?.received === 1);
  first.child.kill();
  await first.closed;
  const next = surveyor(t, file);
  await next.wait("assigned");
  next.send({ reportId: "fresh", measurement: { ...examples[1], thread: undefined } });
  assert.equal((await next.wait("measured")).measurement.thread, 13);
  await next.wait(r => r.frame?.received === 1);
  network.resume();
  await gateway.wait(r => r.event === "forwarded" && r.reportId === "fresh");
  await asset(a => !a.catchingUp && a.contact.status === "yes");
  assert.equal(desk.observation("A1", 12).measurement.observedAt, examples[0].observedAt);
  assert.equal(desk.observation("A1", 13).measurement.observedAt, examples[1].observedAt);
});

test("The next Run starts with a new thread and discards the file still in transit", async t => {
  const { file, dir, start, desk, openDesk, data } = await saved(t);
  const path = join(dir, "old.bin");
  writeFileSync(path, randomBytes(512 * 1024));
  const gateway = await start();
  const rover = launch(t, "--import", "./test/wire.js", "test/sensor.js", file, path);
  await rover.wait("work");
  const send = report => rover.child.stdin.write(JSON.stringify(report) + "\n");
  send({ reportId: "before", measurement: examples[0] });
  await gateway.wait("forwarded");
  rover.child.stdin.write("hold\n");
  await rover.wait("holding");
  send({ reportId: "old-file", upload: { name: "old.bin" } });
  await rover.wait(r => r.frame?.more);
  const { run } = desk;
  await desk.request({ type: "endRun", requestId: "end", run });
  desk.close();
  const archive = join(data, "archives", run, run + ".jsonl");
  const old = readFileSync(archive);
  const fresh = await openDesk("next");
  const assigned = await rover.wait(r => r.frame?.run === fresh.run);
  await rover.wait("work");
  send({ reportId: "after", measurement: { ...examples[1], thread: undefined } });
  await gateway.wait(r => r.event === "forwarded" && r.reportId === "after");
  const sightings = await fresh.sightings(assigned.frame.assetId, 1);
  assert.deepEqual(sightings.map(s => s.measurement.observedAt), [examples[1].observedAt]);
  assert.ok(rover.log.some(r => r.event === "dropped" && r.reportId === "old-file"));
  assert.deepEqual(fresh.picture().objects ?? [], []);
  assert.deepEqual(readFileSync(archive), old);
});
