import exampleJob from "../../../protocol/examples/plugin-job.json" with { type: "json" };
import worker from "../../../protocol/examples/plugin.json" with { type: "json" };
import sightings from "../../../protocol/examples/observations.json" with { type: "json" };
import { createServer } from "node:https";
import { once } from "node:events";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { connect, login, resume } from "@atlas-field-systems/client";
import example from "../../../protocol/examples/gateway.json" with { type: "json" };
import { fixture } from "../fixture.js";

test("A sandboxed browser follows late fixes, queue confirmation and atomic replacement", async (t) => {
  const { start, data, advance } = fixture(t);
  const { url } = await start();
  const north = await connect(url, { kind: "gateway", name: "North" });
  t.after(north.close);
  const asset = {
    name: "Scout",
    description: {
      type: "rover",
      commands: ["land"],
      reports: ["position", "observation"],
      settings: ["pause"],
      limits: {},
    },
    availableCommands: [],
  };
  await north.request({ type: "register", requestId: "register", asset });
  async function send(second) {
    const measurement = {
      report: "position",
      measuredAt: `2026-12-25T10:00:0${second}.123Z`,
      position: { latitude: -35, longitude: 145 + second, altitude: 0 },
    };
    const reply = await north.request({
      type: "report",
      requestId: String(second),
      reportId: "fix",
      assetId: "A1",
      measurement,
    });
    assert.equal(reply.type, "accepted");
    return measurement;
  }
  const current = await send(5);
  const { page, bundle } = await browserConsumer(t, data);
  await page.goto(url + "/runs/" + north.run + "/assets/A1/trail");
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.clock.install({ time: new Date("2026-12-25T10:00:00Z") });
  await page.clock.pauseAt(new Date("2026-12-25T10:00:01Z"));
  await page.evaluate(() => {
    window.WebSocket = class extends WebSocket {
      constructor(url) {
        super(url);
        window.wire = this;
      }
    };
  });
  const consumer = await page.evaluateHandle(() => window.consumer.inspect());
  const initial = await page.evaluate(() => window.pictures);
  assert.equal(initial.length, 1);
  assert.deepEqual(initial[0].assets[0].reports, [current]);
  const late = await send(4);
  const result = await consumer.evaluate((view) => view.history());
  const transfer = await consumer.evaluate((view) => view.transfer());
  assert.equal(transfer.record.attribution.createdBy, "chrome");
  assert.deepEqual(transfer.bytes, [0, 128, 255]);
  const pin = await consumer.evaluate((view, point) => view.mark(point), result.point);
  assert.deepEqual(pin.history[0].feature.geometry, result.point);
  assert.equal(pin.history[0].feature.attribution.createdBy, "chrome");
  assert.equal(pin.history[1].type, "featureDeleted");
  assert.deepEqual(pin.changes, [pin.history[1].feature]);
  await consumer.evaluate((view) => view.followThread());
  const measurement = { ...sightings[0], sourceId: "A1" };
  await north.request({
    type: "report",
    requestId: "observe",
    assetId: "A1",
    reportId: "eye",
    measurement,
  });
  const sighting = await page.evaluate(() => window.sighting);
  assert.deepEqual(sighting.measurement, measurement);
  assert.deepEqual(await consumer.evaluate((view) => view.sightings()), [sighting]);
  const newest = await send(6);
  const updated = await consumer.evaluate((view) => view.next);
  const stale = await consumer.evaluate((view) => {
    const status = view.nextStatus();
    window.wire.close();
    return status;
  });
  assert.deepEqual(stale, { status: "stale", asset: updated });
  const before = await page.evaluate(() => window.pictures.length);
  const missed = await send(7);
  await consumer.evaluate((view) => {
    window.reconnected = view.nextStatus();
  });
  await page.clock.fastForward(1000);
  const restored = await page.evaluate(() => window.reconnected);
  assert.equal(restored.status, "live");
  assert.deepEqual(restored.asset.reports, [missed]);
  const snapshots = await page.evaluate((i) => window.pictures.slice(i), before);
  assert.equal(snapshots.length, 1);
  assert.deepEqual(snapshots[0].assets, [restored.asset]);
  const work = await consumer.evaluate((view) => view.work());
  assert.deepEqual(work.order, ["T1"]);
  assert.equal(work.task.attribution.createdBy, "chrome");
  assert.equal(work.task.execution.state, "pending");
  assert.deepEqual(work.history[0].task, work.task);
  assert.deepEqual(work.requested, { pause: true });
  assert.equal(north.delivery("A1").tasks[0].id, "T1");
  const pending = await consumer.evaluate((view) => view.observeConfirmation());
  assert.deepEqual(
    pending.map((t) => t.execution.state),
    ["pending", "pending"],
  );
  await page.evaluate(() => {
    window.confirmations = [];
    window.wire.addEventListener("message", (event) => {
      const frame = JSON.parse(event.data);
      if (frame.type === "update" && (frame.records.assets.length || frame.records.tasks?.length))
        window.confirmations.push(frame.records);
    });
  });
  const observations = [];
  function record() {
    observations.push(north.picture());
  }
  north.watchAsset("A1", record);
  north.watchTask("T1", record);
  north.watchTask("T2", record);
  advance(30000);
  const effectiveAt = "2026-12-25T10:00:30.000Z";
  const queue = { effectiveAt, taskIds: ["T2", "T1"] };
  assert.equal(
    (
      await north.request({
        type: "queue",
        requestId: "confirm",
        assetId: "A1",
        reportId: "q",
        queue,
      })
    ).type,
    "accepted",
  );
  const fresh = await connect(url, { kind: "interface", name: "New", deviceId: "new" });
  t.after(fresh.close);
  const { assets, tasks } = fresh.picture();
  assert.deepEqual(assets[0].queue, queue);
  assert.deepEqual(assets[0].wantedQueue, ["T1", "T2"]);
  assert.deepEqual(
    tasks,
    pending.map((task) => ({
      ...task,
      execution: { state: "queued", eventTime: effectiveAt, cancelRequested: false },
    })),
  );
  const browserViews = await page.evaluate(() => window.confirmed);
  const frames = await page.evaluate(() => window.confirmations);
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0].assets, assets);
  assert.deepEqual(frames[0].tasks.map((task) => task.id).sort(), ["T1", "T2"]);
  assert.equal(observations.length, 3);
  for (const view of browserViews) {
    assert.deepEqual(view.assets, assets);
    assert.deepEqual(view.tasks, tasks);
  }
  for (const view of observations) {
    assert.deepEqual(view.assets, assets);
    assert.deepEqual(
      view.tasks,
      tasks.map(({ attribution, ...task }) => ({
        ...task,
        createdAt: attribution.createdAt,
      })),
    );
  }
  const replacement = await consumer.evaluate((view) => view.replace());
  assert.deepEqual(replacement.reply, { type: "accepted", requestId: "replace", taskId: "T3" });
  assert.deepEqual(replacement.outstanding, ["T1", "T2"]);
  assert.deepEqual(replacement.targets, [{ taskId: "T1" }, { taskId: "T2" }]);
  const changes = await page.evaluate(() => window.confirmations.slice(1));
  assert.equal(changes.length, 1);
  assert.deepEqual(changes[0].assets[0].wantedQueue, ["T1", "T2", "T3"]);
  assert.deepEqual(
    changes[0].tasks.map((task) => task.cancellation?.requestedBy),
    ["chrome", "chrome", undefined],
  );
  assert.deepEqual(north.delivery("A1").cancellations, ["T1", "T2"]);
  for (const [state, second] of [
    ["done", 35],
    ["running", 34],
  ]) {
    const update = { taskId: "T1", state, eventTime: `2026-12-25T10:00:${second}.000Z` };
    const reply = await north.request({
      type: "task",
      assetId: "A1",
      requestId: state,
      reportId: state,
      update,
    });
    assert.equal(reply.type, "accepted");
  }
  await north.request({ type: "contact", assetId: "A1", requestId: "loss", status: "no" });
  const offline = await consumer.evaluate((view) => view.staleWork());
  assert.deepEqual(offline.live, offline.historical);
  assert.deepEqual(offline.live.staleWork, { queues: true, taskIds: ["T2", "T3"] });
  assert.deepEqual(offline.live.queue, { effectiveAt, taskIds: ["T2"] });
  assert.deepEqual(offline.live.wantedQueue, ["T2", "T3"]);
  assert.equal(offline.tasks[0].execution.state, "done");
  assert.equal(offline.tasks[0].cancellation.requestedBy, "chrome");
  const { inspection } = await consumer.evaluate((view) => view.inspectRun());
  assert.deepEqual(inspection.unfinished, offline.tasks.slice(1));
  assert.match(inspection.warning, /cannot stop physical motion/);
  const end = await consumer.evaluate((view, run) => view.endRun(run), inspection.run);
  assert.deepEqual(end, { type: "accepted", requestId: "end" });
  await consumer.evaluate((view) => view.close());
  assert.deepEqual(result.initial.reports, [current]);
  assert.deepEqual(result.marker, result.initial);
  assert.deepEqual(result.measurement, late);
  assert.deepEqual(result.past.reports, [late]);
  assert.deepEqual(result.point, { type: "Point", coordinates: [149, -35] });
  assert.deepEqual(
    result.trail.points.map((p) => p.measurement),
    [late, current],
  );
  assert.deepEqual(updated.reports, [newest]);
});

