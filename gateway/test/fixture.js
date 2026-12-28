import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setDefaultCACertificates } from "node:tls";
import { connect } from "@atlas-field-systems/client";
import { startCore } from "@atlas-field-systems/core";

export function launch(t, ...args) {
  const child = spawn(process.execPath, args, { stdio: ["pipe", "pipe", "inherit"] });
  const log = [];
  const lines = createInterface({ input: child.stdout });
  lines.on("line", line => log.push(JSON.parse(line)));
  const closed = once(child, "close");
  t.after(async () => {
    child.kill();
    await closed;
  });
  const output = lines[Symbol.asyncIterator]();
  async function wait(event) {
    while (true) {
      const { value, done } = await output.next();
      if (done) break;
      const record = JSON.parse(value);
      if (record.event === event) return record;
    }
    throw Error(`Exited before ${event}`);
  }
  return { child, wait, log };
}

export async function field(t) {
  const data = mkdtempSync(join(tmpdir(), "atlas-field-"));
  const desks = [];
  let core;
  t.after(async () => {
    for (const client of desks) client.close();
    await core?.close();
    rmSync(data, { recursive: true });
  });
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes",
    "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1",
    "-keyout", "key", "-out", "cert",
  ], { cwd: data, stdio: "ignore" });
  const ca = join(data, "cert");
  const cert = readFileSync(ca, "utf8");
  setDefaultCACertificates([cert]);
  core = await startCore({ data, cert, key: readFileSync(join(data, "key")) });
  async function desk(deviceId) {
    const client = await connect(core.url, { kind: "interface", name: "Desk", deviceId });
    desks.push(client);
    return client;
  }
  const gateway = launch(t, "dist/cli/index.js", "start", "--fieldlink", "ip",
    "--core", core.url, "--ca", ca, "--name", "North");
  await gateway.wait("listening");
  return { data, gateway, desk };
}
