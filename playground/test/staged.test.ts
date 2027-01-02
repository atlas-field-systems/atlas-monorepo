import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setDefaultCACertificates } from "node:tls";
import { connect } from "@atlas-field-systems/client";
import { twoRovers, type Action, type Frame } from "../model.ts";
import { open } from "../session.ts";

test("Mule starts at its staged position and returns to its saved home", async t => {
  const mule = { ...twoRovers.rovers[1], staged: true };
  const session = await open({ ...twoRovers, rovers: [mule] });
  t.after(() => session.close());
  let frame: Frame;
  session.subscribe(next => { frame = next; });
  setDefaultCACertificates([readFileSync(session.ca, "utf8")]);
  const desk = await connect(frame!.interfaceUrl, { kind: "interface", name: "Script", deviceId: "script" });
  t.after(() => desk.close());

  const rover = mule.key;
  const position = { latitude: 35.1, longitude: -81.1 };
  const act = (action: Action) => session.act("Script", frame.run, action);
  assert.ok((await act({ kind: "move", rover, position })).applied);
  assert.ok((await act({ kind: "connect", rover })).applied);
  const fix = () => desk.picture().assets[0]?.reports.find(r => r.report === "position")?.position;
  await t.waitFor(() => assert.deepEqual(fix(), position), { timeout: 10000 });
  const reply = await desk.request({
    type: "command", requestId: crypto.randomUUID(), assetId: desk.picture().assets[0]!.id,
    action: { command: "return-home" },
  });
  assert.ok("taskId" in reply);
  await t.waitFor(() => assert.equal(desk.task(reply.taskId)?.execution.state, "done"), { timeout: 10000 });
  assert.deepEqual(fix(), mule.route[0]);
});
