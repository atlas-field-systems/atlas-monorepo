import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:https";
import { once } from "node:events";
import { WebSocketServer } from "ws";
import {
  connect,
  login,
  logout,
  resume,
  AuthenticationError,
  TransportError,
  ValidationError,
  VersionError,
} from "@atlas-field-systems/client";
import { fixture } from "./fixture.js";

test("Client checks Core frames and HTTPS history and changes its picture only on updates", async (t) => {
  const { tls } = fixture(t);
  const run = "2026-12-25T10:00:01.000Z";
  const server = createServer(tls, (_, res) =>
    res.end(
      JSON.stringify({
        run,
        assetId: "A1",
        points: [
          {
            receivedAt: run,
            measurement: {
              report: "position",
              measuredAt: "2026-02-30T10:00:00.000Z",
              position: { latitude: 0, longitude: 0 },
            },
          },
        ],
      }),
    ),
  );
  const wss = new WebSocketServer({ server });
  let welcome = { type: "versionMismatch", version: 2 };
  wss.on("connection", (socket) => {
    socket.once("message", () => {
      socket.send(JSON.stringify(welcome));
      socket.on("message", () =>
        socket.send(
          JSON.stringify({ type: "accepted", requestId: "create", assetId: "A1", lastThread: 0 }),
        ),
      );
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    for (const peer of wss.clients) peer.terminate();
    server.close();
  });
  const open = () =>
    connect("https://127.0.0.1:" + server.address().port, { kind: "gateway", name: "North" });
  await assert.rejects(
    open(),
    (error) =>
      error instanceof VersionError &&
      /Core API 2, client API 1. Update the client/.test(error.message),
  );
  await assert.rejects(
    connect("https://127.0.0.1:" + server.address().port, {
      kind: "plugin",
      name: "Feed",
      installationId: "local",
    }),
    (error) =>
      error instanceof VersionError &&
      error.update === "plugin" &&
      /Core API 2, client API 1.*Plugin/.test(error.message),
  );
  welcome = {
    type: "snapshot",
    version: 1,
    mode: "open",
    run,
    session: { kind: "gateway", name: "North", id: "G1" },
    records: { gateways: [], assets: [{}] },
  };
  await assert.rejects(open(), ValidationError);
  welcome.records.assets = [];
  const client = await open();
  await assert.rejects(client.trail("A1"), ValidationError);
  const reply = await client.request({
    type: "register",
    requestId: "create",
    asset: {
      name: "Scout",
      description: { type: "rover", commands: [], reports: ["position"], settings: [], limits: {} },
      availableCommands: [],
    },
  });
  assert.equal(reply.assetId, "A1");
  assert.equal(client.asset("A1"), undefined);
  client.close();
});

async function controlled(t, onConnect, onRequest) {
  const server = createServer(fixture(t).tls, onRequest);
  const wss = new WebSocketServer({ server });
  wss.on("connection", (socket) => {
    socket.once("message", (bytes) => onConnect(socket, JSON.parse(bytes)));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    for (const peer of wss.clients) peer.terminate();
    server.close();
  });
  return "https://127.0.0.1:" + server.address().port;
}

function welcome(socket, session, uploadToken) {
  socket.send(
    JSON.stringify({
      type: "snapshot",
      version: 1,
      mode: "open",
      run: "2026-12-25T10:00:01.000Z",
      session,
      uploadToken,
      records: { gateways: [], assets: [] },
    }),
  );
}

test("Local validation sends nothing, replies match by ID and interrupted work stays unknown", async (t) => {
  const seen = [];
  const url = await controlled(t, (socket) => {
    welcome(socket, { kind: "gateway", id: "G1", name: "North" });
    socket.on("message", (bytes) => {
      seen.push(JSON.parse(bytes).requestId);
      if (seen.length === 2) {
        socket.send(
          JSON.stringify({ type: "refused", requestId: "two", reason: "Position not declared" }),
        );
        socket.send(JSON.stringify({ type: "accepted", requestId: "one" }));
      }
      if (seen.length === 3) socket.terminate();
    });
  });
  const gateway = await connect(url, { kind: "gateway", name: "North" });
  t.after(gateway.close);
  const report = {
    type: "report",
    assetId: "A1",
    reportId: "fix",
    measurement: {
      report: "position",
      measuredAt: "2026-12-25T10:00:02.000Z",
      position: { latitude: 0, longitude: 0 },
    },
  };
  await assert.rejects(
    gateway.request({ ...report, requestId: "bad", measurement: {} }),
    ValidationError,
  );
  const send = (requestId) => gateway.request({ ...report, requestId });
  assert.deepEqual(await Promise.all([send("one"), send("two")]), [
    { type: "accepted", requestId: "one" },
    { type: "refused", requestId: "two", reason: "Position not declared" },
  ]);
  await assert.rejects(
    send("three"),
    (error) =>
      error instanceof TransportError && error.outcome === "unknown" && error.requestId === "three",
  );
  await assert.rejects(
    send("offline"),
    (error) => error instanceof TransportError && error.outcome === "unsent",
  );
  assert.deepEqual(seen, ["one", "two", "three"]);
});

test("Interface exposes both mismatch directions, closes each socket and retries until compatible", async (t) => {
  const identity = { kind: "interface", name: "Desk", deviceId: "west" };
  const versions = [0, 2];
  const closed = [];
  const attempts = [];
  const url = await controlled(t, (socket, hello) => {
    attempts.push(hello);
    const version = versions.shift();
    if (version === undefined)
      return welcome(socket, { kind: "interface", id: "west", name: "Desk", role: "admin" });
    closed.push(once(socket, "close"));
    socket.send(JSON.stringify({ type: "versionMismatch", version }));
  });
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const errors = [];
  const desk = await connect(url, identity, {
    onVersionMismatch(error) {
      errors.push(error);
      setImmediate(() => t.mock.timers.tick(1000));
    },
  });
  t.after(desk.close);
  await Promise.all(closed);
  assert.equal(closed.length, 2);
  assert.deepEqual(attempts, Array(3).fill({ ...identity, type: "connect", version: 1 }));
  assert.deepEqual(
    errors.map((error) => [
      error instanceof VersionError,
      error.clientVersion,
      error.coreVersion,
      error.update,
    ]),
    [
      [true, 1, 0, "core"],
      [true, 1, 2, "interface"],
    ],
  );
  assert.match(errors[0].message, /Core API 0, client API 1. Update Core/);
  assert.match(errors[1].message, /Core API 2, client API 1. Update Interface/);
  assert.equal(desk.session.id, "west");
});

test("An Interface can stop waiting for an API update before the next attempt", async (t) => {
  const url = await controlled(t, (socket) => {
    socket.send(JSON.stringify({ type: "versionMismatch", version: 2 }));
  });
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const controller = new AbortController();
  const connecting = connect(
    url,
    { kind: "interface", name: "Desk", deviceId: "west" },
    {
      signal: controller.signal,
      onVersionMismatch: () => setImmediate(() => controller.abort()),
    },
  );
  await assert.rejects(connecting, { name: "AbortError" });
});

const example = (id, name) => ({
  id,
  name,
  description: { type: "rover", commands: [], reports: ["battery"], settings: [], limits: {} },
  contact: { status: "unknown" },
  catchingUp: false,
  availability: [],
  requestedSettings: {},
  reports: [],
  wantedQueue: [],
});

test("Watches read the whole batch by identity in acceptance order, then reject a malformed batch", async (t) => {
  let peer;
  const url = await controlled(t, (socket) => {
    peer = socket;
    welcome(socket, { kind: "gateway", id: "G1", name: "North" });
  });
  const client = await connect(url, { kind: "gateway", name: "North" });
  const closed = once(peer, "close");
  const seen = [];
  client.watchAsset("A1", (asset) =>
    seen.push([asset.name, client.asset("A2").name, client.gateway("G1").assetIds]),
  );
  const update = (assets, assetIds) =>
    peer.send(
      JSON.stringify({
        type: "update",
        records: {
          assets,
          gateways: [{ id: "G1", name: "North", assetIds, contact: { status: "yes" } }],
        },
      }),
    );
  update([example("A1", "one"), example("A2", "two")], ["A1", "A2"]);
  update(
    [example("A2", "second"), example("A1", "first"), example("A3", "third")],
    ["A1", "A2", "A3"],
  );
  update(
    [
      example("A1", "invalid"),
      {
        ...example("A2", "broken"),
        reports: [{ report: "battery", measuredAt: client.run, percentage: 101 }],
      },
    ],
    ["A1"],
  );
  await closed;
  assert.deepEqual(seen, [
    ["one", "two", ["A1", "A2"]],
    ["first", "second", ["A1", "A2", "A3"]],
  ]);
  assert.deepEqual(client.picture().assets, [
    example("A1", "first"),
    example("A2", "second"),
    example("A3", "third"),
  ]);
  assert.deepEqual(client.gateway("G1").assetIds, ["A1", "A2", "A3"]);
});

test("A changed record before the initial snapshot cannot seed the client picture", async (t) => {
  const url = await controlled(t, (socket) => {
    socket.send(
      JSON.stringify({
        type: "update",
        records: { assets: [example("A1", "early")], gateways: [] },
      }),
    );
    welcome(socket, { kind: "gateway", id: "G1", name: "North" });
  });
  await assert.rejects(connect(url, { kind: "gateway", name: "North" }), ValidationError);
});

test("Historical replies must match the Run, Asset and instant and never populate live state", async (t) => {
  const run = "2026-12-25T10:00:01.000Z";
  const at = "2026-12-25T10:00:03.123Z";
  const asset = example("A1", "Scout");
  const responses = [
    "{",
    JSON.stringify({ run, at, asset: { ...asset, reports: [{}] } }),
    JSON.stringify({ run: at, at, asset }),
    JSON.stringify({ run, at: run, asset }),
    JSON.stringify({ run, at, asset: example("A2", "Scout") }),
    JSON.stringify({ run, at, asset }),
  ];
  const url = await controlled(
    t,
    (socket) => welcome(socket, { kind: "gateway", id: "G1", name: "North" }),
    (_, res) => res.end(responses.shift()),
  );
  const client = await connect(url, { kind: "gateway", name: "North" });
  t.after(client.close);
  await assert.rejects(client.assetAt("A1", "2026-12-25T10:00:03Z"), ValidationError);
  assert.equal(responses.length, 6);
  for (let i = 0; i < 5; i++) await assert.rejects(client.assetAt("A1", at), ValidationError);
  assert.deepEqual(await client.assetAt("A1", at), asset);
  assert.equal(client.asset("A1"), undefined);
});

test("Interface replaces the stale snapshot before notifying restored Gateway and Asset watches", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const peers = [];
  const run = "2026-12-25T10:00:01.000Z";
  const url = await controlled(t, (socket) => {
    peers.push(socket);
    const assets =
      peers.length === 1
        ? [example("A1", "before"), example("A2", "removed")]
        : [example("A1", "after")];
    socket.send(
      JSON.stringify({
        type: "snapshot",
        version: 1,
        mode: "open",
        run,
        session: { kind: "interface", name: "Desk", id: "west", role: "admin" },
        records: {
          assets,
          gateways: [
            {
              id: "G1",
              name: "North",
              assetIds: assets.map((a) => a.id),
              contact: { status: "yes", lastContactAt: run },
            },
          ],
        },
      }),
    );
  });
  const client = await connect(url, { kind: "interface", deviceId: "west", name: "Desk" });
  t.after(client.close);
  const seen = [];
  client.watchGateway("G1", (g) =>
    seen.push([g.assetIds, client.asset("A1").name, client.asset("A2")]),
  );
  const next = new Promise((resolve) => client.watchAsset("A1", resolve));
  const late = new Promise((resolve) => client.watchLateReport("A1", resolve));
  const stale = new Promise((resolve) => client.watchStatus(resolve));
  peers[0].terminate();
  assert.equal(await stale, "stale");
  assert.equal(client.asset("A2").name, "removed");
  t.mock.timers.tick(1000);
  assert.equal((await next).name, "after");
  assert.deepEqual(seen, [[["A1"], "after", undefined]]);
  const lateReport = {
    assetId: "A1",
    receivedAt: run,
    measurement: { report: "battery", percentage: 30, measuredAt: run },
  };
  peers[1].send(
    JSON.stringify({ type: "update", records: { assets: [], gateways: [] }, lateReport }),
  );
  assert.deepEqual(await late, lateReport);
});

test("A picture watcher can close the client during reconnection without a later live notification", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  let peer;
  const url = await controlled(t, socket => {
    peer = socket;
    welcome(socket, { kind: "interface", name: "Desk", id: "west", role: "admin" });
  });
  const client = await connect(url, { kind: "interface", deviceId: "west", name: "Desk" });
  t.after(client.close);
  const changes = [];
  const stale = Promise.withResolvers(), closed = Promise.withResolvers();
  client.watchStatus(status => {
    changes.push(status);
    if (status === "stale") stale.resolve();
    if (status === "closed") closed.resolve();
  });
  client.watchPicture(() => { if (changes.length) client.close(); });
  peer.terminate();
  await stale.promise;
  t.mock.timers.tick(1000);
  await closed.promise;
  assert.deepEqual(changes, ["stale", "closed"]);
  assert.equal(client.status(), "closed");
});

