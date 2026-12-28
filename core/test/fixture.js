import { execFileSync } from "node:child_process";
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
    if (cleanup) servers.push(core);
    return core;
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
