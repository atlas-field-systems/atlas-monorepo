import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setDefaultCACertificates } from "node:tls";
import { connect, login } from "@atlas-field-systems/client";
import examples from "../../protocol/examples/observations.json" with { type: "json" };
import { fixture } from "./fixture.js";

test("Core and client each detect silence first for all roles in open and normal Runs", async (t) => {
  const Original = globalThis.WebSocket;
  let wire;
  globalThis.WebSocket = class extends Original {
    constructor(url) {
      super(url);
      wire = this;
      this.addEventListener("message", (event) => {
        if (JSON.parse(event.data).type !== "heartbeat") return;
        if (this.drop === "incoming") {
          // Keep Core in contact until the client's own timer closes the socket.
          event.stopImmediatePropagation();
          super.send(event.data);
        } else this.lastBeat = performance.now();
      });
    }
    send(data) {
      if (this.drop === "outgoing" && JSON.parse(data).type === "heartbeat") return;
      if (JSON.parse(data).type === "heartbeat") {
        this.lastAnswer = performance.now();
        if (this.direction) this.drop = this.direction;
      }
      super.send(data);
    }
  };
  t.after(() => {
    globalThis.WebSocket = Original;
  });
  const runs = [fixture(t), fixture(t)];
  setDefaultCACertificates(runs.map((f) => f.tls.cert));
  const recoveries = [];
  for (const [i, mode] of ["normal", "open"].entries()) {
    const f = runs[i];
    const initialAdmin = { username: "manager", password: "private" };
    const { url } = await f.start(true, { mode, initialAdmin });
    async function attach(identity) {
      const c = await connect(url, identity);
      t.after(c.close);
      return c;
    }
    async function desk(name) {
      return attach({
        kind: "interface",
        name,
        ...(mode === "normal"
          ? { token: await login(url, "manager", "private") }
          : { deviceId: name }),
      });
    }
    const admin = await desk("observer");
    const entries = () =>
      readFileSync(join(f.data, admin.run + ".jsonl"), "utf8")
        .trim()
        .split("\n")
        .map(JSON.parse);
    for (const direction of ["incoming", "outgoing"]) {
      const name = direction;
      const { key } =
        mode === "normal"
          ? await admin.request({
              type: "createKey",
              kind: "gateway",
              label: name,
              requestId: name,
            })
          : {};
      const gateway = await attach({ kind: "gateway", name, ...(key && { key }) });
      const socket = wire;
      const { assetId } = await gateway.request({
        type: "register",
        requestId: "register",
        asset: {
          name: "Scout",
          description: { type: "rover", commands: ["land"], reports: [], settings: [], limits: {} },
          availableCommands: [],
        },
      });
      const plugin = await attach({
        kind: "plugin",
        name: "Search",
        ...(mode === "open"
          ? { installationId: direction }
          : {
              key: (
                await admin.request({
                  type: "createKey",
                  kind: "plugin",
                  label: name,
                  requestId: name,
                })
              ).key,
            }),
      });
      const pluginSocket = wire;
      const sourceId = plugin.session.id;
      const measurement = { ...examples[0], sourceId };
      assert.equal(
        (
          await plugin.request({
            type: "observe",
            measurement,
            requestId: "track",
            reportId: "track",
          })
        ).type,
        "accepted",
      );
      const user = await desk(name);
      const outages = [];
      for (const [client, peer] of [
        [gateway, socket],
        [plugin, pluginSocket],
        [user, wire],
      ]) {
        const session = client.session;
        const transitions = [],
          watched = [];
        const live = Promise.withResolvers();
        const stale = Promise.withResolvers();
        outages.push(stale.promise);
        client.watchStatus((status) => {
          transitions.push(status);
          if (status === "stale") stale.resolve(performance.now());
          if (status === "live") live.resolve();
        });
        for (const id of ["T1", "T2"])
          client.watchTask(id, (task) => {
            if (task.assetId === assetId) watched.push(client.asset(assetId).wantedQueue);
          });
        peer.direction = direction;
        recoveries.push(async () => {
          const at = await stale.promise;
          const elapsed = at - peer.lastAnswer;
          assert.ok(elapsed >= 4900 && elapsed < 5600, elapsed);
          if (direction === "outgoing") assert.ok(peer.lastBeat - peer.lastAnswer >= 3500);
          else assert.ok(peer.lastAnswer - peer.lastBeat < 100);
          await assert.rejects(client.request({ type: "devices", requestId: "offline" }), {
            outcome: "unsent",
          });
          if (client === gateway) {
            await Promise.all(outages);
            await admin.setMapProviders({
              requestId: "offline-maps",
              selection: {
                tiles: { provider: "openfreemap", key: "secret" },
                terrain: { provider: "mapterhorn" },
              },
            });
            const result = await admin.request({
              type: "command",
              requestId: assetId,
              assetId,
              action: { command: "land" },
            });
            assert.equal(result.type, "accepted");
          }
          if (client === plugin) {
            assert.equal(client.observation(sourceId, 12).measurement.sourceId, sourceId);
          }
          await live.promise;
          if (client === plugin) {
            assert.equal(client.lastThread, 12);
            assert.equal(client.plugin(sourceId).contact.status, "yes");
            assert.equal(client.picture().plugins.length, 2);
          }
          assert.deepEqual(transitions, ["stale", "live"]);
          assert.deepEqual(client.session, session);
          if (client === user) {
            const missed = await client.activity(client.outage);
            assert.ok(missed.some((e) => e.type === "providersSelected"));
            assert.doesNotMatch(JSON.stringify(missed), /secret|keySet/);
            assert.equal(client.outage.count, missed.length);
            assert.ok(client.outage.durationMs >= 990);
            assert.ok(missed.some((e) => e.type === "connected" && e.actor.id === session.id));
          } else assert.equal(client.outage, undefined);
          const queue = client.asset(assetId).wantedQueue;
          assert.equal(queue.length, 1);
          assert.deepEqual(watched, [queue]);
          if (client === gateway)
            assert.deepEqual(
              client.delivery(assetId).tasks.map((t) => t.id),
              queue,
            );
          assert.equal(client.picture().gateways.length, 2);
          assert.equal(client.picture().assets.length, 2);
          assert.equal(
            entries().filter(
              (e) =>
                e.type === "disconnected" &&
                e.session.kind === session.kind &&
                e.session.id === session.id,
            ).length,
            1,
          );
        });
      }
    }
  }
  await Promise.all(recoveries.map((check) => check()));
});
