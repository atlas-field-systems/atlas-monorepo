import exampleJob from "../../protocol/examples/plugin-job.json" with { type: "json" };
import declaration from "../../protocol/examples/plugin.json" with { type: "json" };
import { on, once } from "node:events";
import observations from "../../protocol/examples/observations.json" with { type: "json" };
import { capture } from "./capture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { connect, login, AuthenticationError, ValidationError } from "@atlas-field-systems/client";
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
  const entries = (folder = f.data) =>
    readFileSync(join(folder, admin.run + ".jsonl"), "utf8")
      .trim()
      .split("\n")
      .map(JSON.parse);
  return {
    admin,
    desk,
    attach,
    identity,
    entries,
    archive: () => entries(join(f.data, "archives", admin.run)),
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
        if (!allowed) assert.equal(reply.reason, "This Plugin needs permission to control Assets.");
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
      /permission to control Assets|May command Assets|mayCommandAssets|private-desk|manager|requestedBy|createdBy|pluginControl|installationId|keyId|historyToken/,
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

const { pluginJobTypes } = declaration;
for (const mode of ["open", "normal"])
  test(mode + " accepts Job types only on Plugin registration", async (t) => {
    const { attach, identity, admin, entries } = await setup(t, mode);
    const { identity: worker } = await identity("search");
    const plugin = await attach({ ...worker, pluginJobTypes });
    assert.deepEqual(plugin.plugin("P1").pluginJobTypes, pluginJobTypes);
    assert.deepEqual(entries().at(-1).pluginJobTypes, pluginJobTypes);
    await assert.rejects(request(plugin, "setJobTypes", { pluginJobTypes: [] }), ValidationError);
    const other = (await identity("other")).identity;
    for (const types of [
      [...pluginJobTypes, pluginJobTypes[0]],
      [
        {
          ...pluginJobTypes[0],
          options: [pluginJobTypes[0].options[0], pluginJobTypes[0].options[0]],
        },
      ],
      [
        {
          ...pluginJobTypes[0],
          options: [{ ...pluginJobTypes[0].options[2], default: "unknown" }],
        },
      ],
      [{ ...pluginJobTypes[0], target: "track" }],
    ])
      await assert.rejects(attach({ ...other, pluginJobTypes: types }), ValidationError);
    assert.deepEqual(admin.picture().plugins, [plugin.plugin("P1")]);
  });

const search = {
  pluginId: "P1",
  jobType: exampleJob.type,
  target: exampleJob.target,
  options: exampleJob.options,
};
const monitor = {
  pluginId: "P1",
  jobType: "watch-entrance",
  target: feature.geometry,
  options: {},
};
test("Jobs match the declared target and complete options before a J ID is allocated", async (t) => {
  const { attach, identity, admin } = await setup(t, "open");
  const plugin = await attach({
    ...(await identity("worker")).identity,
    pluginJobTypes: [
      ...pluginJobTypes,
      ...["asset", "observation-thread", "geo-feature"].map((target) => ({
        ...pluginJobTypes[1],
        type: target,
        target,
      })),
    ],
  });
  const gateway = await attach((await identity("relay", "gateway")).identity);
  await accept(gateway, "register", { asset });
  await accept(plugin, "observe", observe("P1", 12));
  await accept(admin, "createFeature", { feature });
  const record = (jobType, target) => ({ ...monitor, jobType, target });
  for (const input of [
    { ...search, pluginId: "P2" },
    { ...search, jobType: "missing" },
    { ...search, target: monitor.target },
    { ...monitor, target: search.target },
    record("asset", "M1"),
    record("asset", "A2"),
    record("observation-thread", "P1.2"),
    record("geo-feature", "M9"),
    { ...search, options: {} },
    ...[{ extra: 1 }, { nameFilter: 1 }, { limit: "10" }, { shape: "house" }].map((change) => ({
      ...search,
      options: { ...search.options, ...change },
    })),
  ])
    assert.equal((await request(admin, "startJob", input)).type, "refused");
  const invalid = { ...search, options: { ...search.options, limit: "10" } };
  assert.equal(
    (await request(admin, "startJob", invalid)).reason,
    "Enter a number for “Maximum results”.",
  );
  const changed = Promise.withResolvers();
  plugin.watchAssignedJobs(changed.resolve);
  assert.equal((await accept(admin, "startJob", search)).jobId, "J1");
  const job = await changed.promise;
  assert.deepEqual(job, admin.job("J1"));
  assert.deepEqual(job, {
    id: "J1",
    type: search.jobType,
    pluginId: "P1",
    target: search.target,
    options: search.options,
    attribution: { createdBy: "private-desk", createdAt: job.execution.eventTime },
    execution: { state: "pending", eventTime: job.attribution.createdAt, cancelRequested: false },
    resultCount: 0,
    stale: false,
  });
  for (const input of [
    monitor,
    record("asset", "A1"),
    record("observation-thread", "P1.12"),
    record("geo-feature", "M1"),
    { ...search, options: { nameFilter: "", limit: 0, shape: "point" } },
  ])
    await accept(admin, "startJob", input);
  await accept(admin, "deleteFeature", { featureId: "M1" });
  assert.equal((await request(admin, "startJob", record("geo-feature", "M1"))).type, "refused");
  assert.deepEqual(
    admin.picture().jobs.map((j) => j.id),
    ["J1", "J2", "J3", "J4", "J5", "J6"],
  );
});

const report = (jobId, state, reason) => ({
  jobId,
  state,
  eventTime: "2026-12-25T11:01:02.345Z",
  ...(reason === undefined ? {} : { reason }),
});
test("Only the worker confirms concurrent execution, direct failure, cancellation and ongoing stop", async (t) => {
  const frames = capture(t);
  const { admin, identity, attach, loginAs, entries } = await setup(t, "normal");
  for (const [username, role] of [
    ["analyst", "operator"],
    ["reader", "observer"],
  ])
    await accept(admin, "createAccount", { username, role, password: "private" });
  const operator = await loginAs("analyst"),
    observer = await loginAs("reader");
  const worker = await identity("private-worker");
  const plugin = await attach({ ...worker.identity, pluginJobTypes });
  const other = await attach((await identity("other")).identity);
  const gateway = await attach((await identity("relay", "gateway")).identity);
  const wire = frames.at(-1);
  const unrelated = [];
  other.watchAssignedJobs((job) => unrelated.push(job));
  for (const client of [gateway, observer, plugin])
    assert.equal((await request(client, "startJob", search)).type, "refused");
  for (const [client, input] of [
    [operator, search],
    [other, monitor],
    [admin, search],
    [operator, search],
  ])
    await accept(client, "startJob", input);
  for (const client of [gateway, observer, plugin])
    assert.equal((await request(client, "cancelJob", { jobId: "J1" })).type, "refused");
  for (const client of [admin, gateway, other, operator, observer])
    assert.equal((await request(client, "reportJob", report("J1", "running"))).type, "refused");
  assert.equal((await request(plugin, "reportJob", report("J1", "done"))).type, "refused");
  for (const reason of [undefined, " \n\t"])
    await assert.rejects(
      request(plugin, "reportJob", report("J3", "failed", reason)),
      ValidationError,
    );
  await assert.rejects(request(operator, "reorderJobs", { jobs: ["J2", "J1"] }), ValidationError);
  const send = (...args) => accept(plugin, "reportJob", report(...args));
  await send("J2", "running");
  await send("J1", "running");
  assert.deepEqual(
    plugin.picture().jobs.map((j) => j.execution.state),
    ["running", "running", "pending", "pending"],
  );
  for (const client of [gateway, observer, operator, plugin, other])
    assert.equal((await request(client, "inspectRun")).type, "refused");
  assert.deepEqual(unrelated, []);
  await accept(operator, "cancelJob", { jobId: "J1" });
  await accept(other, "cancelJob", { jobId: "J2" });
  await accept(admin, "cancelJob", { jobId: "J4" });
  await send("J3", "failed", "No imagery");
  assert.deepEqual(plugin.job("J2").execution, {
    state: "running",
    cancelRequested: true,
    eventTime: report().eventTime,
  });
  assert.equal(plugin.job("J4").execution.state, "pending");
  assert.equal(plugin.job("J4").execution.cancelRequested, true);
  await send("J4", "cancelled");
  await send("J2", "cancelled");
  await send("J1", "done");
  assert.equal((await request(plugin, "reportJob", report("J1", "running"))).type, "refused");
  assert.equal((await request(operator, "cancelJob", { jobId: "J1" })).type, "refused");
  const jobs = plugin.picture().jobs;
  assert.deepEqual(
    jobs.map((j) => [j.id, j.execution.state, j.attribution.createdBy]),
    [
      ["J1", "done", "analyst"],
      ["J2", "cancelled", "P2"],
      ["J3", "failed", "manager"],
      ["J4", "cancelled", "analyst"],
    ],
  );
  assert.ok(jobs.every((j) => !j.execution.cancelRequested));
  assert.equal(jobs[2].execution.reason, "No imagery");
  const events = entries().filter((e) => e.job);
  // All reports here carry the same 11:01 event time, after the 10:00 decisions.
  const chronological = [
    ...events.filter((e) => e.type !== "jobReported"),
    ...events.filter((e) => e.type === "jobReported"),
  ];
  assert.deepEqual(
    (await observer.activity()).filter((e) => e.job),
    chronological,
  );
  assert.deepEqual(observer.picture().jobs, jobs);
  for (const client of [admin, operator])
    assert.deepEqual(
      (await client.activity()).filter((e) => e.job),
      chronological,
    );
  assert.deepEqual(
    events.filter((e) => e.type === "jobCancelRequested").map((e) => e.actor.id),
    [operator.session.id, "P2", admin.session.id],
  );
  assert.ok(
    events
      .filter((e) => e.type === "jobReported")
      .every(
        (e) =>
          e.actor.id === "P1" &&
          e.source === "P1" &&
          e.receivedAt &&
          e.job.execution.eventTime === report().eventTime,
      ),
  );
  assert.equal(events.length, 13);
  assert.doesNotMatch(
    JSON.stringify(entries()),
    /private|installationId|historyToken|password|"(key|ticket)"/,
  );
  for (const client of [gateway, other, plugin]) await assert.rejects(client.activity(), /403/);
  const fresh = await attach((await identity("second", "gateway")).identity);
  assert.deepEqual(fresh.picture().jobs, gateway.picture().jobs);
  assert.deepEqual(
    gateway.picture().jobs,
    jobs.map(({ attribution, ...job }) => ({ ...job, createdAt: attribution.createdAt })),
  );
  assert.doesNotMatch(
    JSON.stringify(wire.map((f) => f.fromCore)),
    /manager|analyst|reader|actor|createdBy|private|username/,
  );
  await accept(admin, "revokeKey", { keyId: worker.metadata.id });
  assert.equal((await request(operator, "startJob", search)).type, "refused");
});

for (const mode of ["open", "normal"])
  test(
    mode + " restores stale pending and running Jobs across reconnect, restart and a fresh Run",
    async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
      const { admin, identity, attach, restart, desk } = await setup(t, mode);
      const worker = { ...(await identity("worker")).identity, pluginJobTypes };
      const plugin = await attach(worker);
      await accept(admin, "startJob", monitor);
      await accept(admin, "startJob", search);
      await accept(plugin, "reportJob", report("J1", "running"));
      await accept(plugin, "reportJob", report("J2", "cancelled"));
      const offline = Promise.withResolvers();
      admin.watchPlugin("P1", (p) => {
        if (p.contact.status === "no") offline.resolve(admin.picture().jobs);
      });
      plugin.close();
      assert.deepEqual(
        (await offline.promise).map((j) => j.stale),
        [true, false],
      );
      await accept(admin, "cancelJob", { jobId: "J1" });
      await accept(admin, "startJob", search);
      const disconnected = admin.picture().jobs;
      assert.deepEqual((await accept(admin, "inspectRun")).inspection.unfinishedJobs, [
        disconnected[0],
        disconnected[2],
      ]);
      assert.deepEqual(
        disconnected.map((j) => [j.execution.state, j.stale, j.execution.cancelRequested]),
        [
          ["running", true, true],
          ["cancelled", false, false],
          ["pending", true, false],
        ],
      );
      const connected = disconnected.map((j) => ({ ...j, stale: false }));
      const resumed = await attach(worker);
      assert.deepEqual(resumed.picture().jobs, connected);
      const lost = transition(resumed);
      admin.close();
      await restart();
      assert.equal(await lost, "stale");
      const owner = await desk();
      assert.deepEqual(owner.picture().jobs, disconnected);
      assert.deepEqual(owner.plugin("P1").pluginJobTypes, pluginJobTypes);
      const changes = [];
      resumed.watchJob("J1", (j) => changes.push(j));
      const live = transition(resumed);
      t.mock.timers.tick(1000);
      assert.equal(await live, "live");
      assert.deepEqual(changes, [connected[0]]);
      assert.deepEqual(resumed.picture().jobs, connected);
      assert.equal((await request(resumed, "reportJob", report("J1", "done"))).type, "refused");
      await accept(resumed, "reportJob", report("J1", "cancelled"));
      await accept(resumed, "reportJob", report("J3", "running"));
      assert.equal((await accept(owner, "startJob", monitor)).jobId, "J4");
      const ending = transition(resumed);
      await accept(owner, "endRun", { run: owner.run });
      assert.equal(await ending, "stale");
      const next = transition(resumed);
      t.mock.timers.tick(1000);
      assert.equal(await next, "live");
      assert.equal(resumed.picture().jobs, undefined);
      assert.equal((await request(resumed, "reportJob", report("J3", "done"))).type, "refused");
      assert.equal(
        (await accept(await desk(), "startJob", { ...search, pluginId: "P2" })).jobId,
        "J5",
      );
    },
  );

