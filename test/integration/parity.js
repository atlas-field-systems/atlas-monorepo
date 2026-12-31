import { expect, same } from "../../simulator/lab.js";

export const button = (root, name) => root.getByRole("button", { name, exact: true });
// A stalled page can lose Core between Playwright's enabled check and pointerdown.
// Retry only a press that landed on a disabled button. Never repeat an unanswered command.
export async function clickButton(target) {
  const page = target.page();
  do {
    await page.evaluate(() => {
      window.pressedOff = false;
      addEventListener("pointerdown", e => window.pressedOff = !!e.target.closest("button:disabled"), { capture: true, once: true });
    });
    await target.click();
  } while (await page.evaluate(() => window.pressedOff));
}
export const tab = (page, name) => page.locator(".tab").filter({ hasText: name });
export const panel = (page, name) => clickButton(button(page.locator(".rail"), name));
export const place = p => p.latitude.toFixed(5) + ", " + p.longitude.toFixed(5);
export const history = page => page.locator(".pane:not([inert]) .history, .asset-side .history");
export const visible = (root, text) => root.getByText(text, { exact: true }).first().waitFor();
export async function reading(page, label, value, then = false) {
  const cell = page.getByRole("row", { name: new RegExp("^" + label + " ") }).locator(then ? ".then" : "td:first-of-type");
  await expect("Chrome " + label, () => cell.allTextContents(), [value]);
}
export async function select(page, name) {
  await tab(page, name).click();
  await visible(page.locator(".detail-head"), name);
}
export async function map(page, name) {
  await page.locator(".home-map a").click();
  await select(page, name);
}
// Drawing two terrain views in software can stall Chrome long enough to lose Core's heartbeat.
export async function operatorMaps(pages, name) {
  for (const page of pages) {
    await page.locator(".home-map a").click();
    await panel(page, "Layers");
    await page.getByLabel("3D terrain").uncheck();
    await page.getByLabel("Relief shading").uncheck();
    await panel(page, "Assets");
    await select(page, name);
  }
}
export async function draft(page, name, x = 830) {
  await page.locator("canvas.maplibregl-canvas").click({ button: "right", position: { x, y: 260 } });
  const point = await page.locator(".menu p").innerText();
  await page.getByRole("menuitem", { name: "Move " + name + " here" }).click();
  await visible(page.locator(".send"), point);
  return point;
}

export async function sendTogether(move, home) {
  // Click waits for each control to be enabled after a reconnect. Return home can rename Send.
  const submit = move.locator(".send").getByRole("button", { name: /^(Send|Add to queue)$/ });
  await Promise.all([clickButton(submit), clickButton(button(home, "Return home"))]);
}

export const fixes = asset => asset.record.flatMap(({ measurement: m }) => m?.report === "position" ? [m] : [])
  .sort((a, b) => a.measuredAt.localeCompare(b.measuredAt));

/** Drags a waiting Task above another. The page lets go of it when Core is lost, which a slow machine causes by freezing the page for over five seconds. Then this drags again. */
export async function drag(page, id, above) {
  const row = id => page.locator(`.task[data-task="${id}"]`), held = page.locator(".task[data-held=true]");
  for (let done = false; !done;) {
    await page.locator(`.task[data-task="${id}"][data-movable=true]`).waitFor();
    const from = await row(id).boundingBox(), to = await row(above).boundingBox();
    await page.mouse.move(from.x + 90, from.y + 12);
    await page.mouse.down();
    await page.mouse.move(to.x + 90, to.y + 6, { steps: 8 });
    done = await held.count() === 1;
    await page.mouse.up();
  }
}
export async function order(asset, ids, cancellations = []) {
  await expect(asset.name + " received work", () => asset.work && [asset.work.tasks.map(t => t.id), asset.work.cancellations], [ids, cancellations]);
}
export async function queue(page, ids, confirmed = ids) {
  const rows = page.locator(".task");
  await expect("Chrome queue order and confirmation", () => rows.evaluateAll(nodes => nodes.map(node =>
    [node.dataset.shared, node.querySelector("i").dataset.confirmed === "true"])),
  ids.map(id => ["task/" + id, confirmed.includes(id)]));
}

