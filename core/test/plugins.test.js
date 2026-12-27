import observations from "../../protocol/examples/observations.json" with { type: "json" };
import { capture } from "./capture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { connect, login, AuthenticationError } from "@atlas-field-systems/client";
import { fixture } from "./fixture.js";

const request = (client, type, fields = {}) => client.request({ type, requestId: type, ...fields });
async function accept(client, type, fields) {
  const reply = await request(client, type, fields);
  assert.equal(reply.type, "accepted", reply.reason);
  return reply;
}
async function setup(t, mode) {
  const f = fixture(t);
  const initialAdmin = { username: "manager", password: "private" };
  let core = await f.start(true, { mode, initialAdmin });
  async function attach(identity) {
    const c = await connect(core.url, identity);
    t.after(c.close);
    return c;
  }
  async function desk() {
    return attach({
      kind: "interface",
      name: "Control",
      ...(mode === "normal"
        ? { token: await login(core.url, "manager", "private") }
        : { deviceId: "private-desk" }),
    });
  }
  const admin = await desk();
  async function identity(label, kind = "plugin", owner = admin) {
    const { key, metadata } =
      mode === "normal" ? await accept(owner, "createKey", { kind, label }) : {};
    return {
      metadata,
      identity: {
        kind,
        name: "Search",
        ...(key ? { key } : kind === "plugin" ? { installationId: label } : {}),
      },
    };
  }
  const entries = () =>
    readFileSync(join(f.data, admin.run + ".jsonl"), "utf8")
      .trim()
      .split("\n")
      .map(JSON.parse);
  return {
    admin,
    desk,
    attach,
    identity,
    entries,
    async loginAs(username) {
      return attach({
        kind: "interface",
        name: "Pilot",
        token: await login(core.url, username, "private"),
      });
    },
    async restart() {
      core = await f.restart({ mode, port: Number(new URL(core.url).port) });
    },
  };
}

for (const mode of ["open", "normal"]) {
  test(mode + " registrations follow the installation or key across restarts", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const frames = capture(t);
    const { admin, attach, identity, restart, entries } = await setup(t, mode);
    const first = await identity("installation-one");
    const second = await identity("installation-two");
    const a = await attach(first.identity);
    const changed = Promise.withResolvers();
    a.watchPlugin("P2", changed.resolve);
    const b = await attach(second.identity);
    assert.equal(a.session.id, "P1");
    assert.equal(b.session.id, "P2");
    assert.equal((await changed.promise).contact.status, "yes");
    assert.equal(a.lastThread, 0);
    assert.deepEqual(
      b.picture().plugins.map((p) => p.id),
      ["P1", "P2"],
    );
    const waiting = attach({ ...first.identity, name: "Renamed" });
    assert.equal((await frames.at(-1).closed).code, 4009);
    assert.equal((await accept(admin, "service")).status.connected.plugins, 2);
    const offline = Promise.withResolvers();
    admin.watchPlugin("P1", (p) => {
      if (p.contact.status === "no") offline.resolve();
    });
    a.close();
    await offline.promise;
    t.mock.timers.tick(1000);
    const returned = await waiting;
    assert.equal(returned.session.id, "P1");
    assert.equal(returned.plugin("P1").name, "Renamed");
    returned.close();
    b.close();
    admin.close();
    await restart();
    const back = await attach(second.identity);
    assert.equal(back.session.id, "P2");
    assert.equal(back.plugin("P1").contact.status, "no");
    assert.equal(back.run, admin.run);
    assert.ok(
      !JSON.stringify(entries()).includes(first.identity.key ?? first.identity.installationId),
    );
  });
}

