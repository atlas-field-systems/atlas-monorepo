import test from "node:test";
import assert from "node:assert/strict";
import { workspace } from "./browser.js";

const description = { type: "rover", commands: ["return-home"], reports: [], settings: [], limits: {} };
const work = `
  import { desk, useActivity, usePicture } from "./core";
  import { timingsOf } from "./work";
  import { describe } from "./describe";
  const { send } = desk;
  const jobs = () => [...timingsOf(useActivity.getState().byAsset.get("A1") ?? [], usePicture.getState().work.get("A1") ?? []).values()];
  const command = doItNow => send({ type: "command", assetId: "A1", action: { command: "return-home" }, ...(doItNow && { doItNow }) });
  window.atlas = { desk, jobs, send, command, useActivity, describe };
`;

async function scout(t, panels = "") {
  const field = await workspace(t);
  await field.north.request({ type: "register", requestId: "register", asset: { name: "Scout", description, availableCommands: [] } });
  await field.openPage(work + panels);
  return field;
}

async function execution(north, taskId, state, eventTime, reason) {
  const reply = await north.request({ type: "task", assetId: "A1", requestId: crypto.randomUUID(), reportId: crypto.randomUUID(),
    update: { taskId, state, eventTime, ...(reason && { reason }) } });
  assert.equal(reply.type, "accepted");
}

test("A Task ends when the Gateway confirms it never sent it", async t => {
  const { north, page } = await scout(t);
  await page.evaluate(async () => {
    await atlas.command();
    await atlas.send({ type: "cancel", taskId: "T1" });
  });
  await page.waitForFunction(() => atlas.useActivity.getState().events.some(e => e.type === "cancelRequested"));
  const pending = await page.evaluate(() => atlas.jobs()[0]);
  assert.equal(pending.end, undefined);

  const reply = await north.request({ type: "confirmUnsent", requestId: "drop", assetId: "A1", taskId: "T1" });
  assert.equal(reply.type, "accepted");
  await page.waitForFunction(() => atlas.useActivity.getState().events.some(e => e.type === "confirmedUnsent"));
  const { job, event, history, activity } = await page.evaluate(() => {
    const event = atlas.useActivity.getState().events.find(e => e.type === "confirmedUnsent");
    const task = id => "Return home " + id;
    return {
      job: atlas.jobs()[0], event,
      history: atlas.describe(event, () => "", task),
      activity: atlas.describe(event, () => "Scout", task),
    };
  });
  assert.deepEqual(job, { ...pending, end: "cancelled", endedAt: Date.parse(event.receivedAt) });
  assert.equal(history.text, "Return home T1 cancelled by North");
  assert.equal(activity.text, "Return home T1 for Scout cancelled by North");
});

test("Live and fresh Task timelines keep the confirmed outcome and earlier steps after a conflicting report", async t => {
  const { north, page, openPage } = await scout(t);
  await page.evaluate(() => atlas.command());
  const queued = new Date().toISOString();
  await north.request({ type: "queue", requestId: "queue", reportId: "queued", assetId: "A1", queue: { effectiveAt: queued, taskIds: ["T1"] } });
  const started = new Date().toISOString();
  await execution(north, "T1", "running", started);
  const ended = new Date().toISOString();
  await execution(north, "T1", "done", ended);
  await page.waitForFunction(() => atlas.jobs()[0]?.end === "done");
  await execution(north, "T1", "failed", started, "Blocked");
  for (const fresh of [false, true]) {
    if (fresh) await openPage(work);
    await page.waitForFunction(() => atlas.useActivity.getState().events.some(e => e.type === "task" && e.update.state === "failed"));
    const job = await page.evaluate(() => atlas.jobs()[0]);
    assert.deepEqual([job.end, job.endedAt, job.reason, job.queuedAt, job.startedAt],
      ["done", Date.parse(ended), undefined, Date.parse(queued), Date.parse(started)]);
  }
});

test("Live and fresh views include unsent work cancelled by an offline replacement", async t => {
  const { north, page, openPage } = await scout(t);
  north.close();
  await page.waitForFunction(() => atlas.desk.gateway("G1").contact.status === "no");
  await page.evaluate(async () => { await atlas.command(); await atlas.command(true); });
  for (const fresh of [false, true]) {
    if (fresh) await openPage(work);
    await page.waitForFunction(() => atlas.useActivity.getState().events.some(e => e.type === "taskRequested" && e.task.id === "T2"));
    const [cancelled, replacement] = await page.evaluate(() => atlas.jobs());
    const ended = await page.evaluate(() => atlas.desk.task("T1").execution.eventTime);
    assert.deepEqual([cancelled.end, cancelled.endedAt, cancelled.startedAt, replacement.end],
      ["cancelled", Date.parse(ended), undefined, undefined]);
  }
});

test("Queue and System mark unfinished work stale until contact returns, including work outside both queues", async t => {
  const { north, page } = await scout(t, `
    import { createRoot } from "react-dom/client";
    import { useAsset } from "./core";
    import { Queue } from "./panels/queue";
    import { System } from "./panels/system";
    function Panels() { return <><Queue asset={useAsset("A1")} /><System view={{}} /></>; }
    createRoot(document.querySelector(".boot")).render(<Panels />);
  `);
  const contact = status => north.request({ type: "contact", requestId: status, assetId: "A1", status });
  await contact("yes");
  await page.evaluate(async () => { await atlas.command(); await atlas.command(); });
  // T2 displaces T1 before the queue report. A simultaneous omission would keep T1 wanted.
  const start = Date.now();
  await execution(north, "T1", "running", new Date(start).toISOString());
  await execution(north, "T2", "running", new Date(start + 1).toISOString());
  await north.request({ type: "queue", requestId: "queue", reportId: "queued", assetId: "A1",
    queue: { effectiveAt: new Date(start + 2).toISOString(), taskIds: ["T2"] } });
  const confirmed = page.locator('[data-task="T2"] i[data-confirmed="true"]');
  await confirmed.waitFor();
  await contact("no");
  await page.waitForFunction(() => atlas.desk.asset("A1").staleWork?.taskIds.length === 2);
  const queue = page.locator("section").filter({ has: page.getByRole("heading", { name: "Queue" }) });
  const displaced = page.locator(".work-row").filter({ hasText: "T1" });
  assert.equal(await queue.locator('[data-task="T1"]').count(), 0);
  assert.match(await queue.locator(".queue-head").innerText(), /stale/i);
  assert.equal(await confirmed.count(), 0);
  assert.match(await queue.locator('[data-task="T2"]').innerText(), /stale/i);
  assert.match(await displaced.innerText(), /stale/i);
  await displaced.getByRole("button", { name: "Cancel" }).click();
  await displaced.getByText("Cancelling").waitFor();
  assert.match(await displaced.innerText(), /stale/i);
  await contact("yes");
  await page.waitForFunction(() => !atlas.desk.asset("A1").staleWork);
  await confirmed.waitFor();
  assert.doesNotMatch(await queue.innerText(), /stale/i);
  assert.doesNotMatch(await displaced.innerText(), /stale/i);
  assert.match(await displaced.innerText(), /Cancelling/);
});
