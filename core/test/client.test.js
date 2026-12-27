import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:https";
import { once } from "node:events";
import { WebSocketServer } from "ws";
import { connect, ValidationError, VersionError } from "@atlas-field-systems/client";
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
