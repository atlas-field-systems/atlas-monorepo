import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setDefaultCACertificates } from "node:tls";
import { connect } from "@atlas-field-systems/client";
import { empty, type Frame } from "../model.ts";
import { open } from "../session.ts";

test("a Gateway named -West registers and the session accepts another action", async (t) => {
  const session = await open(empty);
  t.after(() => session.close());
  let frame!: Frame;
  session.subscribe((next) => (frame = next));
  const run = frame.run;
  const gateway = { key: "west", name: "-West" };
  assert.ok((await session.act("Script", run, { kind: "addGateway", gateway })).applied);
  await t.waitFor(() => assert.equal(frame.core.picture.gateways[0]?.name, gateway.name), { timeout: 5000 });
  assert.ok((await session.act("Script", run, { kind: "join", name: "Jordan" })).applied);
});

test("Atlas can disconnect both a saved operator and an explicit rejoin", async (t) => {
  const session = await open({ ...empty, people: ["Jordan"] });
  t.after(() => session.close());
  let frame!: Frame;
  session.subscribe((next) => (frame = next));
  setDefaultCACertificates([readFileSync(session.ca, "utf8")]);
  const admin = await connect(frame.interfaceUrl, { kind: "interface", name: "Admin", deviceId: "admin" });
  t.after(() => admin.close());
  async function disconnect() {
    const reply = await admin.request({ type: "devices", requestId: crypto.randomUUID() });
    assert.ok("devices" in reply);
    const jordan = reply.devices.find((d) => d.name === "Jordan" && d.contact.status === "yes");
    assert.ok(jordan);
    const result = await admin.request({
      type: "disconnectDevice",
      deviceId: jordan.id,
      requestId: crypto.randomUUID(),
    });
    assert.equal(result.type, "accepted");
    await t.waitFor(() => assert.deepEqual(frame.setup.people, []));
  }
  await disconnect();
  assert.ok((await session.act("Script", frame.run, { kind: "join", name: "Jordan" })).applied);
  await t.waitFor(() => assert.deepEqual(frame.setup.people, ["Jordan"]));
  await disconnect();
});

test("an invalid control port leaves no temporary Run files", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "playground-port-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const main = join(import.meta.dirname, "../main.ts");
  const result = spawnSync(process.execPath, [main, "--empty", "--port", "70000"], {
    env: { ...process.env, TMPDIR: dir },
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /ERR_SOCKET_BAD_PORT/);
  assert.deepEqual(readdirSync(dir), []);
});