test("A Gateway rejects attributed Tasks on the socket and in HTTPS work history", async (t) => {
  const run = "2026-12-25T10:00:01.000Z";
  const session = { kind: "gateway", id: "G1", name: "North" };
  const task = {
    id: "T1",
    assetId: "A1",
    action: { command: "land" },
    attribution: { createdAt: run, createdBy: "west" },
    execution: { state: "pending", eventTime: run, cancelRequested: false },
  };
  const history = { run, assetId: "A1", decisions: [{ type: "accepted", task, decidedAt: run }] };
  let peer;
  const url = await controlled(
    t,
    (socket) => {
      peer = socket;
      welcome(socket, session);
    },
    (req, res) =>
      res.end(
        JSON.stringify(
          req.url.includes("/state?")
            ? { run, at: run, asset: example("A1", "Scout"), tasks: [task] }
            : history,
        ),
      ),
  );
  const gateway = await connect(url, { kind: "gateway", name: "North" });
  t.after(gateway.close);
  await assert.rejects(gateway.workHistory("A1"), ValidationError);
  history.decisions = [
    { type: "reordered", decidedAt: run, requestedBy: "west", wantedQueue: ["T1"] },
  ];
  await assert.rejects(gateway.workHistory("A1"), ValidationError);
  history.decisions = [
    { type: "cancelRequested", decidedAt: run, requestedBy: "west", targets: [{ taskId: "T1" }] },
  ];
  await assert.rejects(gateway.workHistory("A1"), ValidationError);
  history.decisions = [
    {
      type: "refused",
      decidedAt: run,
      requestedBy: "pat",
      action: task.action,
      reason: "Operator required",
    },
  ];
  await assert.rejects(gateway.workHistory("A1"), ValidationError);
  await assert.rejects(gateway.stateAt("A1", run), ValidationError);
  const status = new Promise((resolve) => gateway.watchStatus(resolve));
  peer.send(
    JSON.stringify({ type: "update", records: { assets: [], gateways: [], tasks: [task] } }),
  );
  assert.equal(await status, "closed");
  assert.equal(gateway.task("T1"), undefined);
});

