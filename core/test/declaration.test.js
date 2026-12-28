import test from "node:test";
import assert from "node:assert/strict";
import { on, once } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { connect, ValidationError } from "@atlas-field-systems/client";
import { fixture } from "./fixture.js";

const scout = {
  name: "Éclaireur 🛰️\t北\n\r",
  description: {
    type: "rover",
    classification: { affiliation: "neutral", sidc: "10031000000000000000" },
    commands: ["takeoff", "land"],
    reports: ["position", "battery", "setting"],
    settings: ["pause"],
    limits: { maxAltitude: 0 },
  },
  availableCommands: ["takeoff"],
};

function entries(data, run) {
  return readFileSync(join(data, run + ".jsonl"), "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse);
}

test("Core names invalid declaration entries before assigning an ID and accepts a correction", async (t) => {
  const { start, data } = fixture(t);
  const { url } = await start();
  const wire = new WebSocket(url.replace("https", "wss"));
  t.after(() => wire.close());
  await once(wire, "open");
  const messages = on(wire, "message");
  const next = async () => JSON.parse((await messages.next()).value[0].data);
  async function exchange(input) {
    wire.send(JSON.stringify(input));
    return next();
  }
  const { run } = await exchange({ type: "connect", kind: "gateway", name: "North", version: 1 });
  for (const [key, value, entry] of [
    ["type", "boat", "boat"],
    ["commands", ["land", "dive"], "dive"],
    ["reports", ["position", "depth"], "depth"],
    ["settings", ["silent"], "silent"],
    ["limits", { maxDepth: 10 }, "maxDepth"],
    ["limits", { maxAltitude: "high" }, "maxAltitude"],
    ["classification", { affiliation: "ally" }, "ally"],
    ["classification", { sidc: "123" }, "sidc"],
    ["classification", { kind: "vehicle" }, "kind"],
  ]) {
    const asset = { ...scout, description: { ...scout.description, [key]: value } };
    const reply = await exchange({ type: "register", requestId: entry, asset });
    assert.equal(reply.type, "refused");
    assert.equal(reply.requestId, entry);
    assert.ok(reply.reason.includes(entry), reply.reason);
  }
  for (const name of ["a\0", "a\u0085", "a\ud800", "\udfff"]) {
    const reply = await exchange({
      type: "register",
      requestId: "text",
      asset: { ...scout, name },
    });
    assert.equal(reply.type, "refused");
    assert.match(reply.reason, /name/);
  }
  const update = await exchange({ type: "register", requestId: "北", asset: scout });
  assert.deepEqual(update.records.gateways[0].assetIds, ["A1"]);
  assert.equal(update.records.assets[0].name, scout.name);
  assert.deepEqual(await next(), {
    type: "accepted",
    requestId: "北",
    assetId: "A1",
    lastThread: 0,
  });
  const edit = await exchange({
    type: "availability",
    requestId: "edit",
    assetId: "A1",
    availableCommands: [],
    description: { ...scout.description, limits: {} },
  });
  assert.equal(edit.type, "refused");
  assert.match(edit.reason, /description/);
  assert.deepEqual(
    entries(data, run).map((e) => e.type),
    ["started", "connected", "registered"],
  );
});

test("Only the registering Gateway can refresh a rover's available Commands within fixed support", async (t) => {
  const { start, data } = fixture(t);
  const { url } = await start();
  const north = await connect(url, { kind: "gateway", name: "North" });
  const south = await connect(url, { kind: "gateway", name: "South" });
  const desk = await connect(url, { kind: "interface", name: "Desk", deviceId: "west" });
  for (const client of [north, south, desk]) t.after(client.close);
  const register = (requestId, asset) => north.request({ type: "register", requestId, asset });
  await assert.rejects(register("bad", { ...scout, name: "\ud800" }), ValidationError);
  await assert.rejects(
    register("unknown", { ...scout, description: { ...scout.description, reports: ["depth"] } }),
    (error) => error instanceof ValidationError && error.message.includes("depth"),
  );
  const unsupported = await register("bad", { ...scout, availableCommands: ["move-to"] });
  assert.equal(unsupported.type, "refused");
  assert.match(unsupported.reason, /move-to/);
  const second = {
    name: "Scout 2",
    description: { type: "rover", commands: [], reports: ["camera"], settings: [], limits: {} },
    availableCommands: [],
  };
  assert.deepEqual(await Promise.all([register("one", scout), register("two", second)]), [
    { type: "accepted", requestId: "one", assetId: "A1", lastThread: 0 },
    { type: "accepted", requestId: "two", assetId: "A2", lastThread: 0 },
  ]);
  const change = {
    type: "availability",
    requestId: "refresh",
    assetId: "A1",
    availableCommands: ["land"],
  };
  for (const [client, reason] of [
    [south, /not registered/],
    [desk, /Only a Gateway can send this request./],
  ]) {
    const reply = await client.request(change);
    assert.equal(reply.type, "refused");
    assert.match(reply.reason, reason);
  }
  const denied = await north.request({ ...change, availableCommands: ["return-home"] });
  assert.equal(denied.type, "refused");
  assert.match(denied.reason, /return-home/);
  await assert.rejects(
    north.request({ ...change, description: second.description }),
    ValidationError,
  );
  const observed = [south, desk].map(
    (client) => new Promise((resolve) => client.watchAsset("A1", resolve)),
  );
  assert.deepEqual(await north.request(change), { type: "accepted", requestId: "refresh" });
  const fresh = await connect(url, { kind: "interface", name: "Late", deviceId: "east" });
  t.after(fresh.close);
  for (const asset of [...(await Promise.all(observed)), fresh.asset("A1")]) {
    assert.deepEqual(asset.description, scout.description);
    assert.deepEqual(asset.availability, ["land"]);
  }
  assert.deepEqual(fresh.asset("A2").description, second.description);
  assert.deepEqual(fresh.asset("A2").availability, []);
  const changes = entries(data, north.run).filter(
    (e) => e.type !== "connected" && e.type !== "started",
  );
  assert.deepEqual(
    changes.map((e) => e.type),
    ["registered", "registered", "availability"],
  );
  assert.deepEqual(changes[0].asset.availability, ["takeoff"]);
  assert.deepEqual(changes[2], {
    type: "availability",
    source: "A1",
    actor: north.session,
    availableCommands: ["land"],
    receivedAt: "2026-12-25T10:00:07.000Z",
  });
});