const feature = {
  label: "Gate",
  colour: "green",
  geometry: { type: "Point", coordinates: [0, 1] },
};
const bytes = Uint8Array.of(0, 255, 1);
const observe = (sourceId, thread, example = 1) => ({
  reportId: "trace",
  measurement: { ...observations[example], sourceId, thread },
});
async function contribute(plugin, thread) {
  await accept(plugin, "observe", observe(plugin.session.id, thread));
  const { objectId } = await plugin.upload({ requestId: "file", name: "image" }, bytes);
  const { featureId } = await accept(plugin, "createFeature", { feature });
  assert.equal(plugin.object(objectId).attribution.createdBy, plugin.session.id);
  assert.deepEqual(await plugin.download(objectId), bytes);
  assert.equal(plugin.feature(featureId).attribution.createdBy, plugin.session.id);
  return { featureId, objectId };
}
for (const mode of ["open", "normal"])
  test(
    mode + " feeds preserve source, history and thread numbering without Asset control",
    async (t) => {
      const { attach, admin, identity, entries, restart } = await setup(t, mode);
      const first = await identity("local");
      const gateway = await attach((await identity("north", "gateway")).identity);
      const plugin = await attach(first.identity);
      for (const peer of [admin, gateway, plugin])
        assert.equal((await request(peer, "observe", observe("P2", 1))).type, "refused");
      const { featureId, objectId } = await contribute(plugin, 12);
      const late = Promise.withResolvers();
      gateway.watchLateReport("P1", late.resolve);
      await accept(plugin, "observe", observe("P1", 12, 0));
      assert.equal((await late.promise).measurement.sourceId, "P1");
      await accept(plugin, "observe", observe("P1", 2));
      await accept(plugin, "replaceFeature", { featureId, feature: { ...feature, label: "Door" } });
      await accept(plugin, "replaceFileNote", { objectId, note: "new" });
      assert.equal((await plugin.featureHistory(featureId))[1].actor.id, "P1");
      assert.deepEqual(
        (await gateway.sightings("P1", 12)).map((s) => s.measurement.observedAt),
        observations.map((o) => o.observedAt),
      );
      assert.deepEqual(await gateway.download(objectId), bytes);
      assert.doesNotMatch(
        JSON.stringify([gateway.picture(), await gateway.featureHistory(featureId)]),
        /actor|createdBy|private|installationId/,
      );
      await accept(plugin, "deleteFeature", { featureId });
      await accept(plugin, "deleteFile", { objectId });
      const edits = (await admin.activity()).filter((e) => e.object || e.feature);
      assert.equal(edits.length, 6);
      assert.ok(edits.every((e) => e.actor.id === "P1"));
      assert.equal(
        entries().filter((e) => e.type === "observed" && e.source === "P1" && e.actor.id === "P1")
          .length,
        3,
      );
      for (const c of [gateway, admin, plugin]) c.close();
      await restart();
      const back = await attach(first.identity);
      assert.equal(back.lastThread, 12);
      assert.equal((await back.sightings("P1", 12)).length, 2);
      assert.equal(back.object(objectId).attribution.createdBy, "P1");
    },
  );

const asset = {
  name: "Scout",
  description: { type: "rover", commands: ["land"], reports: [], settings: ["pause"], limits: {} },
  availableCommands: [],
};
const command = { assetId: "A1", action: { command: "land" } };
const permission = (mayCommandAssets) => ({ pluginId: "P1", mayCommandAssets });
for (const mode of ["open", "normal"])
  test(mode + " checks each control request independently of feeds and Admin powers", async (t) => {
    const frames = capture(t);
    const { admin, identity, attach, entries } = await setup(t, mode);
    const gateway = await attach((await identity("north", "gateway")).identity);
    const wire = frames.at(-1);
    await accept(gateway, "register", { asset });
    const plugin = await attach((await identity("one")).identity);
    const other = await attach((await identity("two")).identity);
    const watched = [];
    plugin.watchPluginControl("P1", (control) => watched.push(control.mayCommandAssets));
    for (const [i, allowed] of [false, true, false].entries()) {
      if (i) await accept(admin, "setPluginControl", permission(allowed));
      const { taskId } = await accept(admin, "command", command);
      await accept(admin, "command", command);
      await contribute(plugin, i + 1);
      assert.equal(plugin.mayCommandAssets("P1"), allowed);
      assert.equal(admin.mayCommandAssets("P1"), allowed);
      assert.equal(other.mayCommandAssets("P1"), undefined);
      assert.equal((await request(other, "command", command)).type, "refused");
      const before = plugin.picture();
      for (const [type, input] of [
        ["command", command],
        ["reorder", { assetId: "A1" }],
        ["setting", { assetId: "A1", setting: { setting: "pause", value: true } }],
        ["setting", { assetId: "A1", setting: { setting: "pause", value: false } }],
        ["cancel", { taskId }],
        ["command", { ...command, doItNow: true }],
      ]) {
        if (type === "reorder") input.wantedQueue = plugin.asset("A1").wantedQueue.toReversed();
        const reply = await request(plugin, type, input);
        assert.equal(reply.type, allowed ? "accepted" : "refused", type + " " + reply.reason);
        if (!allowed) assert.match(reply.reason, /May command Assets/);
        if (allowed && type === "command")
          assert.equal(plugin.task(reply.taskId).attribution.createdBy, "P1");
      }
      if (!allowed) {
        assert.deepEqual(plugin.picture().tasks, before.tasks);
        assert.deepEqual(plugin.asset("A1"), before.assets[0]);
      }
      for (const [type, input] of [
        ["setPluginControl", permission(!allowed)],
        ["endRun", { run: admin.run }],
        ["inspectRun"],
        ["listKeys"],
        ["devices"],
        ["manageGateway", { gatewayId: "G1", action: { type: "restart", target: "gateway" } }],
      ])
        assert.equal((await request(plugin, type, input)).type, "refused", type);
    }
    assert.deepEqual(watched, [true, false]);
    const activity = await admin.activity();
    assert.deepEqual(
      activity
        .filter((e) => e.type === "pluginControl")
        .map((e) => [e.actor.id, e.mayCommandAssets]),
      [
        [admin.session.id, true],
        [admin.session.id, false],
      ],
    );
    assert.equal(
      activity.filter((e) => e.type === "commandRefused" && e.actor.id === "P1").length,
      4,
    );
    assert.equal(
      entries().filter((e) => e.type === "taskRequested" && e.actor.id === "P1").length,
      2,
    );
    const work = await plugin.workHistory("A1");
    assert.ok(work.some((e) => e.type === "refused" && e.requestedBy === "P1"));
    assert.ok(work.some((e) => e.type === "reordered" && e.requestedBy === "P1"));
    assert.ok(work.some((e) => e.type === "cancelRequested" && e.requestedBy === "P1"));
    const late = await attach((await identity("south", "gateway")).identity);
    assert.doesNotMatch(
      JSON.stringify([
        wire.map((f) => f.fromCore),
        late.picture(),
        await gateway.workHistory("A1"),
        await gateway.stateAt("A1", "2026-12-26T00:00:00.000Z"),
      ]),
      /May command Assets|mayCommandAssets|private-desk|manager|requestedBy|createdBy|pluginControl|installationId|keyId|historyToken/,
    );
  });