test("A Gateway client rejects an attributed Admin inspection reply", async (t) => {
  const url = await controlled(t, (socket) => {
    welcome(socket, { kind: "gateway", id: "G1", name: "North" });
    socket.once("message", () =>
      socket.send(
        JSON.stringify({
          type: "accepted",
          requestId: "inspect",
          inspection: {
            run: "2026-12-25T10:00:01.000Z",
            warning: "Ending a Run cannot stop physical motion.",
            unfinished: [],
          },
        }),
      ),
    );
  });
  const gateway = await connect(url, { kind: "gateway", name: "North" });
  t.after(gateway.close);
  await assert.rejects(
    gateway.request({ type: "inspectRun", requestId: "inspect" }),
    TransportError,
  );
  assert.equal(gateway.status(), "closed");
});

test("A Gateway client rejects Interface presence replies", async (t) => {
  const url = await controlled(t, (socket) => {
    welcome(socket, { kind: "gateway", id: "G1", name: "North" });
    socket.once("message", () =>
      socket.send(JSON.stringify({ type: "accepted", requestId: "devices", devices: [] })),
    );
  });
  const gateway = await connect(url, { kind: "gateway", name: "North" });
  t.after(gateway.close);
  await assert.rejects(gateway.request({ type: "devices", requestId: "devices" }), TransportError);
  assert.equal(gateway.status(), "closed");
});