test("Core refuses malformed Job messages on the wire and keeps the assignment usable", async (t) => {
  const { url } = await fixture(t).start();
  const admin = await connect(url, { kind: "interface", name: "Desk", deviceId: "desk" });
  t.after(admin.close);
  const wire = new WebSocket(url.replace("https", "wss"));
  t.after(() => wire.close());
  await once(wire, "open");
  const messages = on(wire, "message");
  const next = async () => JSON.parse((await messages.next()).value[0].data);
  wire.send(
    JSON.stringify({
      type: "connect",
      version: 1,
      kind: "plugin",
      name: "Worker",
      installationId: "local",
      pluginJobTypes,
    }),
  );
  assert.equal((await next()).session.id, "P1");
  await accept(admin, "startJob", monitor);
  assert.equal((await next()).records.jobs[0].execution.state, "pending");
  for (const input of [
    { type: "setJobTypes", pluginJobTypes: [] },
    { type: "reorderJobs", jobs: ["J1"] },
    { type: "reportJob", ...report("J1", "failed", " \t") },
    { type: "reportJob", ...report("J1", "failed") },
    { type: "reportJob", ...report("J1", "running"), cancelRequested: true },
    { type: "reportJob", ...report("J1", "queued") },
  ]) {
    wire.send(JSON.stringify({ ...input, requestId: "bad" }));
    const reply = await next();
    assert.equal(reply.requestId, "bad");
    assert.equal(reply.type, "refused");
  }
  await accept(admin, "cancelJob", { jobId: "J1" });
  assert.equal((await next()).records.jobs[0].execution.cancelRequested, true);
  wire.send(JSON.stringify({ type: "reportJob", requestId: "ok", ...report("J1", "cancelled") }));
  assert.equal((await next()).records.jobs[0].execution.state, "cancelled");
  assert.equal((await next()).type, "accepted");
});