async function browserConsumer(t, data) {
  const db = join(data, ".local/share/pki/nssdb");
  mkdirSync(db, { recursive: true });
  execFileSync("certutil", ["-d", "sql:" + db, "-N", "--empty-password"]);
  execFileSync("certutil", [
    "-d",
    "sql:" + db,
    "-A",
    "-n",
    "Core",
    "-t",
    "C,,",
    "-i",
    join(data, "cert"),
  ]);
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome-stable",
    env: { ...process.env, HOME: data },
    chromiumSandbox: true,
    headless: true,
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const bundle = await build({
    entryPoints: ["core/test/browser/consumer.js"],
    platform: "browser",
    bundle: true,
    write: false,
    globalName: "consumer",
  });
  return { page, bundle };
}

test("A sandboxed tab reloads the same session, reconnects with a new ticket, and forgets it on logout", async (t) => {
  const { start, data, advance, tls } = fixture(t);
  const { page, bundle } = await browserConsumer(t, data);
  const site = createServer(tls, (_, res) =>
    res
      .writeHead(200, { "Content-Type": "text/html" })
      .end("<!doctype html><title>Atlas client</title>"),
  );
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  t.after(() => site.close());
  const localInterface = "https://127.0.0.1:" + site.address().port;
  const { url } = await start(true, {
    mode: "normal",
    localInterface,
    initialAdmin: { username: "admin", password: "browser secret" },
  });
  await page.addInitScript({ content: bundle.outputFiles[0].text + "\nwindow.consumer=consumer;" });
  await page.addInitScript((value) => (window.coreUrl = value), url);
  await page.addInitScript(() => {
    window.WebSocket = class extends WebSocket {
      constructor(url) {
        super(url);
        window.wire = this;
      }
    };
  });
  await page.goto(localInterface);
  const before = await page.evaluate(async () => {
    await consumer.login(window.coreUrl, "ADMIN", "browser secret");
    window.desk = await consumer.resume(window.coreUrl, "Browser");
    return desk.session;
  });
  assert.equal(before.username, "admin");
  const maps = await page.evaluate(async () => {
    const { tiles, terrain } = await desk.mapInfo();
    return desk.setMapProviders({
      requestId: "maps",
      selection: {
        tiles: { provider: tiles.provider, key: "private map key" },
        terrain: { provider: terrain.provider },
      },
    });
  });
  assert.deepEqual(maps.providers.tiles, { provider: "openfreemap", keySet: true });
  const failed = await page.evaluate(async () => {
    const stopped = Promise.withResolvers();
    desk.watchArea((area) => {
      if (area.status === "failed") stopped.resolve(desk.picture().area);
    });
    await desk.request({
      type: "selectArea",
      requestId: "area",
      outline: { west: 8, east: 8.001, south: 47, north: 47.001 },
    });
    return stopped.promise;
  });
  assert.equal(failed.status, "failed");
  const issued = await page.evaluate(() =>
    desk.request({ type: "createKey", requestId: "issue", kind: "gateway", label: "North fleet" }),
  );
  const gateway = await connect(url, { kind: "gateway", name: "North", key: issued.key });
  t.after(gateway.close);
  advance(86400000);
  await page.reload();
  await page.clock.install({ time: new Date("2026-12-27T00:00:00Z") });
  await page.clock.pauseAt(new Date("2026-12-27T00:00:01Z"));
  const after = await page.evaluate(async () => {
    window.desk = await consumer.resume(window.coreUrl, "Browser");
    return desk.session;
  });
  assert.deepEqual(after, before);
  assert.deepEqual(await page.evaluate(() => desk.picture().area), failed);
  const tablet = await resume(url, "Tablet", await login(url, "admin", "browser secret"));
  t.after(tablet.close);
  const service = { type: "service", requestId: "service" };
  const counts = { interfaces: 2, gateways: 1, plugins: 0, assets: 0 };
  assert.deepEqual((await tablet.request(service)).status.connected, counts);
  assert.deepEqual((await page.evaluate(() => desk.activity())).at(-1).actor, tablet.session);
  assert.equal(await page.evaluate(() => desk.outage), undefined);
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        window.live = new Promise((back) =>
          desk.watchStatus((status) => {
            if (status === "stale") resolve();
            if (status === "live") back();
          }),
        );
        wire.close();
      }),
  );
  const during = (await tablet.request(service)).status;
  assert.deepEqual(during.connected, { ...counts, interfaces: 1 });
  const presence = await tablet.request({ type: "devices", requestId: "during" });
  assert.equal(presence.devices.find((d) => d.id === before.id).contact.status, "no");
  const asset = {
    name: "Scout",
    description: {
      type: "rover",
      commands: ["land"],
      reports: ["battery"],
      settings: [],
      limits: {},
    },
    availableCommands: [],
  };
  const { assetId } = await gateway.request({ type: "register", requestId: "register", asset });
  const { taskId } = await tablet.request({
    type: "command",
    requestId: "land",
    assetId,
    action: { command: "land" },
  });
  assert.equal(taskId, "T1");
  const measurement = {
    report: "battery",
    percentage: 91,
    measuredAt: "2026-12-27T00:00:00.000Z",
  };
  await gateway.request({
    type: "report",
    assetId,
    requestId: "battery",
    reportId: "b",
    measurement,
  });
  await page.clock.fastForward(3500);
  const restored = await page.evaluate(async () => {
    await window.live;
    return desk.request({ type: "devices", requestId: "presence" });
  });
  assert.equal(restored.devices.length, 2);
  assert.deepEqual(
    restored.devices,
    (await tablet.request({ type: "devices", requestId: "presence" })).devices,
  );
  const summary = await page.evaluate(() => desk.outage);
  assert.equal(summary.durationMs, 3500);
  assert.equal(summary.count, 4);
  await gateway.request({ type: "contact", status: "yes", assetId, requestId: "contact" });
  const missed = await page.evaluate(() => desk.activity(desk.outage));
  assert.deepEqual(
    missed.map((e) => e.type),
    ["disconnected", "registered", "taskRequested", "connected"],
  );
  assert.deepEqual(missed[2].actor, tablet.session);
  assert.deepEqual(missed[3].actor, before);
  assert.deepEqual((await tablet.assetAt(assetId, measurement.measuredAt)).reports, [measurement]);
  const online = (await page.evaluate((s) => desk.request(s), service)).status;
  const other = (await tablet.request(service)).status;
  assert.deepEqual(online.connected, { ...counts, assets: 1 });
  assert.deepEqual(online.connected, other.connected);
  assert.equal(online.health, other.health);
  assert.equal(online.totalBytes, other.totalBytes);
  assert.equal(online.uptimeMs, online.runDurationMs);
  for (const sample of [online, other]) {
    assert.ok(sample.usedBytes > 0 && sample.load >= 0 && sample.load <= 1);
  }
  assert.equal(restored.devices[0].id, before.id);
  assert.equal(restored.devices[0].contact.status, "yes");
  const listed = await page.evaluate(() => desk.request({ type: "listKeys", requestId: "keys" }));
  assert.deepEqual(listed.keys, [{ ...issued.metadata, programId: "G1" }]);
  const { fieldlink, settings, health } = example;
  await gateway.request({
    type: "gatewayDetails",
    requestId: "details",
    details: { fieldlink, settings, health },
  });
  const delivery = new Promise((resolve) => gateway.watchManagement(resolve));
  const action = { type: "edit", target: "gateway", setting: "diagnosticInterval", value: 9 };
  const { managementId } = await page.evaluate(
    (action) =>
      desk.request({ type: "manageGateway", requestId: "change", gatewayId: "G1", action }),
    action,
  );
  assert.deepEqual(await delivery, { type: "management", managementId, action });
  assert.deepEqual(await page.evaluate(() => desk.gateway("G1").settings), settings);
  await page.evaluate(() => {
    window.changed = new Promise((resolve) =>
      desk.watchGateway("G1", (g) => {
        if (g.settings.diagnosticInterval.value === 8) resolve(g);
      }),
    );
  });
  await gateway.request({
    type: "managementResult",
    requestId: "confirmed",
    managementId,
    outcome: { status: "succeeded", value: 8 },
  });
  const confirmed = await page.evaluate(() => window.changed);
  assert.deepEqual(confirmed.settings.diagnosticInterval, {
    ...settings.diagnosticInterval,
    value: 8,
  });
  assert.deepEqual(confirmed.fieldlink, fieldlink);
  const outcome = await page.evaluate(async () => (await desk.activity()).at(-1));
  assert.deepEqual(outcome.actor, before);
  assert.equal(outcome.outcome.value, 8);
  const closed = new Promise((resolve) => gateway.watchStatus(resolve));
  const reply = await page.evaluate(
    (keyId) => desk.request({ type: "revokeKey", keyId, requestId: "delete" }),
    issued.metadata.id,
  );
  assert.equal(reply.type, "accepted");
  assert.equal(await closed, "closed");
  await page.evaluate(() => consumer.logout(window.coreUrl));
  await page.reload();
  assert.equal(await page.evaluate(() => sessionStorage.length), 0);
  await assert.rejects(
    page.evaluate(() => consumer.resume(window.coreUrl, "Browser")),
    /Sign in required/,
  );
});