function transition(client) {
  return new Promise((resolve) => {
    const stop = client.watchStatus((status) => {
      stop();
      resolve(status);
    });
  });
}
for (const mode of ["open", "normal"])
  test(
    mode + " re-registers automatically and carries only key grants to the next Run",
    async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
      const { admin, identity, attach, desk, restart } = await setup(t, mode);
      const first = await identity("local");
      const plugin = await attach(first.identity);
      await accept(admin, "setPluginControl", permission(true));
      await contribute(plugin, 7);
      admin.close();
      const stale = transition(plugin);
      const restored = Promise.withResolvers();
      plugin.watchObservation("P1", 7, restored.resolve);
      await restart();
      assert.equal(await stale, "stale");
      const resumed = transition(plugin);
      t.mock.timers.tick(1000);
      assert.equal(await resumed, "live");
      assert.equal((await restored.promise).measurement.sourceId, "P1");
      const back = plugin;
      assert.equal(back.mayCommandAssets("P1"), true);
      assert.equal(back.lastThread, 7);
      const owner = await desk();
      const lost = transition(back);
      await accept(owner, "endRun", { run: owner.run });
      assert.equal(await lost, "stale");
      const live = transition(back);
      t.mock.timers.tick(1000);
      assert.equal(await live, "live");
      assert.notEqual(back.run, admin.run);
      assert.equal(back.session.id, "P2");
      assert.equal(back.lastThread, 0);
      assert.equal(back.plugin("P1"), undefined);
      assert.equal(back.observation("P1", 7), undefined);
      assert.equal(back.mayCommandAssets("P2"), mode === "normal");
      assert.equal((await request(back, "observe", observe("P1", 7))).type, "refused");
      const next = await desk();
      const gateway = await attach((await identity("north", "gateway", next)).identity);
      await accept(gateway, "register", { asset });
      assert.equal(
        (await request(back, "command", command)).type,
        mode === "normal" ? "accepted" : "refused",
      );
      if (mode === "normal") {
        const closed = transition(back);
        await accept(next, "revokeKey", { keyId: first.metadata.id });
        assert.equal(await closed, "closed");
        await assert.rejects(attach(first.identity), AuthenticationError);
        await assert.rejects(back.sightings("P2", 7), /401/);
        assert.equal(next.plugin("P2").contact.status, "no");
      }
    },
  );

test("Only an Admin can grant control, and deleting an offline Plugin key clears its grant", async (t) => {
  const { admin, attach, identity, loginAs } = await setup(t, "normal");
  const first = await identity("station");
  const gateway = await identity("north", "gateway");
  await assert.rejects(
    attach({ ...first.identity, key: gateway.identity.key }),
    AuthenticationError,
  );
  const plugin = await attach(first.identity);
  await accept(admin, "createAccount", {
    username: "pilot",
    role: "operator",
    password: "private",
  });
  const pilot = await loginAs("pilot");
  assert.equal((await request(pilot, "setPluginControl", permission(true))).type, "refused");
  await accept(admin, "setPluginControl", permission(true));
  const offline = Promise.withResolvers();
  admin.watchPlugin("P1", (p) => {
    if (p.contact.status === "no") offline.resolve();
  });
  plugin.close();
  await offline.promise;
  await accept(admin, "revokeKey", { keyId: first.metadata.id });
  assert.equal(admin.mayCommandAssets("P1"), false);
  assert.equal((await request(admin, "setPluginControl", permission(true))).type, "refused");
});
