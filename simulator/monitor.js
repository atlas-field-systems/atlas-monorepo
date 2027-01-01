import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { setTimeout as delay } from "node:timers/promises";

const key = (...ids) => JSON.stringify(ids);
const position = asset => asset.reports.find(r => r.report === "position");

// The Gateway receives operational records without operator attribution.
function operational(item) {
  if (item.action) {
    const { id, assetId, action, execution } = item;
    return { id, assetId, action, execution };
  }
  const { id, name, description, contact, catchingUp, availability, requestedSettings,
    reports, wantedQueue, queue, running, routeOriginSince, staleWork } = item;
  return { id, name, description, contact, catchingUp, availability, requestedSettings,
    reports, wantedQueue, queue, running, routeOriginSince, staleWork };
}

// Keep source order within a participant. Across pipes, either side of a handoff can arrive first.
export function monitor({ record, errors }) {
  const reported = new Map(), pending = [], trails = new Map(), devices = new Map();
  const connected = name => !offline.has("core") && !offline.has("north") && !offline.has(name);
  function observe(source, id, value) {
    if (reported.has(id)) compare(source + " disagrees with Asset " + id, value, reported.get(id));
    else pending.push({ source, id, value });
  }
  const tasks = new Map(), work = new Map(), live = new Map();
  const packets = new Map(), wire = new Map(), forwarded = new Map(), receipts = new Map();
  const offline = new Set(), timings = [], screens = new Map();
  const declarations = new Map(), approvals = new Map(), firstWork = new Map();
  function accept(run, input, reply) {
    if (input?.type !== "command" || reply.type !== "accepted") return;
    const id = key(run, reply.taskId);
    approvals.set(id, { assetId: input.assetId, action: input.action });
    match(id);
  }
  function compare(label, actual, expected) {
    if (isDeepStrictEqual(actual, expected)) return;
    if (!errors.length) errors.push(new assert.AssertionError({ message: label, actual, expected }));
  }
  function match(id) {
    const task = tasks.get(id);
    if (!task) return;
    if (approvals.has(id))
      compare("Operator command changed for " + id, { assetId: task.assetId, action: task.action }, approvals.get(id));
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
    devices.set(key(assignment.run, assignment.assetId), name);
    for (const { id, action } of work?.tasks ?? []) {
      const task = key(assignment.run, id);
      if (!firstWork.has(task)) firstWork.set(task, connected(name) ? Date.now() : undefined);
      delivered(assignment, id, action);
    }
    for (const id of work?.cancellations ?? []) delivered(assignment, id);
    if (!packet) return;
    const { run, assetId } = assignment;
    if (packet.update) {
      const { taskId, eventTime, state, reason } = packet.update;
      delivered(assignment, taskId);
      reported.set(key(run, assetId, taskId, eventTime, state), { state, reason });
    }
    if (packet.measurement?.report === "position")
      reported.set(key(run, assetId, packet.measurement.measuredAt), packet.measurement.position);
    for (const id of packet.queue?.taskIds ?? []) delivered(assignment, id);
    packets.set(packet.reportId, { ...assignment, name, packet, at: sentAt, healthy: connected(name) && live.get(key(assignment.run, assignment.assetId))?.contact.status === "yes" });
  }
  function picture(source, run, records) {
    if (!source.startsWith("Chrome") && source !== "North") {
      const changes = records.tasks?.filter(t => screens.get(source)?.get(key(run, t.id)) !== t);
      record(source, { run, records: { ...records, tasks: changes } });
    }
    if (!screens.has(source)) screens.set(source, new Map());
    const seen = screens.get(source);
    for (const task of records.tasks ?? []) {
      const id = key(run, task.id);
      if (seen.get(id) === task) continue;
      const spec = live.get(key(run, task.assetId))?.description;
      if (spec) {
        const { command, position, altitude } = task.action;
        compare("Command not declared " + id, spec.commands.includes(command), true);
        const limit = spec.limits.maxAltitude;
        if (limit !== undefined && (position?.altitude ?? altitude) > limit)
          compare("Altitude exceeds Asset limit", position?.altitude ?? altitude, limit);
      }
      const original = seen.get(id) ?? tasks.get(id);
      if (original) {
        compare(source + " Task reassigned " + id, task.assetId, original.assetId);
        compare(source + " Task action changed " + id, task.action, original.action);
      }
      const { state, reason, eventTime } = task.execution ?? {};
      if (["running", "done", "failed"].includes(state) || task.cancellation?.confirmedBy === task.assetId)
        observe(source, key(run, task.assetId, task.id, eventTime, state), { state, reason });
      const healthy = connected(devices.get(key(run, task.assetId)));
      if (source === "client") {
        if (!original && !healthy) firstWork.set(id, undefined);
        tasks.set(id, task);
        match(id);
      }
      if (healthy && eventTime && eventTime !== seen.get(id)?.execution?.eventTime)
        timings.push({ source, handoff: key(run, task.assetId, task.id, task.execution.eventTime), observed: Date.now() });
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
        observe(source, handoff, fix.position);
        if (connected(devices.get(id))) timings.push({ source, handoff, observed: Date.now() });
      }
    }
  }
  function gateway(entry) {
    if (entry.frame?.reportId) {
      const { sequence, ...packet } = entry.frame;
      const prior = wire.get(packet.reportId);
      if (prior) compare("Changed report on retry " + packet.reportId, packet, prior);
      wire.set(packet.reportId, packet);
    }
    if (entry.reportId && ["confirmed", "forwarded"].includes(entry.event)) forwarded.set(entry.reportId, entry);
  }
  function control(action, run) {
    const { kind, link, rover } = action;
    if (kind === "addRover") declarations.set(rover.name, rover.description);
    const name = kind === "stopCore" || kind === "startCore" ? "core" : link?.rover ?? rover ?? "north";
    if (["cut", "detach", "disconnect", "stopGateway", "stopCore"].includes(kind)) {
      offline.add(name);
      for (const [id, p] of packets) if (!connected(p.name) && !forwarded.has(id)) p.healthy = false;
      for (const [id, task] of tasks) {
        const device = devices.get(key(run, task.assetId));
        if (!firstWork.has(id) && !connected(device)) firstWork.set(id, undefined);
      }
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
    const owed = [...packets.values()].filter(p => p.run === desk.run && connected(p.name));
    for (;;) {
      if (errors.length) throw errors[0];
      for (const receipt of diagnostics()) {
        if (!receipt.reportId || receipts.has(receipt.reportId)) continue;
        record("Core", receipt);
        receipts.set(receipt.reportId, receipt);
      }
      const missing = [];
      for (const id of tasks.keys()) if (!approvals.has(id)) missing.push({ id, last: "No accepted operator command" });
      for (const id of approvals.keys()) if (!tasks.has(id)) missing.push({ id, last: "Operator acceptance" });
      for (const { packet, assetId, run, healthy, at } of owed) {
        const { reportId: id, measurement, update, queue } = packet;
        const hop = forwarded.get(id), receipt = receipts.get(id);
        if (!wire.has(id) || !hop || !receipt) {
          missing.push({ id, assetId, report: measurement?.report ?? (queue ? "queue" : "task"), last: hop ? "Gateway forwarded" : wire.has(id) ? "Gateway received" : "Asset" });
          continue;
        }
        compare("IP report " + id, wire.get(id), packet);
        compare("Gateway assignment " + id, [hop.run, hop.assetId], [run, assetId]);
        compare("Core receipt " + id,
          [receipt.run, receipt.assetId, receipt.report, receipt.measuredAt ?? receipt.eventTime ?? receipt.effectiveAt],
          [run, assetId, measurement?.report ?? (queue ? "queue" : "task"),
            measurement?.measuredAt ?? measurement?.observedAt ?? update?.eventTime ?? queue.effectiveAt]);
        if (healthy && receipt.receivedAt >= hop.forwardedAt && !verified.has(id)) {
          verified.add(id);
          const received = Date.parse(hop.receivedAt);
          const handoff = update ? key(run, assetId, update.taskId, update.eventTime) : key(run, assetId, measurement?.measuredAt);
          timings.push({ id, handoff, toGatewayMs: received - at,
            gatewayMs: Date.parse(hop.forwardedAt) - received, toCoreMs: Date.parse(receipt.receivedAt) - Date.parse(hop.forwardedAt), at });
        }
      }
      const sources = viewers();
      if (connected("north") && desk.picture().gateways.length) sources.push("North");
      for (const source of sources) {
        const seen = screens.get(source);
        for (const item of [...desk.picture().assets, ...desk.picture().tasks ?? []]) {
          const other = seen?.get(key(desk.run, item.id));
          const view = source === "North" ? operational : value => value;
          if (!other || !isDeepStrictEqual(view(other), view(item))) missing.push({ source, stale: item.id });
        }
      }
      if (!missing.length && !work.size) break;
      if (performance.now() > deadline)
        assert.deepEqual([...missing, ...work.keys()], [], "Missing handoffs or authorization at recovery deadline");
      await delay(50);
    }
    for (const { source, id, value } of pending)
      compare(source + " disagrees with Asset " + id, value, reported.get(id));
    pending.length = 0;
    for (const asset of desk.picture().assets) {
      const id = key(desk.run, asset.id);
      const reports = owed.filter(p => p.assetId === asset.id).map(p => p.packet);
      // Recheck the entire Run, including fixes verified before the last outage.
      if (!trails.has(id)) trails.set(id, []);
      const fixes = trails.get(id);
      for (const { measurement } of reports)
        if (measurement?.report === "position") fixes.push(measurement);
      if (!fixes.length && !reports.length) continue;
      const trail = (await desk.trail(asset.id)).points.map(p => p.measurement);
      const byTime = Map.groupBy(trail, m => m.measuredAt);
      for (const fix of fixes) {
        const matches = byTime.get(fix.measuredAt) ?? [];
        if (!matches.some(m => isDeepStrictEqual(m, fix))) compare("Missing Position in Core trail " + id, matches, [fix]);
      }
      const changes = reports.flatMap(r => r.update ?? []);
      if (changes.length) {
        const updates = (await desk.workHistory(asset.id)).flatMap(e => e.update ?? []);
        for (const update of changes)
          if (!updates.some(u => isDeepStrictEqual(u, update))) compare("Missing Task history " + id, undefined, update);
      }
      for (const { measurement: m } of reports) {
        if (!m || m.report === "observation") continue;
        const current = asset.reports.find(r => r.report === m.report);
        if (m.measuredAt === current?.measuredAt) compare("Changed live report " + id, current, m);
        if (Date.parse(m.measuredAt) <= Date.now() && (!current || m.measuredAt > current.measuredAt))
          compare("Missing live report " + id, current, m);
      }
    }
    for (const [task, at] of firstWork) {
      if (!at) continue;
      const created = tasks.get(task)?.attribution.createdAt;
      if (created) record("work timing", { task, fromCoreMs: at - Date.parse(created) });
      firstWork.set(task, undefined);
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
  return { asset, picture, control, gateway, checkpoint, accept };
}