test("The latest answer belongs to the Job and survives a final report without one", async (t) => {
  const { admin, attach, identity, entries } = await setup(t, "open");
  const worker = await attach({ ...(await identity("worker")).identity, pluginJobTypes });
  await accept(admin, "startJob", monitor);
  for (const answer of ["Searching", "Entrance found"]) {
    await accept(worker, "reportJob", { ...report("J1", "running"), answer });
    assert.equal(worker.job("J1").answer, answer);
  }
  await accept(admin, "cancelJob", { jobId: "J1" });
  await accept(worker, "reportJob", report("J1", "cancelled"));
  assert.equal(worker.job("J1").answer, "Entrance found");
  assert.equal(worker.job("J1").resultCount, 0);
  assert.deepEqual(
    entries()
      .filter((e) => e.type === "jobReported")
      .map((e) => e.job.answer),
    ["Searching", "Entrance found", "Entrance found"],
  );
});

test("Only the assigned Plugin replaces working results, visible separately to every reader", async (t) => {
  const frames = capture(t);
  const { admin, attach, identity, loginAs, entries } = await setup(t, "normal");
  await accept(admin, "createAccount", {
    username: "reader",
    role: "observer",
    password: "private",
  });
  await accept(admin, "createAccount", {
    username: "analyst",
    role: "operator",
    password: "private",
  });
  const observer = await loginAs("reader");
  const operator = await loginAs("analyst");
  const worker = await attach({ ...(await identity("worker")).identity, pluginJobTypes });
  const other = await attach((await identity("other")).identity);
  const gateway = await attach((await identity("relay", "gateway")).identity);
  const wire = frames.at(-1);
  const { jobId } = await accept(operator, "startJob", search);
  await accept(worker, "reportJob", { ...report(jobId, "running"), answer: "Two" });
  const results = [
    feature,
    { ...feature, label: "Footprint", geometry: search.target, note: "North" },
  ];
  const input = { requestId: "replace", results };
  assert.deepEqual(await observer.jobResults(jobId), []);
  await assert.rejects(
    worker.replaceJobResults(jobId, { ...input, results: [{ ...feature, id: "M1" }] }),
    ValidationError,
  );
  for (const client of [gateway, other, operator, admin, observer])
    assert.equal((await client.replaceJobResults(jobId, input)).type, "refused");
  const seen = Promise.withResolvers();
  gateway.watchJob(jobId, (job) => {
    if (job.resultCount === 2) seen.resolve(job);
  });
  assert.deepEqual(await worker.replaceJobResults(jobId, input), {
    type: "accepted",
    requestId: "replace",
    jobId,
  });
  assert.equal((await seen.promise).answer, "Two");
  for (const client of [worker, other, operator, admin, observer, gateway]) {
    assert.deepEqual(await client.jobResults(jobId), results);
    assert.equal(client.job(jobId).resultCount, 2);
    assert.equal(
      client.job(jobId).attribution?.createdBy,
      client === gateway ? undefined : "analyst",
    );
  }
  assert.doesNotMatch(JSON.stringify(wire), /analyst|createdBy|Footprint|private/);
  assert.doesNotMatch(JSON.stringify(frames), /Footprint/);
  const replacements = entries().filter((e) => e.type === "jobResultsReplaced");
  assert.equal(replacements.length, 1);
  const [event] = replacements;
  assert.deepEqual(event.results, results);
  assert.equal(event.source, "P1");
  assert.equal(event.actor.id, "P1");
  assert.ok(event.receivedAt);
  assert.equal(event.job.resultCount, 2);
  const { results: omitted, ...summary } = event;
  assert.deepEqual(
    (await observer.activity()).find((e) => e.type === event.type),
    summary,
  );
  assert.doesNotMatch(JSON.stringify(entries()), /private|Token|password|"(key|ticket)"/);
});

