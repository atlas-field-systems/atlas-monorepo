import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { setTimeout as delay } from "node:timers/promises";

const key = (...ids) => JSON.stringify(ids);
const position = asset => asset.reports.find(r => r.report === "position");

// Keep source order within a participant. Across pipes, either side of a handoff can arrive first.
export function monitor({ record, errors }) {
  const tasks = new Map(), work = new Map(), live = new Map();
  const packets = new Map(), wire = new Map(), forwarded = new Map(), receipts = new Map();
  const offline = new Set(), timings = [], screens = new Map();
  const declarations = new Map();
  function compare(label, actual, expected) {
    if (isDeepStrictEqual(actual, expected)) return;
    if (!errors.length) errors.push(new assert.AssertionError({ message: label, actual, expected }));
  }
  function match(id) {
    const task = tasks.get(id);
    if (!task) return;
    for (const { assetId, action } of work.get(id) ?? []) {
      compare("Work reached the wrong Asset for " + id, assetId, task.assetId);
      if (action) compare("Delivered action changed for " + id, action, task.action);
    }
    work.delete(id);
  }
  function delivered(assignment, taskId, action) {
    const id = key(assignment.run, taskId);
    if (!work.has(id)) work.set(id, []);
    work.get(id).push({ assetId: assignment.assetId, action });
    match(id);
  }
  function asset({ state, work, packet, sentAt }) {
    const { assignment, key: name } = state;
    if (!assignment) return;
    for (const { id, action } of work?.tasks ?? []) delivered(assignment, id, action);
    for (const id of work?.cancellations ?? []) delivered(assignment, id);
    if (!packet) return;
    if (packet.update) delivered(assignment, packet.update.taskId);
    for (const id of packet.queue?.taskIds ?? []) delivered(assignment, id);
    packets.set(packet.reportId, { ...assignment, name, packet, at: sentAt, healthy: !offline.size && live.get(key(assignment.run, assignment.assetId))?.contact.status === "yes" });
  }
  function picture(source, run, records) {
    if (source === "client" || source === "west") {
      const changes = records.tasks?.filter(t => screens.get(source)?.get(key(run, t.id)) !== t);
      record(source, { run, records: { ...records, tasks: changes } });
    }
    if (!screens.has(source)) screens.set(source, new Map());
    const seen = screens.get(source);
    for (const task of records.tasks ?? []) {
      const id = key(run, task.id);
      if (seen.get(id) === task) continue;
      if (source === "client") {
        tasks.set(id, task);
        match(id);
      }
      seen.set(id, task);
    }
    for (const a of records.assets ?? []) {
      const id = key(run, a.id);
      if (seen.get(id) === a) continue;
      const fix = position(a), before = position(seen.get(id) ?? { reports: [] });
      if (before && fix && before.measuredAt > fix.measuredAt)
        compare(source + " live Position went backwards " + id, fix, before);
      const spec = declarations.get(a.name);
      if (spec) compare("Declared capabilities changed for " + a.name, a.description, spec);
      for (const command of a.availability ?? [])
        compare("Undeclared command " + command, a.description.commands.includes(command), true);
      for (const m of a.reports) compare("Undeclared report " + m.report, a.description.reports.includes(m.report), true);
      if (source === "client") live.set(id, a);
      seen.set(id, a);
      if (fix && !isDeepStrictEqual(before, fix)) {
        const handoff = key(run, a.id, fix.measuredAt);
        if (!offline.size) timings.push({ source, handoff, observed: Date.now() });
      }
    }
  }
  function gateway(entry) {
    if (entry.frame?.reportId) wire.set(entry.frame.reportId, entry.frame);
    if (entry.reportId && ["confirmed", "forwarded"].includes(entry.event)) forwarded.set(entry.reportId, entry);
  }
  function control(action) {
    const { kind, link, rover } = action;
    if (kind === "addRover") declarations.set(rover.name, rover.description);
    const name = link?.rover ?? rover ?? "north";
    if (["cut", "detach", "disconnect", "stopGateway", "stopCore"].includes(kind)) {
      offline.add(name);
      for (const [id, p] of packets) if (!forwarded.has(id)) p.healthy = false;
    }
    if (["restore", "attach", "connect", "startGateway", "startCore"].includes(kind)) offline.delete(name);
    if (kind === "restart") {
      for (const [id, p] of packets) if (p.name === action.key && !wire.has(id)) packets.delete(id);
    }
    if (["restore", "connect", "attach", "startGateway"].includes(kind))
      record("recovery", { owed: [...packets.keys()].filter(id => !forwarded.has(id)) });
  }

  async function checkpoint(desk, diagnostics, viewers) {
    const deadline = performance.now() + 20000;
    const verified = new Set();
    const owed = [...packets.values()].filter(p => p.run === desk.run && !offline.has(p.name) && !offline.has("north"));
    for (;;) {
      if (errors.length) throw errors[0];
      for (const receipt of diagnostics()) {
        if (!receipt.reportId || receipts.has(receipt.reportId)) continue;
        record("Core", receipt);
        receipts.set(receipt.reportId, receipt);
      }
      const missing = [];
      for (const { packet, assetId, run, healthy, at } of owed) {
        const { reportId: id, measurement, update, queue } = packet;
        const hop = forwarded.get(id), receipt = receipts.get(id);
        if (!wire.has(id) || !hop || !receipt) {
          missing.push({ id, assetId, last: hop ? "Gateway forwarded" : wire.has(id) ? "Gateway received" : "Asset" });
          continue;
        }
        const { sequence, ...payload } = wire.get(id);
        compare("IP report " + id, payload, packet);
        compare("Gateway assignment " + id, [hop.run, hop.assetId], [run, assetId]);
        compare("Core receipt " + id,
          [receipt.run, receipt.assetId, receipt.report, receipt.measuredAt ?? receipt.eventTime ?? receipt.effectiveAt],
          [run, assetId, measurement?.report ?? (queue ? "queue" : "task"),
            measurement?.measuredAt ?? measurement?.observedAt ?? update?.eventTime ?? queue.effectiveAt]);
        if (healthy && receipt.receivedAt >= hop.forwardedAt && !verified.has(id)) {
          verified.add(id);
          const received = Date.parse(hop.receivedAt);
          timings.push({ id, handoff: key(run, assetId, measurement?.measuredAt), toGatewayMs: received - at,
            gatewayMs: Date.parse(hop.forwardedAt) - received, toCoreMs: Date.parse(receipt.receivedAt) - Date.parse(hop.forwardedAt), at });
        }
      }
      for (const { source, screen, page } of viewers) {
        if (!screen.connected || page.isClosed()) continue;
        const seen = screens.get(source);
        for (const item of [...desk.picture().assets, ...desk.picture().tasks ?? []]) {
          if (!isDeepStrictEqual(seen?.get(key(desk.run, item.id)), item)) missing.push({ source, stale: item.id });
        }
      }
      if (!missing.length && !work.size) break;
      if (performance.now() > deadline)
        assert.deepEqual([...missing, ...work.keys()], [], "Missing handoffs or authorization at recovery deadline");
      await delay(50);
    }
    for (const asset of desk.picture().assets) {
      const id = key(desk.run, asset.id);
      const reports = owed.filter(p => p.assetId === asset.id).map(p => p.packet);
      if (!reports.length) continue;
      const fixes = reports.map(r => r.measurement).filter(m => m?.report === "position")
        .sort((a, b) => a.measuredAt.localeCompare(b.measuredAt));
      const trail = (await desk.trail(asset.id)).points.map(p => p.measurement);
      const history = new Set(trail.map(m => JSON.stringify(m)));
      for (const fix of fixes) compare("Missing Position in Core trail " + id + " " + fix.measuredAt, history.has(JSON.stringify(fix)), true);
      for (const { measurement: m } of reports) {
        if (!m || m.report === "observation") continue;
        const current = asset.reports.find(r => r.report === m.report);
        if (Date.parse(m.measuredAt) <= Date.now() && (!current || m.measuredAt > current.measuredAt))
          compare("Missing live report " + id, current, m);
      }
      for (const task of desk.picture().tasks?.filter(t => t.assetId === asset.id) ?? []) {
        const { command, position, altitude } = task.action;
        compare("Command not declared " + task.id, asset.description.commands.includes(command), true);
        const limit = asset.description.limits.maxAltitude;
        if (limit !== undefined && (position?.altitude ?? altitude) > limit)
          compare("Altitude exceeds Asset limit", position?.altitude ?? altitude, limit);
      }
    }
    const starts = new Map(timings.filter(t => t.id).map(t => [t.handoff, t.at]));
    record("healthy timing", timings.flatMap(t => t.id ? [t] : starts.has(t.handoff)
      ? [{ ...t, fromAssetMs: t.observed - starts.get(t.handoff) }] : []));
    timings.length = 0;
    for (const { packet: { reportId } } of owed) {
      packets.delete(reportId);
      wire.delete(reportId);
      forwarded.delete(reportId);
    }
    if (errors.length) throw errors[0];
  }
  return { asset, picture, control, gateway, checkpoint };
}
