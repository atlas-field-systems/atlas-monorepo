import { on, once } from "node:events";
import { channel } from "node:diagnostics_channel";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localTls } from "../../test/tls.js";
import assert from "node:assert/strict";
import { startCore } from "@atlas-field-systems/core";
import { isEntry } from "@atlas-field-systems/api";
import { connect, login, resume } from "@atlas-field-systems/client";

export const normal = { mode: "normal", initialAdmin: { username: "chief", password: "test secret" } };

export async function signIn(t, url, username) {
  const token = await login(url, username, normal.initialAdmin.password);
  const client = await resume(url, username + " tablet", token);
  t.after(client.close);
  return client;
}

export async function openClient(t, url, identity, options) {
  const client = await connect(url, identity, options);
  t.after(client.close);
  return client;
}

// For inputs that the public client would refuse before they reach Core.
export async function openWire(t, url) {
  const wire = new WebSocket(url.replace("https", "wss"));
  t.after(() => wire.close());
  await once(wire, "open");
  const messages = on(wire, "message");
  const next = async () => JSON.parse((await messages.next()).value[0].data);
  function exchange(input) {
    wire.send(JSON.stringify(input));
    return next();
  }
  return { exchange, next };
}

export function readEntries(...path) {
  const log = readFileSync(join(...path) + ".jsonl", "utf8").trim().split("\n").map(JSON.parse);
  for (const entry of log) assert.ok(isEntry(entry));
  return log;
}

export function ask(client, type, fields = {}) {
  return client.request({ type, requestId: type, ...fields });
}

export async function accept(client, type, fields) {
  const reply = await ask(client, type, fields);
  assert.equal(reply.type, "accepted", reply.reason);
  return reply;
}

export function fixture(t) {
  const data = mkdtempSync(join(tmpdir(), "atlas-"));
  const servers = [];
  t.after(async () => {
    for (const core of servers) await core.close();
    rmSync(data, { recursive: true, force: true });
  });
  const tls = localTls(data);
  let tick = Date.parse("2026-12-25T10:00:00.000Z");
  async function start(cleanup = true, options = {}) {
    const core = await startCore({
      mapFetch: async () => {
        throw Error("Offline");
      },
      data,
      ...tls,
      now: () => new Date((tick += 1000)),
      ...options,
    });
    // Core can finish closing before fetch sees the disconnect. Wait for both
    // ends before a restart reuses the port or the next test changes clocks.
    const connections = channel("undici:client:connected");
    const port = Number(new URL(core.url).port);
    const closed = [];
    function track({ socket }) {
      if (socket.remotePort === port)
        closed.push(new Promise((resolve) => socket.once("close", resolve)));
    }
    connections.subscribe(track);
    async function close() {
      connections.unsubscribe(track);
      await core.close();
      await Promise.all(closed);
    }
    const server = { ...core, close };
    if (cleanup) servers.push(server);
    return server;
  }
  return {
    start,
    async restart(options) {
      await servers.pop().close();
      tick += 60000;
      return start(true, options);
    },
    data,
    tls,
    advance(milliseconds) {
      tick += milliseconds;
    },
  };
}