test("Saving credits the writer independently of replacements, restart and Run end", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { admin, attach, identity, loginAs, entries, archive, restart, desk } = await setup(
    t,
    "normal",
  );
  await accept(admin, "createAccount", {
    username: "field",
    role: "operator",
    password: "private",
  });
  await accept(admin, "createAccount", { username: "read", role: "observer", password: "private" });
  const operator = await loginAs("field");
  const observer = await loginAs("read");
  const workerIdentity = { ...(await identity("worker")).identity, pluginJobTypes };
  const worker = await attach(workerIdentity);
  const gateway = await attach((await identity("gateway", "gateway")).identity);
  await accept(admin, "startJob", search);
  await accept(worker, "reportJob", { ...report("J1", "running"), answer: "Gate" });
  await accept(worker, "observe", observe("P1", 2));
  const fact = worker.observation("P1", 2);
  const replace = async (results) => {
    const reply = await worker.replaceJobResults("J1", { requestId: "set", results });
    assert.equal(reply.type, "accepted");
  };
  const line = {
    label: "Path",
    note: "West",
    colour: "blue",
    geometry: {
      type: "LineString",
      coordinates: [
        [0, 1],
        [0, 2],
      ],
    },
  };
  const blank = { ...feature, label: " " };
  await replace([feature, line, blank]);
  assert.deepEqual((await operator.jobResults("J1"))[2], blank);
  const refusal = await request(operator, "saveJobResult", { jobId: "J1", result: blank });
  assert.equal(refusal.type, "refused");
  assert.match(refusal.reason, /label/i);
  await accept(worker, "reportJob", report("J1", "done"));
  const input = { jobId: "J1", result: (await operator.jobResults("J1"))[1] };
  for (const client of [observer, gateway, worker])
    assert.equal((await request(client, "saveJobResult", input)).type, "refused");
  const { featureId } = await accept(operator, "saveJobResult", input);
  const saved = operator.feature(featureId);
  assert.equal(saved.attribution.createdBy, "field");
  assert.deepEqual(saved, { ...line, id: "M1", attribution: saved.attribution });
  await replace([feature]);
  assert.equal((await request(admin, "saveJobResult", input)).type, "refused");
  await accept(admin, "saveJobResult", { jobId: "J1", result: feature });
  assert.equal(admin.feature("M2").attribution.createdBy, "manager");
  assert.equal(admin.job("J1").execution.state, "done");
  assert.equal(admin.job("J1").answer, "Gate");
  assert.equal(admin.job("J1").resultCount, 1);
  assert.deepEqual(await gateway.jobResults("J1"), [feature]);
  assert.doesNotMatch(JSON.stringify(await gateway.featureHistory("M1")), /field|createdBy|actor/);
  assert.deepEqual(
    entries()
      .filter((e) => e.type === "featureCreated")
      .map((e) => e.actor.id),
    [operator.session.id, admin.session.id],
  );
  for (const c of [worker, gateway, admin, operator, observer]) c.close();
  await restart();
  const owner = await desk();
  const resumed = await attach(workerIdentity);
  assert.deepEqual(await owner.jobResults("J1"), [feature]);
  assert.equal(owner.job("J1").answer, "Gate");
  assert.equal(owner.job("J1").resultCount, 1);
  await resumed.replaceJobResults("J1", { requestId: "clear", results: [] });
  assert.deepEqual(await owner.jobResults("J1"), []);
  assert.equal(resumed.job("J1").resultCount, 0);
  assert.deepEqual(resumed.feature("M1"), saved);
  assert.deepEqual(resumed.observation("P1", 2), fact);
  await resumed.replaceJobResults("J1", { requestId: "last", results: [line] });
  resumed.close();
  await accept(owner, "endRun", { run: owner.run });
  const next = await attach(workerIdentity);
  assert.equal(next.job("J1"), undefined);
  assert.equal(next.feature("M1"), undefined);
  await assert.rejects(next.jobResults("J1"), /404/);
  assert.equal(
    (await next.replaceJobResults("J1", { requestId: "old", results: [line] })).type,
    "refused",
  );
  assert.deepEqual(
    archive()
      .filter((e) => e.type === "jobResultsReplaced")
      .map((e) => e.results),
    [[feature, line, blank], [feature], [], [line]],
  );
});

