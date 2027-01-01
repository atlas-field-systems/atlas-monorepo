import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { field, launch, untilAsset } from "./fixture.js";
import { move } from "./work.js";

export async function saved(t, normal = false, options = {}) {
  const f = await field(t, { start: false, normal, ...options });
  const desk = await f.desk("east");
  const instance = join(f.dir, "instance");
  const keyFile = join(f.dir, "key");
  async function issueKey() {
    const reply = await desk.request({
      type: "createKey", requestId: crypto.randomUUID(), kind: "gateway", label: "North",
    });
    assert.ok(reply.key);
    writeFileSync(keyFile, reply.key + "\n", { mode: 0o600 });
    return reply.key;
  }
  const key = normal && await issueKey();
  function spawn({ url = f.url, folder = instance, trust = f.trust, name = "North" } = {}) {
    return launch(t, "--import", "./test/wire.js", "dist/cli/index.js", "start", "--fieldlink", "ip",
      "--name", name, "--instance", folder, "--core", url, "--ca", join(f.data, "cert"),
      "--trust", trust, ...normal ? ["--key-file", keyFile] : []);
  }
  async function start(options) {
    const gateway = spawn(options);
    await gateway.wait("listening");
    return gateway;
  }
  function scout(file = f.file) {
    return launch(t, "--import", "./test/drive.js", "--import", "./test/wire.js",
      "dist/atlas-rover.mjs", "--file", file);
  }
  async function command(assetId = "A1", action = move) {
    const reply = await desk.request({ type: "command", requestId: crypto.randomUUID(), assetId, action });
    assert.equal(reply.type, "accepted", reply.reason);
    return reply.taskId;
  }
  const asset = (matches, id = "A1") => untilAsset(desk, id, matches);
  return { ...f, openDesk: f.desk, desk, instance, key, issueKey, start, spawn, scout, command, asset };
}