test("An Operator client rejects Admin activity and Gateway settings on both transports", async (t) => {
  const run = "2026-12-25T10:00:01.000Z";
  const actor = { kind: "interface", id: "west", name: "Desk", role: "admin" };
  const event = {
    type: "management",
    source: "core",
    actor,
    gatewayId: "G1",
    decidedAt: run,
    managementId: "bc792929-a88f-42af-8b14-f2f74680aa99",
    action: { type: "edit", target: "gateway", setting: "diagnosticInterval", value: 9 },
    outcome: { status: "relayed" },
  };
  let peer;
  const url = await controlled(
    t,
    (socket) => {
      peer = socket;
      welcome(socket, { ...actor, role: "operator" });
    },
    (_, res) => res.end(JSON.stringify({ run, events: [event] })),
  );
  const viewer = await connect(url, { kind: "interface", name: "Desk", deviceId: "west" });
  t.after(viewer.close);
  await assert.rejects(viewer.activity(), ValidationError);
  const status = new Promise((resolve) => viewer.watchStatus(resolve));
  const { default: gateway } = await import("../../protocol/examples/gateway.json", {
    with: { type: "json" },
  });
  peer.send(JSON.stringify({ type: "update", records: { assets: [], gateways: [gateway] } }));
  assert.equal(await status, "closed");
  assert.equal(viewer.gateway("G1"), undefined);
});

