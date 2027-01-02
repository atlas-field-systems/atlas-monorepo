import { isDeepStrictEqual } from "node:util";
import test from "node:test";
import assert from "node:assert/strict";
import { capture } from "./capture.js";
import { fixture, openClient } from "./fixture.js";
import observations from "../../protocol/examples/observations.json" with { type: "json" };
import plugin from "../../protocol/examples/plugin.json" with { type: "json" };

test("One picture notice per snapshot or update includes new records and related changes", async (t) => {
  const frames = capture(t);
  const { url } = await fixture(t).start();
  const open = (identity) => openClient(t, url, identity);
  const desk = await open({ kind: "interface", name: "Desk", deviceId: "west" });
  const seen = [];
  const stop = desk.watchPicture(() => seen.push(desk.picture()));
  assert.deepEqual(seen, [desk.picture()]);
  const north = await open({ kind: "gateway", name: "North" });
  await open({ kind: "gateway", name: "South" });
  const asset = {
    name: "Scout",
    description: {
      type: "rover", commands: ["land"], reports: ["observation"], settings: [], limits: {},
    },
    availableCommands: [],
  };
  await north.request({ type: "register", requestId: "reg", asset });
  const assetId = "A1";
  await desk.request({ type: "command", requestId: "go", assetId, action: { command: "land" } });
  await north.request({
    type: "report", requestId: "see", reportId: "1", assetId,
    measurement: { ...observations[0], sourceId: assetId },
  });
  const target = { type: "Point", coordinates: [0, 0] };
  await desk.request({
    type: "createFeature", requestId: "pin",
    feature: { label: "Gate", colour: "blue", geometry: target },
  });
  await desk.upload({ requestId: "file", name: "a.txt" }, Uint8Array.of(1));
  await open({
    kind: "plugin", name: "Search", installationId: "search", pluginJobTypes: plugin.pluginJobTypes,
  });
  const job = { pluginId: "P1", jobType: "watch-entrance", target, options: {} };
  assert.equal((await desk.request({ type: "startJob", requestId: "job", ...job })).jobId, "J1");
  const messages = frames[0].filter(({ fromCore }) => fromCore?.records);
  assert.equal(seen.length, messages.length);
  for (const [i, { fromCore }] of messages.entries()) {
    for (const [key, records] of Object.entries(fromCore.records))
      for (const record of records) assert.ok(seen[i][key].some((r) => isDeepStrictEqual(r, record)));
  }
  const picture = seen.at(-1);
  const current = desk.current;
  assert.deepEqual(current.assets, picture.assets);
  assert.deepEqual(current.tasks, picture.tasks);
  assert.ok(Object.isFrozen(current.tasks));
  desk.picture().assets.pop();
  assert.equal(desk.picture().assets.length, 1);
  assert.deepEqual(picture.gateways.map((g) => g.name), ["North", "South"]);
  assert.deepEqual(picture.assets[0].wantedQueue, ["T1"]);
  for (const key of ["tasks", "observations", "features", "objects", "plugins", "jobs"])
    assert.equal(picture[key].length, 1, key);
  stop();
  await desk.request({ type: "cancelJob", requestId: "cancel", jobId: "J1" });
  assert.equal(desk.current.tasks, current.tasks);
  assert.equal(desk.current.assets, current.assets);
  assert.notEqual(desk.current.jobs, current.jobs);
  assert.equal(current.jobs[0].execution.cancelRequested, false);
  assert.equal(desk.current.jobs[0].execution.cancelRequested, true);
  assert.equal(seen.length, messages.length);
});