// Only inspect the last record for each ID since Chrome's most recent snapshot.
// DOM checks in the scenarios cover the way the page actually presents these.
function received(frames, kind, id) {
  const from = frames.findLastIndex(f => f.type === "snapshot");
  return frames.slice(from).flatMap(f => f.records?.[kind] ?? []).findLast(record =>
    (kind === "observations" ? record.measurement.sourceId + "." + record.measurement.thread : record.id) === id);
}
export async function browsers(desk, ...screens) {
  for (const kind of ["assets", "tasks", "features", "observations"]) {
    for (const record of desk.picture()[kind] ?? []) {
      const id = record.id ?? record.measurement.sourceId + "." + record.measurement.thread;
      for (const [i, screen] of screens.entries())
        await expect("Core to Chrome " + (i + 1) + " " + id, () => received(screen.frames, kind, id), record);
    }
  }
}

// Freeze at a quiet checkpoint. No Asset advances until the comparisons finish.
export async function parity(field, ...assets) {
  const { log, desk } = field;
  for (const { id, record, name } of assets) {
    const sent = record.filter(e => e.reportId);
    for (const packet of sent) {
      const label = name + " " + packet.reportId;
      const wire = () => log.find(e => e.frame?.reportId === packet.reportId)?.frame;
      await expect(label + " Asset to Gateway", () => {
        const { sequence, ...payload } = wire() ?? {};
        return payload;
      }, packet);
      await expect(label + " Gateway log", () => {
        const row = log.find(e => e.reportId === packet.reportId);
        return row && [row.assetId, row.event, row.reason];
      }, [id, packet.measurement ? "forwarded" : "confirmed", undefined]);
    }
    const receipts = field.diagnostics();
    for (const { reportId, update, measurement, queue } of sent) {
      const receipt = receipts.find(r => r.reportId === reportId);
      const time = measurement?.measuredAt ?? measurement?.observedAt ?? update?.eventTime ?? queue.effectiveAt;
      same(reportId + " Gateway to Core",
        [receipt?.assetId, receipt?.report, receipt?.measuredAt ?? receipt?.eventTime ?? receipt?.effectiveAt],
        [id, measurement?.report ?? (update ? "task" : "queue"), time]);
    }
    const trail = fixes({ record });
    await expect(name + " trail length", async () => (await desk.trail(id)).points.length, trail.length);
    same(name + " Asset to Core trail", (await desk.trail(id)).points.map(p => p.measurement), trail);
    const latest = new Map();
    for (const { measurement: m } of sent) {
      if (!m || m.report === "observation") continue;
      if (!latest.has(m.report) || latest.get(m.report).measuredAt <= m.measuredAt) latest.set(m.report, m);
    }
    await expect(name + " caught up", () => [desk.asset(id)?.contact.status, desk.asset(id)?.catchingUp], ["yes", false]);
    const live = desk.asset(id);
    same(name + " Asset to Core reports", new Map(live.reports.map(m => [m.report, m])), latest);
    const queue = sent.findLast(e => e.queue)?.queue;
    if (queue) same(name + " Asset to Core queue", live.queue, queue);
    const tasks = desk.picture().tasks?.filter(t => t.assetId === id) ?? [];
    for (const task of tasks) {
      const work = record.find(e => e.work?.tasks.some(t => t.id === task.id))?.work;
      if (work) same(name + " action " + task.id, work.tasks.find(t => t.id === task.id).action, task.action);
      const states = sent.flatMap(e => e.update?.taskId === task.id ? [e.update] : []).sort((a, b) => a.eventTime.localeCompare(b.eventTime));
      const last = states.at(-1);
      if (last) same(name + " outcome " + task.id, [task.execution.state, task.execution.eventTime], [last.state, last.eventTime]);
    }
    const activity = await desk.activity();
    const byTime = (a, b) => a.eventTime.localeCompare(b.eventTime);
    const changes = sent.filter(e => e.update).map(e => e.update).sort(byTime);
    same(name + " updates to activity", activity.filter(e => e.type === "task" && e.source === id).map(e => e.update), changes);
    const work = await desk.workHistory(id);
    same(name + " updates to work history", work.filter(d => d.type === "task").map(d => d.update), changes);
    const past = await desk.stateAt(id, new Date().toISOString());
    same(name + " live to history", past.asset, live);
    same(name + " live Tasks to history", past.tasks, tasks);
    for (const { measurement: m } of sent) {
      if (m?.report !== "observation") continue;
      const thread = await desk.sightings(id, m.thread);
      same(name + " sighting to history", thread.find(s => s.measurement.observedAt === m.observedAt)?.measurement, m);
      same(name + " region to history", desk.observation(id, m.thread), thread.at(-1));
    }
  }
}