test("Core checks HTTPS credentials and refuses an invalid set without partial replacement", async (t) => {
  const { url } = await fixture(t).start(true, {
    mode: "normal",
    initialAdmin: { username: "manager", password: "private" },
  });
  const token = await login(url, "manager", "private");
  const admin = await connect(url, { kind: "interface", name: "Desk", token });
  t.after(admin.close);
  const { key } = await accept(admin, "createKey", { kind: "plugin", label: "worker" });
  const wire = new WebSocket(url.replace("https", "wss"));
  t.after(() => wire.close());
  await once(wire, "open");
  const snapshot = once(wire, "message");
  wire.send(
    JSON.stringify({
      type: "connect",
      version: 1,
      kind: "plugin",
      name: "Worker",
      key,
      pluginJobTypes,
    }),
  );
  const { uploadToken } = JSON.parse((await snapshot)[0].data);
  await accept(admin, "startJob", search);
  const path = url + "/runs/" + admin.run + "/jobs/J1/results";
  assert.equal((await fetch(path)).status, 401);
  const post = (results, credential = uploadToken) =>
    fetch(path, {
      method: "POST",
      headers: { Authorization: "Bearer " + credential, "Content-Type": "application/json" },
      body: JSON.stringify({ requestId: "submit", results }),
    });
  assert.equal((await post([], token)).status, 401);
  assert.equal((await (await post([feature])).json()).type, "accepted");
  for (const invalid of [
    { ...feature, id: "M1" },
    { ...feature, attribution: { createdBy: "manager", createdAt: admin.run } },
    {
      ...feature,
      geometry: {
        type: "LineString",
        coordinates: [
          [0, 1],
          [0, 1],
        ],
      },
    },
  ]) {
    const response = await post([feature, invalid]);
    assert.equal(response.status, 200);
    const refusal = await response.json();
    assert.equal(refusal.requestId, "submit");
    assert.equal(refusal.type, "refused");
  }
  assert.deepEqual(await admin.jobResults("J1"), [feature]);
  assert.equal(admin.job("J1").resultCount, 1);
  const closed = once(wire, "close");
  wire.close();
  await closed;
  assert.equal((await post([])).status, 401);
});