test("With zero Assets a sandboxed browser and Plugin agree from request through confirmed stop", async (t) => {
  const { start, data, tls } = fixture(t);
  const { page, bundle } = await browserConsumer(t, data);
  const site = createServer(tls, (_, res) => res.end("<!doctype html><title>Jobs</title>"));
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  t.after(() => site.close());
  const localInterface = "https://127.0.0.1:" + site.address().port;
  const { url } = await start(true, { localInterface });
  const plugin = await connect(url, {
    kind: "plugin",
    name: worker.name,
    installationId: "search",
    pluginJobTypes: worker.pluginJobTypes,
  });
  t.after(plugin.close);
  await page.goto(localInterface);
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.clock.install({ time: new Date("2026-12-25T10:00:00Z") });
  await page.clock.pauseAt(new Date("2026-12-25T10:00:01Z"));
  const changes = [];
  const assigned = Promise.withResolvers();
  plugin.watchAssignedJobs((job) => {
    changes.push(job);
    assigned.resolve(job);
  });
  const first = await page.evaluate(async (url) => {
    window.desk = await consumer.connect(url, {
      kind: "interface",
      name: "Browser",
      deviceId: "chrome",
    });
    const monitor = desk.plugin("P1").pluginJobTypes.find((type) => type.mode === "ongoing");
    window.changes = [];
    desk.watchJob("J1", (job) => changes.push(job));
    const reply = await desk.request({
      type: "startJob",
      requestId: "start",
      pluginId: "P1",
      jobType: monitor.type,
      target: { type: "Point", coordinates: [0, 1] },
      options: {},
    });
    return { assets: desk.picture().assets, job: desk.job(reply.jobId) };
  }, url);
  assert.deepEqual(first.assets, []);
  assert.equal(first.job.attribution.createdBy, "chrome");
  const { id } = await assigned.promise;
  assert.deepEqual(plugin.picture().assets, []);
  const send = async (state) => {
    const reply = await plugin.request({
      type: "reportJob",
      requestId: state,
      jobId: id,
      state,
      eventTime: "2026-12-25T10:03:00.000Z",
    });
    assert.equal(reply.type, "accepted");
  };
  await send("running");
  const stop = await page.evaluate(async () => {
    await desk.request({ type: "cancelJob", requestId: "stop", jobId: "J1" });
    window.finished = new Promise((resolve) =>
      desk.watchJob("J1", (job) => {
        if (job.execution.state === "cancelled") resolve(changes);
      }),
    );
    return desk.job("J1").execution;
  });
  assert.equal(stop.state, "running");
  assert.equal(stop.cancelRequested, true);
  await send("cancelled");
  assert.equal(changes.length, 4);
  assert.deepEqual(await page.evaluate(() => window.finished), changes);
  assert.deepEqual(first.job, changes[0]);
  await page.evaluate(() => desk.close());
});

