import { connect, ValidationError } from "@atlas-field-systems/client";
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { fixture } from "./fixture.js";
test("Core identifies incompatible versions and closes before registering a device", async (t) => {
  const { url } = await fixture(t).start();
  assert.match(url, /^https:\/\/127\.0\.0\.1:/);
  for (const identity of [
    { kind: "interface", deviceId: "desk" },
    { kind: "plugin", installationId: "local" },
  ])
    for (const version of [0, 2, 1.5, "1"]) {
      const socket = new WebSocket(url.replace("https", "wss"));
      await once(socket, "open");
      const closed = once(socket, "close");
      socket.send(
        JSON.stringify({
          type: "connect",
          ...identity,
          name: "Desk",
          version,
        }),
      );
      const [event] = await once(socket, "message");
      assert.deepEqual(JSON.parse(event.data), { type: "versionMismatch", version: 1 });
      await closed;
    }
});

test("A malformed measurement gets a matched refusal on a usable connection", async (t) => {
  const { url } = await fixture(t).start();
  const socket = new WebSocket(url.replace("https", "wss"));
  await once(socket, "open");
  async function exchange(input) {
    socket.send(JSON.stringify(input));
    const [event] = await once(socket, "message");
    return JSON.parse(event.data);
  }
  await exchange({ type: "connect", kind: "gateway", name: "North", version: 1 });
  const request = {
    type: "report",
    assetId: "A1",
    reportId: "fix",
    requestId: "bad",
    measurement: {
      report: "position",
      measuredAt: "2026-02-30T00:00:00.000Z",
      position: { latitude: 0, longitude: 0 },
    },
  };
  const reply = await exchange(request);
  assert.equal(reply.type, "refused");
  assert.equal(reply.requestId, "bad");
  assert.match(reply.reason, /measuredAt.*date-time/);
  const battery = await exchange({
    ...request,
    requestId: "battery",
    measurement: { report: "battery", percentage: 101, measuredAt: "2026-12-25T10:00:03.000Z" },
  });
  assert.equal(battery.type, "refused");
  assert.equal(battery.requestId, "battery");
  assert.match(battery.reason, /percentage/);
  const update = await exchange({
    type: "register",
    requestId: "ok",
    asset: {
      name: "Scout",
      description: { type: "rover", commands: [], reports: ["position"], settings: [], limits: {} },
      availableCommands: [],
    },
  });
  assert.equal(update.records.assets[0].id, "A1");
  socket.close();
});

test("Invalid values under escaped Gateway names get matched refusals", async (t) => {
  const { url } = await fixture(t).start();
  const client = await connect(url, { kind: "gateway", name: "North" });
  t.after(client.close);
  const socket = new WebSocket(url.replace("https", "wss"));
  t.after(() => socket.close());
  await once(socket, "open");
  async function exchange(input) {
    socket.send(JSON.stringify(input));
    return JSON.parse((await once(socket, "message"))[0].data);
  }
  await exchange({ type: "connect", kind: "gateway", name: "South", version: 1 });
  for (const name of ["radio/tx", "gain~1"]) {
    for (const setting of [true, false]) {
      const fieldlink = { type: "ip", diagnostics: {}, settings: {} };
      const details = { health: "ok", settings: {}, fieldlink };
      const field = { description: "Power", value: null };
      if (setting) details.settings[name] = { ...field, requiresRestart: false };
      else fieldlink.diagnostics[name] = field;
      const input = { type: "gatewayDetails", requestId: "bad", details };
      await assert.rejects(client.request(input), ValidationError);
      const reply = await exchange(input);
      assert.equal(reply.type, "refused");
      assert.equal(reply.requestId, "bad");
      assert.ok(reply.reason.includes(name + ".value"), reply.reason);
    }
  }
  const update = await exchange({
    type: "register",
    requestId: "next",
    asset: {
      name: "Scout",
      availableCommands: [],
      description: { type: "rover", commands: [], reports: [], settings: [], limits: {} },
    },
  });
  assert.equal(update.records.assets[0].id, "A1");
});
