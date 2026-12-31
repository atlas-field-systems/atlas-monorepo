// Can an agent load the same starting world with different Core assignments?
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lab, expect } from "../../test/integration/lab.js";
import { order, parity } from "../../test/integration/parity.js";

test("Load the same two-rover setup into fresh Runs with different registration order", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "playground-"));
  t.after(() => rmSync(folder, { recursive: true }));
  const file = join(folder, "two-rovers.json");
  writeFileSync(
    file,
    JSON.stringify({
      gateway: "North",
      assets: [
        { key: "lead", name: "Scout", position: { latitude: 35.9, longitude: -81.88 } },
        { key: "support", name: "Mule", position: { latitude: 35.91, longitude: -81.88 } },
      ],
    }),
  );
  const assignments = [];
  for (const reverse of [false, true]) {
    await t.test(reverse ? "Support connects first" : "Lead connects first", async (child) => {
      const setup = JSON.parse(readFileSync(file, "utf8"));
      const field = await lab(child);
      await field.startGateway();
      const { desk } = field;
      assert.equal(desk.picture().gateways[0].name, setup.gateway);
      const actors = new Map();
      for (const asset of reverse ? setup.assets.reverse() : setup.assets) {
        const actor = await field.asset(asset.name);
        actors.set(asset.key, actor);
        await actor.do("position", asset.position);
        await actor.receipt();
      }
      const lead = actors.get("lead"),
        support = actors.get("support");
      assignments.push(lead.id);
      const reply = await desk.request({
        type: "command",
        requestId: "home",
        assetId: lead.id,
        action: { command: "return-home" },
      });
      assert.equal(reply.type, "accepted");
      await order(lead, [reply.taskId]);
      await lead.do("confirm");
      await lead.do("start");
      const task = () => desk.task(reply.taskId).execution?.state;
      await expect("Started", task, "running");
      await lead.receipt();
      await lead.do("disconnect");
      await expect("Lead lost", () => desk.asset(lead.id).contact.status, "no");
      await lead.do("fail", "Wheel stuck");
      await support.do("position", { latitude: 35.92, longitude: -81.88 });
      await expect("Support kept moving", () => desk.asset(support.id).reports[0]?.position.latitude, 35.92);
      assert.equal(task(), "running");
      await lead.do("reconnect");
      await expect("Failure caught up", task, "failed");
      await parity(field, lead, support);
      console.log({
        lead: lead.id,
        task: task(),
        support: support.id,
        contact: desk.asset(support.id).contact.status,
      });
    });
  }
  assert.deepEqual(assignments, ["A1", "A2"]);
});