test("Browser and Node read the same completed Job and separate results for every role", async (t) => {
  const { start, data, tls } = fixture(t);
  const { page, bundle } = await browserConsumer(t, data);
  const site = createServer(tls, (_, res) => res.end("<!doctype html><title>Job results</title>"));
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  t.after(() => site.close());
  const localInterface = "https://127.0.0.1:" + site.address().port;
  const password = "browser secret";
  const { url } = await start(true, {
    localInterface,
    mode: "normal",
    initialAdmin: { username: "manager", password },
  });
  await page.goto(localInterface);
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.clock.install({ time: new Date("2026-12-25T10:00:00Z") });
  await page.clock.pauseAt(new Date("2026-12-25T10:00:01Z"));
  const identity = async (username) => ({
    kind: "interface",
    name: "Desk",
    token: await login(url, username, password),
  });
  const attach = async (input) => {
    const client = await connect(url, input);
    t.after(client.close);
    return client;
  };
  const admin = await attach(await identity("manager"));
  async function send(type, fields) {
    const reply = await admin.request({ type, requestId: type, ...fields });
    assert.equal(reply.type, "accepted", reply.reason);
    return reply;
  }
  const program = async (kind, label) => ({
    kind,
    name: label,
    key: (await send("createKey", { kind, label })).key,
  });
  const assignment = {
    ...(await program("plugin", "worker")),
    pluginJobTypes: worker.pluginJobTypes,
  };
  await page.evaluate(
    async ({ url, assignment }) => {
      window.workerClient = await consumer.connect(url, assignment);
    },
    { url, assignment },
  );
  await send("startJob", {
    pluginId: "P1",
    jobType: exampleJob.type,
    target: exampleJob.target,
    options: exampleJob.options,
  });
  const results = [
    {
      label: "Depot",
      colour: "purple",
      note: "East",
      geometry: { type: "Point", coordinates: [1, 2] },
    },
  ];
  const outcome = await page.evaluate(async (results) => {
    for (const state of ["running", "done"]) {
      const reply = await workerClient.request({
        type: "reportJob",
        requestId: state,
        jobId: "J1",
        state,
        answer: "Found",
        eventTime: "2026-12-25T10:03:00.000Z",
      });
      if (reply.type !== "accepted") throw Error(reply.reason);
    }
    return workerClient.replaceJobResults("J1", { requestId: "send", results });
  }, results);
  assert.equal(outcome.type, "accepted");
  for (const role of ["admin", "operator", "observer", "plugin", "gateway"]) {
    let browserIdentity, node;
    if (role === "plugin" || role === "gateway") {
      node = await attach(await program(role, "Node " + role));
      browserIdentity = await program(role, "Browser " + role);
    } else {
      const username = role === "admin" ? "manager" : role;
      if (role !== "admin") await send("createAccount", { username, password, role });
      node = role === "admin" ? admin : await attach(await identity(username));
      browserIdentity = await identity(username);
    }
    const browser = await page.evaluate(
      async ({ url, browserIdentity }) => {
        const reader = await consumer.connect(url, browserIdentity);
        const job = reader.job("J1");
        const results = await reader.jobResults("J1");
        const save = await reader.request({
          type: "saveJobResult",
          requestId: "save",
          jobId: "J1",
          result: results[0],
        });
        const savedBy =
          save.type === "accepted" ? reader.feature(save.featureId).attribution.createdBy : null;
        reader.close();
        return { job, results, savedBy };
      },
      { url, browserIdentity },
    );
    assert.deepEqual(browser.job, node.job("J1"));
    assert.equal(browser.job.answer, "Found");
    assert.equal(browser.job.resultCount, 1);
    assert.equal(browser.job.execution.state, "done");
    assert.equal(browser.job.attribution?.createdBy, role === "gateway" ? undefined : "manager");
    assert.deepEqual(browser.results, results);
    assert.deepEqual(await node.jobResults("J1"), results);
    assert.equal(
      browser.savedBy,
      role === "admin" ? "manager" : role === "operator" ? "operator" : null,
    );
  }
  await page.evaluate(() => workerClient.close());
});
