import test from "node:test";
import assert from "node:assert/strict";
import { workspace } from "./browser.js";

test("A Task ends when the Gateway confirms it never sent it", async t => {
  const { north, page, openPage } = await workspace(t);
  const description = { type: "rover", commands: ["return-home"], reports: [], settings: [], limits: {} };
  await north.request({ type: "register", requestId: "register", asset: { name: "Scout", description, availableCommands: [] } });
  await openPage(`
    import { useEvents } from "./core";
    import { jobsOf, send } from "./work";
    import { describe } from "./describe";
    window.atlas = { useEvents, jobsOf, send, describe };
  `);
  await page.evaluate(async () => {
    await atlas.send({ type: "command", assetId: "A1", action: { command: "return-home" } });
    await atlas.send({ type: "cancel", taskId: "T1" });
  });
  const reply = await north.request({ type: "confirmUnsent", requestId: "drop", assetId: "A1", taskId: "T1" });
  assert.equal(reply.type, "accepted");
  await page.waitForFunction(() => atlas.useEvents.getState().some(e => e.type === "confirmedUnsent"));
  const { pending, job, event, history, activity } = await page.evaluate(() => {
    const events = atlas.useEvents.getState();
    const event = events.find(e => e.type === "confirmedUnsent");
    const task = id => "Return home " + id;
    return {
      pending: atlas.jobsOf(events.slice(0, events.indexOf(event)), "A1")[0],
      job: atlas.jobsOf(events, "A1")[0], event,
      history: atlas.describe(event, () => "", task),
      activity: atlas.describe(event, () => "Scout", task),
    };
  });
  assert.equal(pending.end, undefined);
  assert.deepEqual(job, { ...pending, end: "cancelled", endedAt: Date.parse(event.receivedAt) });
  assert.equal(history.text, "Return home T1 cancelled by North");
  assert.equal(activity.text, "Return home T1 for Scout cancelled by North");
});