test("A Gateway client rejects an Admin management acceptance", async (t) => {
  const url = await controlled(t, (socket) => {
    welcome(socket, { kind: "gateway", id: "G1", name: "North" });
    socket.once("message", () =>
      socket.send(
        JSON.stringify({
          type: "accepted",
          requestId: "edit",
          managementId: "cc8c526c-ed7b-42f4-adde-67ffb52d98e5",
        }),
      ),
    );
  });
  const gateway = await connect(url, { kind: "gateway", name: "North" });
  t.after(gateway.close);
  await assert.rejects(
    gateway.request({
      type: "manageGateway",
      requestId: "edit",
      gatewayId: "G1",
      action: { type: "restart", target: "gateway" },
    }),
    TransportError,
  );
  assert.equal(gateway.status(), "closed");
});

test("Job result reads reject other Runs, Jobs, malformed shapes and extra attribution", async (t) => {
  const body = { run: "2026-12-25T10:00:01.000Z", jobId: "J1", results: [] };
  let reply;
  const url = await controlled(
    t,
    (socket) => welcome(socket, { kind: "gateway", id: "G1", name: "North" }),
    (_, res) => res.end(JSON.stringify(reply)),
  );
  const client = await connect(url, { kind: "gateway", name: "North" });
  t.after(client.close);
  for (reply of [
    { ...body, run: "2026-12-24T10:00:01.000Z" },
    { ...body, jobId: "J2" },
    {
      ...body,
      results: [
        {
          label: "Gate",
          colour: "green",
          geometry: {
            type: "Polygon",
            coordinates: [
              [
                [0, 0],
                [0, 1],
                [1, 1],
                [1, 0],
              ],
            ],
          },
        },
      ],
    },
    {
      ...body,
      results: [
        {
          label: "Gate",
          colour: "green",
          geometry: { type: "Point", coordinates: [0, 0] },
          attribution: { createdBy: "operator", createdAt: body.run },
        },
      ],
    },
  ])
    await assert.rejects(client.jobResults("J1"), ValidationError);
  reply = body;
  assert.deepEqual(await client.jobResults("J1"), []);
});

