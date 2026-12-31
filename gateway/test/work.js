import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { field, launch, untilAsset } from "./fixture.js";

export const move = { command: "move-to", position: { latitude: 35.00004, longitude: -81 } };
export const home = { command: "return-home" };

export async function work(t) {
  const { desk, file, gateway, data } = await field(t);
  const east = await desk("east");
  const rovers = [];
  async function start() {
    const rover = launch(t, "--import", "./test/wire.js", "--import", "./test/drive.js",
      "dist/atlas-rover.mjs", "--file", file);
    rovers.push(rover);
    assert.equal((await rover.wait("assigned")).assetId, "A1");
    await untilAsset(east, "A1", a => a.reports.some(r => r.report === "position"));
    return rover;
  }
  const rover = await start();
  async function send(type, values) {
    const reply = await east.request({
      type, requestId: crypto.randomUUID(), ...type !== "cancel" && { assetId: "A1" }, ...values,
    });
    assert.equal(reply.type, "accepted", reply.reason);
    return reply.taskId;
  }
  const command = (action, doItNow = false) => send("command", { action, ...doItNow && { doItNow } });
  const pause = value => send("setting", { setting: { setting: "pause", value } });
  const asset = matches => untilAsset(east, "A1", matches);
  function state(id, expected) {
    const task = east.task(id);
    if (task.execution.state === expected) return Promise.resolve(task);
    return new Promise(resolve => {
      const stop = east.watchTask(id, update => {
        if (update.execution.state === expected) {
          stop();
          resolve(update);
        }
      });
    });
  }
  function frames(to) {
    const logs = to === "gateway" ? gateway.log : rovers.flatMap(r => r.log);
    return logs.filter(row => row.event === "wire" && row.to === to);
  }
  const wire = to => frames(to).map(row => row.frame);
  const received = to => frames(to).map(({ at, frame }) => ({ at, frame }));
  async function evidence(name) {
    const history = await east.workHistory("A1");
    const dir = process.env.ATLAS_EVIDENCE ?? "dist/checks/work";
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name + ".json"), JSON.stringify({
      toRover: received("rover"), toGateway: received("gateway"), core: east.picture(), history,
      rovers: rovers.map(r => r.log.filter(row => row.event !== "wire")),
    }, null, 2) + "\n");
  }
  return { east, desk, gateway, data, rover, start, send, command, pause, asset, state, wire, evidence };
}
