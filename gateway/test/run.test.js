import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { saved } from "./saved.js";
import { relay } from "./core-relay.js";
import { untilAsset } from "./fixture.js";
import { move } from "./work.js";

for (const mode of ["open", "normal"]) {
  for (const stopped of [false, true]) {
    test(`A new ${mode} Run clears both backlogs with North ${stopped ? "stopped" : "running"}`, async t => {
      const { desk, openDesk, start, scout, command, asset, instance, data, url } = await saved(t, mode === "normal");
      const network = await relay(t, url);
      const gateway = await start({ url: network.url });
      const rover = scout();
      const { run } = await rover.wait("assigned");
      await gateway.wait("forwarded");
      const id = await command();
      const cancel = await command();
      const before = await asset(a => a.queue?.taskIds.length === 2);
      const request = (type, values) => desk.request({ type, requestId: crypto.randomUUID(), ...values });
      const { inspection } = await request("inspectRun");
      assert.deepEqual(inspection.unfinished.map(t => t.id), [id, cancel]);
      await request("cancel", { taskId: cancel });
      await asset(() => desk.task(cancel).cancellation?.confirmedBy === "A1");
      rover.child.stdin.write("step");
      await asset(a => a.running?.reason);
      await request("setting", { assetId: "A1", setting: { setting: "pause", value: true } });
      await asset(a => a.reports.some(r => r.setting === "pause" && r.value));
      rover.child.stdin.write("hold");
      await rover.wait("holding");
      await request("setting", { assetId: "A1", setting: { setting: "pause", value: false } });
      await rover.wait(r => r.frame?.requestedSettings?.pause === false);
      network.stop();
      await gateway.wait("offline");
      rover.child.stdin.write("release without receipts");
      const resume = await rover.wait("setting");
      const frame = await gateway.wait(r => r.frame?.reportId === resume.reportId);
      await rover.wait(r => r.frame?.received === frame.frame.sequence);
      assert.ok(readdirSync(instance).some(n => n.startsWith("report-")));
      if (stopped) {
        gateway.child.kill("SIGKILL");
        await gateway.closed;
        await rover.wait("looking");
      }
      const old = rover.log.filter(r => r.reportId);
      assert.equal((await request("endRun", { run })).type, "accepted");
      desk.close();
      const archive = join(data, "archives", run, run + ".jsonl");
      const closed = readFileSync(archive);
      const fresh = await openDesk("west");
      assert.notEqual(fresh.run, run);
      if (stopped) {
        await start();
        rover.child.stdin.write("step");
      } else network.resume();
      const assigned = await rover.wait("assigned");
      assert.equal(assigned.run, fresh.run);
      const { assetId } = assigned;
      await rover.wait("queue");
      await rover.wait(r => r.frame?.received);
      rover.child.stdin.write("release");
      const current = await untilAsset(fresh, assetId, a => a.queue && !a.catchingUp);
      assert.deepEqual(current.description, before.description);
      assert.deepEqual(current.queue.taskIds, []);
      assert.deepEqual(current.requestedSettings, {});
      assert.deepEqual(current.reports, []);
      assert.deepEqual(fresh.picture().tasks, []);
      assert.ok(rover.log.some(r => r.event === "dropped"));
      const next = await fresh.request({ type: "command", requestId: "new", assetId, action: move });
      await untilAsset(fresh, assetId, a => a.queue?.taskIds.includes(next.taskId));
      const active = readFileSync(join(data, fresh.run + ".jsonl"), "utf8");
      for (const row of old) assert.ok(!active.includes(row.reportId) && !active.includes(row.at));
      assert.deepEqual(readFileSync(archive), closed);
    });
  }
}
