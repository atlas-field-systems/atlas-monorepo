import { execFileSync } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setDefaultCACertificates } from "node:tls";
import { startCore } from "@atlas-field-systems/core";

export function fixture(t) {
  const data = mkdtempSync(join(tmpdir(), "atlas-"));
  const servers = [];
  t.after(async () => {
    for (const core of servers) await core.close();
    rmSync(data, { recursive: true, force: true });
  });
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-256",
      "-nodes",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-keyout",
      "key",
      "-out",
      "cert",
    ],
    { cwd: data, stdio: "ignore" },
  );
  const cert = readFileSync(join(data, "cert"), "utf8");
  setDefaultCACertificates([cert]);
  let tick = Date.parse("2026-12-25T10:00:00.000Z");
  const tls = { key: readFileSync(join(data, "key")), cert };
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