test("Losing live contact settles HTTPS writes even with stalled fetch or response body", async (t) => {
  let peer;
  const url = await controlled(t, (socket) => {
    peer = socket;
    welcome(socket, { kind: "gateway", id: "G1", name: "North" }, crypto.randomUUID());
  });
  const gateway = await connect(url, { kind: "gateway", name: "North" });
  const back = Promise.withResolvers();
  gateway.watchStatus((status) => {
    if (status === "live") back.resolve();
  });
  t.after(gateway.close);
  const late = Promise.withResolvers();
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    requests.push(url.pathname);
    if (url.pathname.endsWith("/objects")) return late.promise;
    return { ok: true, json: () => late.promise };
  });
  const writes = [
    gateway.upload({ requestId: "file", name: "data" }, Uint8Array.of(1)),
    gateway.replaceJobResults("J1", { requestId: "results", results: [] }),
    gateway.setMapProviders({
      requestId: "providers",
      selection: {
        tiles: { provider: "openfreemap" },
        terrain: { provider: "mapterhorn" },
      },
    }),
  ];
  const settled = Promise.allSettled(writes);
  await new Promise(setImmediate);
  peer.terminate();
  const outcomes = await Promise.race([
    settled,
    new Promise((resolve) => setTimeout(resolve, 5000).unref()),
  ]);
  assert.ok(outcomes);
  assert.deepEqual(
    outcomes.map(({ reason }) => [reason.outcome, reason.requestId]),
    [
      ["unknown", "file"],
      ["unknown", "results"],
      ["unknown", "providers"],
    ],
  );
  await back.promise;
  late.resolve(Response.json({ type: "accepted", requestId: "file", objectId: "F1" }));
  assert.equal(requests.length, 3);
});

test("Unreachable Core reports transport loss across sign-in and HTTPS reads", async (t) => {
  const core = await fixture(t).start(false);
  const desk = await connect(core.url, { kind: "interface", deviceId: "d", name: "Desk" });
  t.after(desk.close);
  await core.close();
  for (const read of [
    () => login(core.url, "admin", "password"),
    () => logout(core.url, "token"),
    () => desk.trail("A1"),
    () => desk.workHistory("A1"),
    () => desk.stateAt("A1", desk.run),
    () => desk.featureHistory("M1"),
    () => desk.sightings("A1", 1),
    () => desk.activity(),
    () => desk.download("F1"),
    () => desk.jobResults("J1"),
    () => desk.mapInfo(),
    () => desk.mapProviders(),
    () => desk.heightAt({ latitude: 0, longitude: 0 }),
    () => desk.vectorTile(0, 0, 0),
    () => desk.terrainTile(0, 0, 0),
  ])
    await assert.rejects(read(), TransportError);
});

test("Attributed reads need the live history token after disconnection", async (t) => {
  const { url } = await fixture(t).start();
  for (const identity of [
    { kind: "interface", deviceId: "d", name: "Desk" },
    { kind: "plugin", installationId: "p", name: "Worker" },
  ]) {
    const client = await connect(url, identity);
    client.close();
    for (const read of [
      () => client.workHistory("A1"),
      () => client.stateAt("A1", client.run),
      () => client.featureHistory("M1"),
    ])
      await assert.rejects(
        read(),
        (e) => e instanceof TransportError && /Disconnected/.test(e.message),
      );
  }
});

test("Core rejecting a live ticket asks the Interface to sign in", async (t) => {
  const url = await controlled(
    t,
    (socket) => socket.close(4001, "Invalid live ticket"),
    (_, res) => res.end(JSON.stringify({ ticket: crypto.randomUUID() })),
  );
  await assert.rejects(resume(url, "Desk", "token"), AuthenticationError);
});

test("Resume validates before obtaining a ticket and exposes cancellable version retries", async (t) => {
  let tickets = 0;
  const url = await controlled(
    t,
    (socket) => {
      socket.send(JSON.stringify({ type: "versionMismatch", version: 2 }));
    },
    (_, res) => {
      tickets++;
      res.end(JSON.stringify({ ticket: crypto.randomUUID() }));
    },
  );
  await assert.rejects(resume(url, "", "token"), ValidationError);
  assert.equal(tickets, 0);
  const controller = new AbortController();
  const seen = [];
  await assert.rejects(
    resume(url, "Desk", "token", {
      signal: controller.signal,
      onVersionMismatch(error) {
        seen.push(error);
        controller.abort(Error("Stopped"));
      },
    }),
    /Stopped/,
  );
  assert.equal(tickets, 1);
  assert.ok(seen[0] instanceof VersionError);
  assert.equal(seen[0].coreVersion, 2);
});