test("Delayed Job reports appear in execution order inside a missed activity range", async (t) => {
  const { admin, identity, attach } = await setup(t, "open");
  const worker = await attach({ ...(await identity("worker")).identity, pluginJobTypes });
  await accept(admin, "startJob", search);
  await accept(admin, "startJob", search);
  const after = admin.activityCount;
  for (const [jobId, eventTime] of [
    ["J2", "2026-12-25T10:00:06.000Z"],
    ["J1", "2026-12-25T10:00:05.000Z"],
  ])
    await accept(worker, "reportJob", { jobId, state: "running", eventTime });
  const events = await admin.activity({ run: admin.run, after, through: after + 2 });
  assert.deepEqual(
    events.map((e) => e.job.id),
    ["J1", "J2"],
  );
  assert.ok(events[0].receivedAt > events[1].receivedAt);
});

test("Ongoing Jobs can fail at any time but only stop on request", async (t) => {
  const { admin, attach, identity } = await setup(t, "open");
  const worker = await attach({ ...(await identity("worker")).identity, pluginJobTypes });
  for (const running of [false, true]) {
    for (const stop of [false, true]) {
      const { jobId } = await accept(admin, "startJob", monitor);
      if (running) await accept(worker, "reportJob", report(jobId, "running"));
      assert.equal(
        (await request(worker, "reportJob", report(jobId, "cancelled"))).type,
        "refused",
      );
      assert.equal((await request(worker, "reportJob", report(jobId, "done"))).type, "refused");
      if (stop) {
        await accept(admin, "cancelJob", { jobId });
        assert.equal((await request(worker, "reportJob", report(jobId, "done"))).type, "refused");
        await accept(worker, "reportJob", report(jobId, "cancelled"));
      } else await accept(worker, "reportJob", report(jobId, "failed", "Signal lost"));
    }
  }
});
