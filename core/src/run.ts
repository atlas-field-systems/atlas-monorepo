import { activeRun } from "./active.js";
import { regionFor, terrainRegion, validGeometry, type HeightAt } from "./regions.js";
import { isUtf8 } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import { access } from "./access.js";
import {
  appendFileSync,
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  isActivityEvent,
  isEntry,
  type Api,
  type AssetRecord as Asset,
  type AssetReport,
  type Availability,
  type GatewayRecord,
  type Records,
  type Reply,
} from "@atlas-field-systems/api";

export const controlDenied = "This Plugin needs permission to control Assets.";
const actions = {
  "move-to": "move to a destination",
  takeoff: "take off",
  "return-home": "return home",
  land: "land",
};

function credit(actor: Api["Contributor"]) {
  return actor.kind === "interface" ? (actor.username ?? actor.id) : actor.id;
}

function unsupported(available: Availability, declared: Availability) {
  return available.find((command) => !declared.includes(command));
}

// Allow small clock differences, but never let a large jump pin the live marker.
const positionClockAllowanceMs = 5_000;

function applyReport(asset: Asset, measurement: AssetReport, receivedAt: string) {
  if (
    measurement.report === "position" &&
    Date.parse(measurement.measuredAt) - Date.parse(receivedAt) > positionClockAllowanceMs
  )
    return false;

  const index = asset.reports.findIndex((current) =>
    measurement.report === "setting"
      ? current.report === "setting" && current.setting === measurement.setting
      : current.report === measurement.report,
  );
  if (index === -1) asset.reports.push(measurement);
  else if (asset.reports[index].measuredAt <= measurement.measuredAt)
    asset.reports[index] = measurement;
  else return false;
  return true;
}

type Task = Api["AttributedTask"];

function unfinished(task: Task) {
  return waiting(task) || task.execution.state === "running";
}

function applyCancellation(
  asset: Asset,
  tasks: Map<string, Task>,
  entry: Api["CancelRequested"] | Api["TaskRequested"],
) {
  if (!entry.targets) return [];
  const { actor, decidedAt } = entry;
  const changed = entry.targets.map(({ taskId, confirmedBy }) => {
    const task = tasks.get(taskId)!;
    const updated: Task = {
      ...task,
      cancellation: {
        requestedBy: credit(actor),
        requestedAt: decidedAt,
        ...(confirmedBy && { confirmedBy, confirmedAt: decidedAt }),
      },
      execution: confirmedBy
        ? { state: "cancelled", eventTime: decidedAt, cancelRequested: false }
        : { ...task.execution, cancelRequested: true },
    };
    tasks.set(taskId, updated);
    return updated;
  });
  asset.wantedQueue = asset.wantedQueue.filter((id) => unfinished(tasks.get(id)!));
  return changed;
}

function applyRequest(asset: Asset, tasks: Map<string, Task>, entry: Api["TaskRequested"]) {
  const changed = applyCancellation(asset, tasks, entry);
  const { task } = entry;
  tasks.set(task.id, task);
  asset.wantedQueue.push(task.id);
  return [...changed, task];
}

function waiting(task: Task) {
  return task.execution.state === "pending" || task.execution.state === "queued";
}

function ordered(asset: Asset, tasks: Map<string, Task>, ids: string[]) {
  const order = ids.filter((id) => waiting(tasks.get(id)!));
  if (asset.running) order.unshift(asset.running.taskId);
  return order;
}

function applyTask(
  asset: Asset,
  tasks: Map<string, Task>,
  update: Api["TaskReceived"]["update"],
  source = asset.id,
) {
  const { taskId, ...execution } = update;
  const confirmedBy = update.state === "running" ? undefined : source;
  const task = tasks.get(taskId)!;
  if (!unfinished(task)) return [];
  const updated: Task = {
    ...task,
    execution: { ...execution, cancelRequested: !confirmedBy && task.execution.cancelRequested },
    ...(confirmedBy &&
      task.cancellation && {
        cancellation: { ...task.cancellation, confirmedBy, confirmedAt: update.eventTime },
      }),
  };
  tasks.set(taskId, updated);
  if (update.state === "running") {
    if (asset.running && asset.running.taskId !== taskId)
      asset.wantedQueue = asset.wantedQueue.filter((id) => id !== asset.running!.taskId);
    asset.running = { ...update, state: "running" };
    asset.queue ??= { effectiveAt: update.eventTime, taskIds: [] };
  } else {
    // The next Task can start in the same millisecond the previous one finishes.
    if (
      asset.running &&
      (asset.running.taskId === taskId ||
        (update.state === "done" && asset.running.eventTime < update.eventTime))
    )
      delete asset.running;
    asset.wantedQueue = asset.wantedQueue.filter((id) => id !== taskId);
  }
  if (asset.queue) asset.queue.taskIds = ordered(asset, tasks, asset.queue.taskIds);
  return [updated];
}

function confirmUnsent(asset: Asset, tasks: Map<string, Task>, entry: Api["ConfirmedUnsent"]) {
  return applyTask(
    asset,
    tasks,
    {
      taskId: entry.taskId,
      state: "cancelled",
      eventTime: entry.receivedAt,
    },
    entry.actor.id,
  );
}

function applyQueue(asset: Asset, tasks: Map<string, Task>, queue: Api["QueueReceived"]["queue"]) {
  const changed: Task[] = [];
  const { running } = asset;
  if (running && running.eventTime < queue.effectiveAt && !queue.taskIds.includes(running.taskId))
    delete asset.running;
  asset.queue = { ...queue, taskIds: ordered(asset, tasks, queue.taskIds) };
  for (const id of queue.taskIds) {
    const task = tasks.get(id)!;
    if (task.execution.state !== "pending") continue;
    const updated: Task = {
      ...task,
      execution: { ...task.execution, state: "queued", eventTime: queue.effectiveAt },
    };
    tasks.set(id, updated);
    changed.push(updated);
  }
  return changed;
}

type WorkReport = Api["TaskReceived"] | Api["QueueReceived"];
type WorkChange =
  | WorkReport
  | Api["ConfirmedUnsent"]
  | Api["CancelRequested"]
  | Api["Reordered"]
  | Api["TaskRequested"];

type TimedChange = Api["ActivityEvent"] | Api["WorkDecision"];

function eventTime(change: TimedChange) {
  if (change.type === "measured") return change.measurement.measuredAt;
  if (change.type === "jobReported") return change.job.execution.eventTime;
  if (change.type === "task") return change.update.eventTime;
  if (change.type === "queue") return change.queue.effectiveAt;
  return "decidedAt" in change ? change.decidedAt : change.receivedAt;
}

function byEventTime(a: TimedChange, b: TimedChange) {
  return eventTime(a).localeCompare(eventTime(b));
}

function byWorkTime(a: WorkReport, b: WorkReport) {
  const time = byEventTime(a, b);
  if (time || a.type === b.type) return time;
  // Let a queue clear an older head before a new Task starts in the same millisecond.
  return a.type === "queue" ? -1 : 1;
}

// Rebuild the requested order and cancellation evidence known at this instant.
// Then overlay Asset reports in event order, including outcomes predating a request.
function reconcile(asset: Asset, changes: WorkChange[], at?: string) {
  const tasks = new Map<string, Task>();
  const reports: WorkReport[] = [];
  const outcomes = new Set<string>();
  asset.wantedQueue = [];
  delete asset.running;
  delete asset.queue;
  for (const change of changes) {
    // Only the first accepted outcome is authoritative, even for historical reads.
    if (change.type === "task" && change.update.state !== "running") {
      if (outcomes.has(change.update.taskId)) continue;
      outcomes.add(change.update.taskId);
    }
    if (at && eventTime(change) > at) continue;
    switch (change.type) {
      case "taskRequested":
        applyRequest(asset, tasks, change);
        break;
      case "cancelRequested":
        applyCancellation(asset, tasks, change);
        break;
      case "confirmedUnsent":
        confirmUnsent(asset, tasks, change);
        break;
      case "reordered": {
        // A late report can restore a Task the operator couldn't see at reorder time.
        const included = new Set(change.wantedQueue);
        let next = 0;
        asset.wantedQueue = asset.wantedQueue.map((id) =>
          included.has(id) ? change.wantedQueue[next++] : id,
        );
        break;
      }
      default:
        reports.push(change);
    }
  }
  applyWorkReports(asset, tasks, reports);
  if (asset.running) {
    // Promote the current Task without dropping wanted Tasks awaiting an outcome.
    const { taskId } = asset.running;
    asset.wantedQueue = [taskId, ...asset.wantedQueue.filter((id) => id !== taskId)];
  }
  return tasks;
}

function applyWorkReports(asset: Asset, tasks: Map<string, Task>, reports: WorkReport[]) {
  // A Position measured during Return home cannot locate the Asset after it stops.
  // Until the outcome arrives, follow changes of running Task, including queue omissions.
  const unresolvedReturns = new Set<string>();
  delete asset.routeOriginSince;
  for (const report of reports.sort(byWorkTime)) {
    const previous = asset.running?.taskId;
    if (report.type === "task") {
      const { taskId, state, eventTime } = report.update;
      if (!tasks.has(taskId)) continue;
      const [task] = applyTask(asset, tasks, report.update);
      if (!task) continue;
      if (task.action.command === "return-home") {
        if (state === "running") {
          unresolvedReturns.add(taskId);
          continue;
        }
        // A late cancellation for a displaced return leaves the newer route intact.
        const ran = unresolvedReturns.delete(taskId);
        if (state === "done" || previous === taskId || (!ran && asset.catchingUp))
          asset.routeOriginSince = eventTime;
      } else if (unresolvedReturns.size && state === "done") asset.routeOriginSince = eventTime;
    } else {
      applyQueue(asset, tasks, {
        ...report.queue,
        taskIds: report.queue.taskIds.filter((id) => tasks.has(id)),
      });
    }
    if (unresolvedReturns.size && previous !== asset.running?.taskId)
      asset.routeOriginSince = eventTime(report);
  }
}

function markStale(asset: Asset, tasks: Map<string, Task>) {
  if (asset.contact.status === "no") {
    asset.staleWork = {
      queues: true,
      taskIds: [...tasks.values()]
        .filter((task) => task.assetId === asset.id && unfinished(task))
        .map((task) => task.id),
    };
  } else delete asset.staleWork;
}

function finishArchive(data: string, run: string) {
  const folder = join(data, "archives", run);
  mkdirSync(folder, { recursive: true });
  const uploads = join(data, "uploads");
  if (existsSync(uploads)) renameSync(uploads, join(folder, "uploads"));
  const log = run + ".jsonl";
  renameSync(join(data, log), join(folder, log));
}

function parseEntry(line: string) {
  const entry: unknown = JSON.parse(line);
  if (!isEntry(entry)) throw Error("Invalid Run entry");
  return entry;
}

function incompleteEntry(line: string) {
  try {
    parseEntry(line);
    return false;
  } catch (error) {
    // V8 reports either unexpected EOF or the position where parsing stopped.
    // Only recover an unfinished object when the parser reached the very end.
    if (
      error instanceof SyntaxError &&
      line.startsWith("{") &&
      (error.message === "Unexpected end of JSON input" ||
        error.message.endsWith(`at position ${line.length} (line 1 column ${line.length + 1})`))
    )
      return true;
    throw error;
  }
}

function saveIncompleteEntry(data: string, run: string, bytes: Buffer, recoveredAt: string) {
  const keptBytes = bytes.lastIndexOf("\n") + 1;
  const tail = bytes.subarray(keptBytes);
  const evidence = run + ".incomplete-" + randomUUID();
  writeFileSync(join(data, evidence), tail, { flag: "wx", flush: true, mode: 0o600 });
  const trace = {
    type: "incompleteEntrySaved",
    run,
    recoveredAt,
    keptBytes,
    savedBytes: tail.length,
    evidence,
  };
  // An interrupted diagnostic must not swallow the recovery record.
  const diagnostics = openSync(join(data, "diagnostics.log"), "a+");
  try {
    const { size } = fstatSync(diagnostics);
    const last = Buffer.alloc(1);
    if (size) readSync(diagnostics, last, 0, 1, size - 1);
    const separator = size && last[0] !== 10 ? "\n" : "";
    appendFileSync(diagnostics, separator + JSON.stringify(trace) + "\n");
    fsyncSync(diagnostics);
  } finally {
    closeSync(diagnostics);
  }
  // Persist both directory entries before removing any bytes from the log.
  const directory = openSync(data, "r");
  try {
    fsyncSync(directory);
  } finally {
    closeSync(directory);
  }
  truncateSync(join(data, run + ".jsonl"), keptBytes);
}

function resumeRun(data: string) {
  const run = activeRun(data);
  if (!run) return;
  const bytes = readFileSync(join(data, run + ".jsonl"));
  const lines = bytes.toString().split("\n");
  const tail = lines.at(-1)!;
  const torn = tail !== "" && lines.length > 1 && incompleteEntry(tail);
  if (!isUtf8(bytes)) {
    if (!torn) throw Error("Invalid UTF-8 in Run log");
    // Streaming permits a split final character but rejects malformed bytes before it.
    new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: true });
  }
  if (!tail || torn) lines.pop();
  if (parseEntry(lines.at(-1)!).type !== "ended") {
    return { run, lines, tornLog: torn ? bytes : undefined, missingNewline: tail !== "" && !torn };
  }
  if (torn) throw Error("Unexpected data after Run end");
  finishArchive(data, run);
}

export function openRun(
  data: string,
  mode: Api["RunMode"],
  clock: () => Date,
  send: (records: Records, lateReport?: Api["LateReport"]) => void,
  heightAt?: HeightAt,
  initialAdmin?: Api["Login"],
  restarting = true,
) {
  const now = () => clock().toISOString();
  const startedAt = now();
  const active = resumeRun(data);
  const run = active?.run ?? startedAt;
  const path = join(data, run + ".jsonl");
  const uploads = join(data, "uploads");
  mkdirSync(uploads, { recursive: true });
  const db = new DatabaseSync(join(data, "atlas.sqlite"));
  db.exec("CREATE TABLE IF NOT EXISTS counters(kind TEXT PRIMARY KEY, last INTEGER NOT NULL)");
  const next = db.prepare(
    "INSERT INTO counters VALUES (?,1) ON CONFLICT(kind) DO UPDATE SET last=last+1 RETURNING last",
  );
  function id(kind: "J" | "P" | "G" | "A" | "T" | "M" | "F") {
    return kind + String(next.get(kind)!.last);
  }

  const tasks = new Map<string, Task>();
  const assetSources = new Map<string, string>();
  const objects = new Map<string, Api["FileEvent"]["object"]>();
  let area: Api["OperatingArea"] | undefined;
  // The active log owns progress. Carry the last value into the next Run at archive time.
  db.exec("CREATE TABLE IF NOT EXISTS operatingArea(id INTEGER PRIMARY KEY, value TEXT NOT NULL)");
  if (!active) {
    const saved = db.prepare("SELECT value FROM operatingArea WHERE id=1").get();
    if (saved) area = JSON.parse(String(saved.value));
  }
  const features = new Map<string, Api["FeatureEvent"][]>();
  const terrain = new AbortController();
  const threads = new Map<
    string,
    { latest: Api["Sighting"]; sightings: Map<string, Api["Sighting"]> }
  >();
  const lastThread = new Map<string, number>();
  const sent = new Set<string>();
  const handedOff = new Set<string>();
  const activity: Api["ActivityEvent"][] = [];
  const devices = new Map<string, Api["Device"]>();
  const pendingManagement = new Map<string, Api["ManagementEvent"]>();
  const openGrants = new Set<string>();
  const control = (pluginId: string) => ({
    pluginId,
    mayCommandAssets: auth ? auth.mayCommandAssets(pluginId) : openGrants.has(pluginId),
  });
  type Job = Api["JobEvent"]["job"];
  const resultsByJob = new Map<string, Api["WorkingResults"]>();
  const jobs = new Map<string, Job>();
  const ongoing = new Set<string>();
  function unfinishedJob(job: Job) {
    return job.execution.state === "pending" || job.execution.state === "running";
  }
  function pendingAndRunning(pluginId: string) {
    return [...jobs.values()]
      .filter((job) => job.pluginId === pluginId && unfinishedJob(job))
      .map(liveJob);
  }
  function liveJob(job: Job) {
    const stale = unfinishedJob(job) && plugins.get(job.pluginId)!.contact.status === "no";
    return { ...job, stale };
  }
  const plugins = new Map<string, NonNullable<Records["plugins"]>[number]>();
  db.exec(
    "CREATE TABLE IF NOT EXISTS installations(hash BLOB PRIMARY KEY, run TEXT NOT NULL, pluginId TEXT NOT NULL)",
  );
  const gateways = new Map<string, GatewayRecord>();
  const history = new Map<
    string,
    {
      registration: Api["AssetRegistered"];
      work: WorkChange[];
      decisions: Api["WorkDecision"][];
      verdict: Asset["contact"];
      connections: (Api["Connected"] | Api["Disconnected"] | Api["Started"])[];
      changes: (
        | Api["BacklogReceived"]
        | Api["ContactReceived"]
        | Api["AvailabilityReceived"]
        | Api["SettingRequested"]
        | Api["Measured"]
      )[];
    }
  >();
  const assets = new Map<string, Asset>();
  function publish(records: Records, lateReport?: Api["LateReport"]) {
    for (const asset of records.assets) markStale(asset, tasks);
    send(records, lateReport);
  }
  function writeEntry(entry: Api["Entry"]) {
    if (!isEntry(entry)) throw Error("Invalid Run entry");
    appendFileSync(path, JSON.stringify(entry) + "\n");
  }
  function append(entry: Api["Entry"]) {
    writeEntry(entry);
    index(entry);
  }
  function index(entry: Api["Entry"]) {
    if ("area" in entry && entry.area) area = entry.area;
    if (entry.type === "refined") {
      const timeline = threads.get(entry.sourceId + "." + entry.thread)!;
      timeline.sightings.get(entry.observedAt)!.region = entry.region;
      return;
    }
    if (entry.type === "observed") {
      const { measurement, region, receivedAt } = entry;
      const { sourceId, thread, observedAt } = measurement;
      const key = sourceId + "." + thread;
      lastThread.set(sourceId, Math.max(lastThread.get(sourceId) ?? 0, thread));
      const sighting = { measurement, region, receivedAt };
      const timeline = threads.get(key) ?? { latest: sighting, sightings: new Map() };
      timeline.sightings.set(observedAt, sighting);
      if (timeline.latest.measurement.observedAt <= observedAt) timeline.latest = sighting;
      threads.set(key, timeline);
      return;
    }
    if (entry.type === "dispatched") sent.add(entry.taskId);
    else if (entry.type === "jobResultsReplaced") {
      const { results, ...summary } = entry;
      resultsByJob.set(entry.job.id, results);
      activity.push(summary);
    } else if (isActivityEvent(entry))
      activity.push(entry.type === "registered" ? structuredClone(entry) : entry);
    if (entry.type === "fileUploaded" && entry.source !== "core")
      assetSources.set(entry.object.id, entry.source);
    if (entry.type === "jobStarted") {
      const { id, pluginId, type } = entry.job;
      const declaration = plugins.get(pluginId)!.pluginJobTypes.find((item) => item.type === type);
      if (declaration?.mode === "ongoing") ongoing.add(id);
    }
    if ("job" in entry) jobs.set(entry.job.id, entry.job);
    if ("object" in entry) objects.set(entry.object.id, entry.object);
    if ("feature" in entry) {
      const timeline = features.get(entry.feature.id) ?? [];
      timeline.push(entry);
      features.set(entry.feature.id, timeline);
    }
    if (entry.type === "pluginControl" && mode === "open") {
      if (entry.mayCommandAssets) openGrants.add(entry.pluginId);
      else openGrants.delete(entry.pluginId);
    }
    if (entry.type === "started") {
      for (const plugin of plugins.values()) plugin.contact.status = "no";
      for (const gateway of gateways.values()) gateway.contact.status = "no";
      for (const device of devices.values()) device.contact.status = "no";
      for (const timeline of history.values()) timeline.connections.push(entry);
    }
    if (entry.type === "connected" || entry.type === "disconnected") {
      const session = entry.type === "connected" ? entry.actor : entry.session;
      if (session.kind === "interface") {
        if (entry.type === "connected")
          devices.set(session.id, {
            ...session,
            contact: { status: "yes", lastContactAt: entry.decidedAt },
          });
        else devices.get(session.id)!.contact.status = "no";
        return;
      }
      if (session.kind === "plugin") {
        if (entry.type === "connected")
          plugins.set(session.id, {
            id: session.id,
            name: session.name,
            pluginJobTypes: entry.pluginJobTypes ?? [],
            contact: { status: "yes", lastContactAt: entry.decidedAt },
          });
        else plugins.get(session.id)!.contact.status = "no";
        return;
      }
      const gateway = gateways.get(session.id) ?? {
        id: session.id,
        name: session.name,
        assetIds: [],
        contact: { status: "unknown" },
      };
      gateway.name = session.name;
      gateway.contact =
        entry.type === "connected"
          ? { status: "yes", lastContactAt: entry.decidedAt }
          : { ...gateway.contact, status: "no" };
      gateways.set(session.id, gateway);
      for (const id of gateway.assetIds) history.get(id)!.connections.push(entry);
    }
    if (entry.type === "management") {
      const { action, outcome, managementId, gatewayId } = entry;
      if (outcome.status === "relayed") pendingManagement.set(managementId, entry);
      else pendingManagement.delete(managementId);
      if (action.type === "edit" && "value" in outcome) {
        const setting = editable(gatewayId, action)!;
        setting.value = outcome.value;
      }
    }
    if (entry.type === "gatewayDetails")
      gateways.set(entry.source, {
        ...gateways.get(entry.source)!,
        ...structuredClone(entry.details),
      });
    if (entry.type === "health") gateways.get(entry.source)!.health = entry.health;
    if (entry.type === "contact") history.get(entry.source)!.verdict = { status: entry.status };
    if (entry.type === "settingRequested") history.get(entry.assetId)!.changes.push(entry);
    if (entry.type === "task") {
      const timeline = history.get(entry.source)!;
      timeline.work.push(entry);
      timeline.decisions.push({
        type: entry.type,
        receivedAt: entry.receivedAt,
        gatewayId: entry.actor.id,
        update: entry.update,
      });
    }
    if (entry.type === "queue") {
      const timeline = history.get(entry.source)!;
      timeline.work.push(entry);
      timeline.decisions.push({
        type: entry.type,
        receivedAt: entry.receivedAt,
        gatewayId: entry.actor.id,
        queue: entry.queue,
      });
    }
    if (entry.type === "confirmedUnsent" || entry.type === "handedOff") {
      const timeline = history.get(entry.assetId)!;
      if (entry.type === "confirmedUnsent") timeline.work.push(entry);
      else handedOff.add(entry.taskId);
      timeline.decisions.push({
        type: entry.type,
        receivedAt: entry.receivedAt,
        taskId: entry.taskId,
        gatewayId: entry.actor.id,
      });
    }
    if (entry.type === "cancelRequested") {
      const timeline = history.get(entry.assetId)!;
      timeline.work.push(entry);
      timeline.decisions.push({
        type: entry.type,
        decidedAt: entry.decidedAt,
        targets: entry.targets,
        requestedBy: credit(entry.actor),
      });
    }
    if (entry.type === "reordered") {
      const timeline = history.get(entry.assetId)!;
      timeline.work.push(entry);
      timeline.decisions.push({
        type: entry.type,
        decidedAt: entry.decidedAt,
        wantedQueue: entry.wantedQueue,
        requestedBy: credit(entry.actor),
      });
    }
    if (entry.type === "taskRequested") {
      // Reserve creation order across Assets before reconciling each Asset separately.
      tasks.set(entry.task.id, entry.task);
      const timeline = history.get(entry.task.assetId)!;
      timeline.work.push(entry);
      timeline.decisions.push({
        type: "accepted",
        decidedAt: entry.decidedAt,
        task: entry.task,
        targets: entry.targets,
      });
    }
    if (entry.type === "commandRefused") {
      const { assetId, action, reason, decidedAt, doItNow } = entry;
      history.get(assetId)?.decisions.push({
        type: "refused",
        action,
        reason,
        decidedAt,
        doItNow,
        requestedBy: entry.actor.kind === "gateway" ? undefined : credit(entry.actor),
      });
    }
    if (entry.type === "registered") {
      gateways.get(entry.source)!.assetIds.push(entry.asset.id);
      history.set(entry.asset.id, {
        registration: structuredClone(entry),
        work: [],
        decisions: [],
        changes: [],
        verdict: entry.asset.contact,
        connections: [],
      });
    }
    if (
      entry.type === "backlog" ||
      entry.type === "contact" ||
      entry.type === "availability" ||
      entry.type === "measured"
    )
      history.get(entry.source)!.changes.push(entry);
  }
  if (active) {
    for (const line of active.lines) {
      const entry = parseEntry(line);
      if (entry.type === "started" && (entry.mode ?? "open") !== mode) {
        db.close();
        throw Error("End the active Run before changing modes");
      }
      index(entry);
    }
  }
  const auth = mode === "normal" ? access(db, clock, initialAdmin) : undefined;
  if (restarting && area?.status === "failed") area = { ...area, status: "downloading" };
  // Rebuild contact and work with the new start, but leave the log untouched until replay succeeds.
  const started: Api["Started"] = {
    type: "started",
    mode,
    source: "core",
    actor: "core",
    decidedAt: startedAt,
    area,
  };
  index(started);
  for (const id of history.keys()) {
    const restored = assetAt(id)!;
    assets.set(id, restored.asset);
    for (const task of restored.tasks ?? []) tasks.set(task.id, task);
  }
  if (active?.tornLog) saveIncompleteEntry(data, run, active.tornLog, startedAt);
  else if (active?.missingNewline) appendFileSync(path, "\n");
  writeEntry(started);
  interruptManagement("Core restarted");

  function connection(id: string, entry: Api["Connected"] | Api["Disconnected"]) {
    append(entry);
    const gateway = gateways.get(id)!;
    const online = entry.type === "connected";
    const affected = gateway.assetIds.map((id) => {
      const timeline = history.get(id)!;
      const asset = assets.get(id)!;
      asset.contact = online ? timeline.verdict : { status: "no" };
      return asset;
    });
    publish({ gateways: [gateway], assets: affected });
  }
  function interruptManagement(reason: string, disconnectedGatewayId?: string) {
    for (const pending of pendingManagement.values()) {
      if (disconnectedGatewayId) {
        if (pending.gatewayId !== disconnectedGatewayId) continue;
        if (pending.action.type === "restart" && pending.action.target === "gateway") continue;
      }
      append({ ...pending, decidedAt: now(), outcome: { status: "unknown", reason } });
    }
  }
  function disconnect(session: Api["Session"], actor: Api["Disconnected"]["actor"] = "core") {
    if (session.kind === "gateway") interruptManagement("Gateway disconnected", session.id);
    const entry: Api["Disconnected"] = {
      type: "disconnected",
      source: "core",
      actor,
      session,
      decidedAt: now(),
    };
    if (session.kind === "gateway") connection(session.id, entry);
    else {
      append(entry);
      publish({
        gateways: [],
        assets: [],
        jobs: session.kind === "plugin" ? pendingAndRunning(session.id) : undefined,
        plugins: session.kind === "plugin" ? [plugins.get(session.id)!] : undefined,
      });
    }
  }
  function identify(
    input:
      | Api["GatewayConnect"]
      | Api["InterfaceSession"]
      | Api["PluginConnect"]
      | {
          kind: "plugin";
          name: string;
          pluginId?: string;
          keyId: string;
          pluginJobTypes?: Api["PluginConnect"]["pluginJobTypes"];
        },
  ): Api["Session"] | "busy" | "unknown" | "invalid" {
    if (input.kind === "interface") {
      const actor = input;
      append({ type: "connected", actor, source: "core", decidedAt: now() });
      publish({ gateways: [], assets: [] });
      return actor;
    }
    if (input.kind === "plugin") {
      const { pluginJobTypes = [] } = input;
      const types = new Set<string>();
      for (const job of pluginJobTypes) {
        if (!job.type.trim() || types.has(job.type)) return "invalid";
        types.add(job.type);
        const names = new Set<string>();
        for (const option of job.options) {
          if (!option.name.trim() || names.has(option.name)) return "invalid";
          if (option.kind === "choice" && !option.choices.includes(option.default))
            return "invalid";
          names.add(option.name);
        }
      }
      const hash =
        "installationId" in input
          ? createHash("sha256").update(input.installationId).digest()
          : undefined;
      const resume =
        "installationId" in input
          ? (db.prepare("SELECT pluginId FROM installations WHERE hash=? AND run=?").get(hash!, run)
              ?.pluginId as string | undefined)
          : input.pluginId;
      if (resume && plugins.get(resume)?.contact.status === "yes") return "busy";
      const actor = { kind: input.kind, name: input.name, id: resume ?? id("P") };
      append({ type: "connected", actor, source: "core", decidedAt: now(), pluginJobTypes });
      if ("keyId" in input) auth!.bind(input.keyId, run, actor.id);
      if (hash && !resume)
        db.prepare("INSERT OR REPLACE INTO installations VALUES(?,?,?)").run(hash, run, actor.id);
      publish({
        gateways: [],
        assets: [],
        plugins: [plugins.get(actor.id)!],
        jobs: pendingAndRunning(actor.id),
        pluginControls: [control(actor.id)],
      });
      return actor;
    }
    const resume = input.previousRun && input.previousRun !== run ? undefined : input.gatewayId;
    const existing = resume ? gateways.get(resume) : undefined;
    if (resume && !existing) return "unknown";
    if (existing && existing.contact.status === "yes") return "busy";
    const actor = { kind: input.kind, id: resume ?? id("G"), name: input.name };
    connection(actor.id, { type: "connected", actor, source: "core", decidedAt: now() });
    return actor;
  }
  function refusedCommand(
    actor: Api["Session"],
    assetId: string,
    action: Api["AttemptedAction"],
    reason: string,
    doItNow?: true,
  ) {
    append({
      type: "commandRefused",
      doItNow,
      source: "core",
      actor,
      decidedAt: now(),
      assetId,
      action,
      reason,
    });
    publish({ gateways: [], assets: [] });
  }
  function cancellationTarget(task: Task): Api["CancellationTargets"][number] {
    return { taskId: task.id, ...(!sent.has(task.id) && { confirmedBy: "core" }) };
  }
  function inspectRun(): Api["RunInspection"] {
    return {
      run,
      warning: "Ending a Run cannot stop physical motion.",
      ...(jobs.size && {
        unfinishedJobs: structuredClone([...jobs.values()].filter(unfinishedJob).map(liveJob)),
      }),
      unfinished: structuredClone([...tasks.values()].filter(unfinished)),
    };
  }
  function editable(id: string, action: Api["ManagementAction"]) {
    const gateway = gateways.get(id);
    if (!gateway || !("settings" in gateway) || action.type !== "edit") return;
    const settings = action.target === "gateway" ? gateway.settings : gateway.fieldlink.settings;
    if (Object.hasOwn(settings, action.setting)) return settings[action.setting];
  }

  function manage(
    actor: Api["Session"],
    message: Api["ManageGatewayRequest"],
    online: boolean,
  ): Api["ManagementAccepted"] | Api["Refused"] {
    const { gatewayId, action, requestId } = message;
    let reason;
    if (actor.kind !== "interface" || actor.role !== "admin") reason = "Only an Admin can do this.";
    else if (!online) reason = "The Gateway is offline. Try again when it reconnects.";
    else if (action.type === "edit") {
      const setting = editable(gatewayId, action);
      if (!setting) reason = "Choose a setting this Gateway lets you edit.";
      else if (typeof setting.value !== typeof action.value) {
        const label = `“${setting.description}”`;
        if (typeof setting.value === "number") {
          const unit = setting.unit ? ` in ${setting.unit}` : "";
          reason = `Enter a number${unit} for ${label}.`;
        } else if (typeof setting.value === "boolean") reason = `Turn ${label} on or off.`;
        else reason = `Enter text for ${label}.`;
      }
    }
    const managementId = randomUUID();
    append({
      type: "management",
      actor,
      gatewayId,
      managementId,
      action,
      source: "core",
      decidedAt: now(),
      outcome: reason ? { status: "refused", reason } : { status: "relayed" },
    });
    publish({ gateways: [], assets: [] });
    return reason
      ? { type: "refused", requestId, reason }
      : { type: "accepted", requestId, managementId };
  }

  function observe(
    actor: Api["Observed"]["actor"],
    measurement: Api["Observed"]["measurement"],
    receivedAt: string,
  ) {
    const region = regionFor(measurement.location);
    if (!region) return false;
    append({
      type: "observed",
      source: measurement.sourceId,
      actor,
      measurement,
      region,
      receivedAt,
    });
    const { sourceId, thread, observedAt, sensor, location } = measurement;
    const timeline = threads.get(sourceId + "." + thread)!;
    const sighting = timeline.sightings.get(observedAt)!;
    const share = () => {
      if (timeline.latest === sighting)
        publish({ gateways: [], assets: [], observations: [sighting] });
      else
        publish(
          { gateways: [], assets: [] },
          actor.kind === "plugin"
            ? { pluginId: sourceId, ...sighting }
            : { assetId: sourceId, ...sighting },
        );
    };
    share();
    if (
      heightAt &&
      location.form === "bearing" &&
      ["camera", "thermal", "lidar", "radar", "human"].includes(sensor)
    ) {
      void terrainRegion(location, heightAt, terrain.signal).then((region) => {
        if (!region || terrain.signal.aborted || timeline.sightings.get(observedAt) !== sighting)
          return;
        append({
          type: "refined",
          source: "core",
          actor: "core",
          sourceId,
          thread,
          observedAt,
          region,
          decidedAt: now(),
        });
        share();
      });
    }
    return true;
  }
  function matchesTarget(
    kind: NonNullable<Api["PluginConnect"]["pluginJobTypes"]>[number]["target"],
    target: Api["StartJobRequest"]["target"],
  ) {
    if (typeof target !== "string")
      return kind === (target.type === "Point" ? "point" : "area") && validGeometry(target);
    if (kind === "asset") return assets.has(target);
    if (kind === "observation-thread") return threads.has(target);
    const feature = features.get(target)?.at(-1)?.feature;
    return kind === "geo-feature" && !!feature && !("deletedAt" in feature);
  }
  function request(
    actor: Api["Session"],
    message: Exclude<
      Api["Request"],
      | Api["ManageGatewayRequest"]
      | Api["KeyRequest"]
      | Api["ServiceRequest"]
      | Api["EndRunRequest"]
      | Api["AccountRequest"]
      | Api["DisconnectDeviceRequest"]
    >,
  ): Reply {
    const { requestId } = message;
    const refuse = (reason: string): Reply => ({ type: "refused", requestId, reason });
    if (message.type === "selectArea") {
      if (actor.kind !== "interface" || actor.role !== "admin")
        return refuse("Only an Admin can do this.");
      const { outline } = message;
      if (outline.west >= outline.east || outline.south >= outline.north)
        return refuse("Draw a rectangle from southwest to northeast.");
      const selected: Api["OperatingArea"] = { outline, percent: 0, status: "downloading" };
      append({ type: "areaSelected", source: "core", actor, decidedAt: now(), area: selected });
      publish({ gateways: [], assets: [], area: selected });
      return { type: "accepted", requestId };
    }
    if (message.type === "observe") {
      const { measurement, reportId } = message;
      if (actor.kind !== "plugin" || measurement.sourceId !== actor.id)
        return refuse("A Plugin can only send its own sightings.");
      const receivedAt = now();
      if (!observe(actor, measurement, receivedAt)) return refuse("Invalid Observation polygon");
      const trace = {
        run,
        pluginId: actor.id,
        reportId,
        report: measurement.report,
        measuredAt: measurement.observedAt,
        receivedAt,
      };
      appendFileSync(join(data, "diagnostics.log"), JSON.stringify(trace) + "\n");
      return { type: "accepted", requestId };
    }
    if (message.type === "setPluginControl") {
      if (actor.kind !== "interface" || actor.role !== "admin")
        return refuse("Only an Admin can do this.");
      const { pluginId, mayCommandAssets } = message;
      if (!plugins.has(pluginId) || (auth && !auth.hasRegistration(pluginId)))
        return refuse("Choose a Plugin with access to this Run.");
      append({
        type: "pluginControl",
        source: "core",
        actor,
        decidedAt: now(),
        pluginId,
        mayCommandAssets,
      });
      auth?.setPluginControl(pluginId, mayCommandAssets);
      publish({ gateways: [], assets: [], pluginControls: [control(pluginId)] });
      return { type: "accepted", requestId };
    }
    if (message.type === "devices") {
      if (actor.kind !== "interface" || actor.role === "observer")
        return refuse("Only an Operator or Admin can do this.");
      return { type: "accepted", requestId, devices: [...devices.values()] };
    }
    if (message.type === "inspectRun") {
      if (actor.kind !== "interface" || actor.role !== "admin")
        return refuse("Only an Admin can do this.");
      return { type: "accepted", requestId, inspection: inspectRun() };
    }
    if (actor.kind === "interface" && actor.role === "observer") {
      const reason = "Only an Operator or Admin can do this.";
      if (message.type === "command")
        refusedCommand(actor, message.assetId, message.action, reason, message.doItNow);
      return refuse(reason);
    }
    if (message.type === "startJob") {
      if (actor.kind === "gateway") return refuse("Interface or Plugin required");
      const { pluginId, jobType, target, options } = message;
      if (actor.kind === "plugin" && actor.id === pluginId)
        return refuse("Another Plugin required");
      const plugin = plugins.get(pluginId);
      if (!plugin || (auth && !auth.hasRegistration(pluginId)))
        return refuse("Choose a Plugin with access to this Run.");
      const declaration = plugin.pluginJobTypes.find((item) => item.type === jobType);
      if (!declaration) return refuse("Choose a Job this Plugin offers.");
      if (!matchesTarget(declaration.target, target)) {
        const targets = {
          point: "a point on the map",
          area: "an area on the map",
          asset: "an Asset in this Run",
          "observation-thread": "a sighting thread in this Run",
          "geo-feature": "a drawing on the map",
        };
        return refuse(`Choose ${targets[declaration.target]} for this Job.`);
      }
      if (Object.keys(options).length !== declaration.options.length)
        return refuse("Fill in each option listed for this Job.");
      for (const option of declaration.options) {
        const value = options[option.name];
        if (
          !Object.hasOwn(options, option.name) ||
          (option.kind === "number"
            ? typeof value !== "number"
            : typeof value !== "string" ||
              (option.kind === "choice" && !option.choices.includes(value)))
        ) {
          if (option.kind === "choice")
            return refuse(`Choose a listed value for “${option.label}”.`);
          const format = option.kind === "number" ? "a number" : "text";
          return refuse(`Enter ${format} for “${option.label}”.`);
        }
      }
      const decidedAt = now();
      const job: Job = {
        id: id("J"),
        pluginId,
        type: jobType,
        target,
        options,
        attribution: { createdBy: credit(actor), createdAt: decidedAt },
        execution: { state: "pending", eventTime: decidedAt, cancelRequested: false },
        resultCount: 0,
      };
      append({ type: "jobStarted", source: "core", actor, decidedAt, job });
      publish({ gateways: [], assets: [], jobs: [liveJob(job)] });
      return { type: "accepted", requestId, jobId: job.id };
    }
    if (message.type === "cancelJob" || message.type === "reportJob") {
      const { jobId } = message;
      const previous = jobs.get(jobId);
      if (!previous) return refuse("This Job is not in this Run.");
      const { execution } = previous;
      if (!unfinishedJob(previous)) return refuse("This Job has already ended.");
      let job: Job;
      if (message.type === "cancelJob") {
        if (actor.kind === "gateway" || (actor.kind === "plugin" && actor.id === previous.pluginId))
          return refuse("Operator or another Plugin required");
        if (execution.cancelRequested) return refuse("Someone has already requested cancellation.");
        job = { ...previous, execution: { ...execution, cancelRequested: true } };
        append({ type: "jobCancelRequested", source: "core", actor, decidedAt: now(), job });
      } else {
        if (actor.kind !== "plugin" || actor.id !== previous.pluginId)
          return refuse("Only the Plugin assigned to this Job can report its progress or results.");
        if (ongoing.has(previous.id)) {
          if (message.state === "done") return refuse("Ongoing Jobs cannot report done");
          if (message.state === "cancelled" && !execution.cancelRequested)
            return refuse("Stop request required");
        }
        if (message.state === "done" && execution.state !== "running")
          return refuse("Report running before done");
        const { type, requestId, jobId, answer, ...update } = message;
        const cancelRequested = update.state === "running" && execution.cancelRequested;
        job = {
          ...previous,
          answer: answer ?? previous.answer,
          execution: { ...update, cancelRequested },
        };
        append({ type: "jobReported", source: actor.id, actor, receivedAt: now(), job });
      }
      publish({ gateways: [], assets: [], jobs: [liveJob(job)] });
      return { type: "accepted", requestId, jobId };
    }
    if (message.type === "replaceFileNote" || message.type === "deleteFile") {
      if (actor.kind === "gateway") return refuse("Interface or Plugin required");
      const { objectId } = message;
      const previous = objects.get(objectId);
      if (!previous || "deletedAt" in previous) return refuse("This file is no longer available.");
      const decidedAt = now();
      const { id, attribution } = previous;
      const decision = { source: "core" as const, actor, decidedAt };
      const entry: Api["FileEvent"] =
        message.type === "deleteFile"
          ? { ...decision, type: "fileDeleted", object: { id, attribution, deletedAt: decidedAt } }
          : { ...decision, type: "fileNoteReplaced", object: { ...previous, note: message.note } };
      append(entry);
      publish({ gateways: [], assets: [], objects: [entry.object] });
      return { type: "accepted", requestId, objectId };
    }
    if (message.type === "saveJobResult") {
      if (actor.kind !== "interface") return refuse("Only an Operator or Admin can do this.");
      const { jobId, result } = message;
      const feature = resultsByJob.get(jobId)?.find((item) => isDeepStrictEqual(item, result));
      if (!feature) return refuse("Choose a result still in the list.");
      if (!feature.label.trim()) return refuse("Give the drawing a label before sharing it.");
      message = { type: "createFeature", requestId, feature };
    }
    if (
      message.type === "createFeature" ||
      message.type === "replaceFeature" ||
      message.type === "deleteFeature"
    ) {
      if (actor.kind === "gateway") return refuse("Interface or Plugin required");
      if ("feature" in message && !validGeometry(message.feature.geometry))
        return refuse("Check the drawing for crossing edges or missing points.");
      const previous =
        "featureId" in message ? features.get(message.featureId)?.at(-1)?.feature : undefined;
      if ("featureId" in message && (!previous || "deletedAt" in previous))
        return refuse("This drawing is no longer on the map.");
      const decidedAt = now();
      const identity = {
        id: previous?.id ?? id("M"),
        attribution: previous?.attribution ?? {
          createdBy: credit(actor),
          createdAt: decidedAt,
        },
      };
      const decision = { source: "core" as const, actor, decidedAt };
      const entry: Api["FeatureEvent"] =
        message.type === "deleteFeature"
          ? { ...decision, type: "featureDeleted", feature: { ...identity, deletedAt: decidedAt } }
          : {
              ...decision,
              type: previous ? "featureReplaced" : "featureCreated",
              feature: { ...identity, ...message.feature },
            };
      append(entry);
      publish({ gateways: [], assets: [], features: [entry.feature] });
      return { type: "accepted", requestId, featureId: identity.id };
    }
    if (
      actor.kind === "plugin" &&
      !control(actor.id).mayCommandAssets &&
      (message.type === "command" ||
        message.type === "cancel" ||
        message.type === "setting" ||
        message.type === "reorder")
    ) {
      const reason = controlDenied;
      if (message.type === "command")
        refusedCommand(actor, message.assetId, message.action, reason, message.doItNow);
      return refuse(reason);
    }
    if (message.type === "cancel") {
      if (actor.kind === "gateway") return refuse("Interface required");
      const task = tasks.get(message.taskId);
      if (!task || !unfinished(task))
        return refuse("Choose a Task that is still in progress or waiting.");
      if (task.execution.cancelRequested)
        return refuse("Someone has already requested cancellation.");
      const asset = assets.get(task.assetId)!;
      const entry: Api["CancelRequested"] = {
        type: "cancelRequested",
        source: "core",
        actor,
        assetId: asset.id,
        decidedAt: now(),
        targets: [cancellationTarget(task)],
      };
      append(entry);
      publish({ gateways: [], assets: [asset], tasks: applyCancellation(asset, tasks, entry) });
      return { type: "accepted", requestId };
    }
    if (message.type === "reorder") {
      if (actor.kind === "gateway") return refuse("Interface required");
      const { assetId, wantedQueue } = message;
      const asset = assets.get(assetId);
      if (!asset) return refuse("This Asset is not in this Run.");
      const current = new Set(asset.wantedQueue);
      if (wantedQueue.length !== current.size || wantedQueue.some((id) => !current.has(id)))
        return refuse("Include each Task in the queue once.");
      if (asset.running && wantedQueue[0] !== asset.running.taskId)
        return refuse("Keep the running Task first.");
      if (asset.wantedQueue.some((id, i) => id !== wantedQueue[i] && !waiting(tasks.get(id)!)))
        return refuse("Only waiting Tasks can be reordered.");
      append({ type: "reordered", source: "core", actor, assetId, wantedQueue, decidedAt: now() });
      asset.wantedQueue = [...wantedQueue];
      publish({ gateways: [], assets: [asset] });
      return { type: "accepted", requestId };
    }
    if (message.type === "setting") {
      if (actor.kind === "gateway") return refuse("Interface required");
      const { assetId, setting } = message;
      const asset = assets.get(assetId);
      if (!asset) return refuse("This Asset is not in this Run.");
      if (!asset.description.settings.includes(setting.setting))
        return refuse("This Asset cannot pause.");
      append({
        type: "settingRequested",
        source: "core",
        actor,
        assetId,
        setting,
        decidedAt: now(),
      });
      asset.requestedSettings[setting.setting] = setting.value;
      publish({ gateways: [], assets: [asset] });
      return { type: "accepted", requestId };
    }
    if (message.type === "command") {
      const { assetId, action } = message;
      const reject = (reason: string) => {
        refusedCommand(actor, assetId, action, reason, message.doItNow);
        return refuse(reason);
      };
      if (actor.kind === "gateway") return reject("Send Commands from the Interface.");
      const asset = assets.get(assetId);
      if (!asset) return reject("This Asset is not in this Run.");
      if (auth && !auth.hasRegistration(history.get(assetId)!.registration.source))
        return reject(
          "This Gateway can no longer accept new Tasks. Choose an Asset on another Gateway.",
        );
      if (!asset.description.commands.includes(action.command))
        return reject(`This Asset cannot ${actions[action.command]}.`);
      const { maxAltitude } = asset.description.limits;
      const altitude =
        action.command === "move-to"
          ? action.position.altitude
          : action.command === "takeoff"
            ? action.altitude
            : undefined;
      if (altitude !== undefined && maxAltitude !== undefined && altitude > maxAltitude)
        return reject(
          `Too high. The limit is ${maxAltitude.toLocaleString("en-US", { maximumSignificantDigits: 21 })} m above sea level.`,
        );
      const decidedAt = now();
      const task: Api["TaskRequested"]["task"] = {
        id: id("T"),
        assetId,
        action,
        attribution: { createdBy: credit(actor), createdAt: decidedAt },
        execution: { state: "pending", eventTime: decidedAt, cancelRequested: false },
      };
      const targets = message.doItNow
        ? [...tasks.values()]
            .filter((old) => old.assetId === assetId && unfinished(old))
            .map(cancellationTarget)
        : undefined;
      const entry: Api["TaskRequested"] = {
        type: "taskRequested",
        source: "core",
        actor,
        decidedAt,
        task,
        targets,
      };
      append(entry);
      publish({ gateways: [], assets: [asset], tasks: applyRequest(asset, tasks, entry) });
      return { type: "accepted", requestId, taskId: task.id };
    }
    if (actor.kind !== "gateway") return refuse("Only a Gateway can send this request.");

    const gateway = gateways.get(actor.id)!;
    if (message.type === "managementResult") {
      const { managementId, outcome } = message;
      const pending = pendingManagement.get(managementId);
      if (!pending || pending.gatewayId !== actor.id) return refuse("Unknown management request");
      if (outcome.status === "succeeded") {
        if (pending.action.type === "edit") {
          const setting = editable(actor.id, pending.action);
          if (!setting || !("value" in outcome) || typeof outcome.value !== typeof setting.value)
            return refuse("Expected a confirmed value matching the setting");
        } else if ("value" in outcome) return refuse("Restart has no setting value");
      }
      // Core may have accepted another restart just before the old connection closed.
      const restart = pending.action.type === "restart" && pending.action.target === "gateway";
      const decidedAt = now();
      const answered = restart
        ? [...pendingManagement.values()].filter(
            (r) => r.gatewayId === actor.id && r.action.type === "restart" && r.action.target === "gateway",
          )
        : [pending];
      for (const request of answered) append({ ...request, outcome, source: actor.id, decidedAt });
      publish({ gateways: "value" in outcome ? [gateway] : [], assets: [] });
      return { type: "accepted", requestId };
    }
    if (message.type === "gatewayDetails") {
      const { details } = message;
      append({ type: "gatewayDetails", source: actor.id, actor, details, receivedAt: now() });
      publish({ gateways: [gateways.get(actor.id)!], assets: [] });
      return { type: "accepted", requestId };
    }
    if (message.type === "health") {
      const { health } = message;
      if (gateway.health !== health) {
        append({ type: "health", source: actor.id, actor, health, receivedAt: now() });
        publish({ gateways: [gateway], assets: [] });
      }
      return { type: "accepted", requestId };
    }
    if (message.type !== "register") {
      const { assetId } = message;
      if (!gateway.assetIds.includes(assetId))
        return refuse("Asset is not registered to this Gateway");
      const asset = assets.get(assetId)!;
      if (message.type === "resumeAsset")
        return { type: "accepted", requestId, assetId, lastThread: lastThread.get(assetId) ?? 0 };
      if (message.type === "confirmUnsent" || message.type === "handoff") {
        const task = tasks.get(message.taskId);
        if (!task || task.assetId !== assetId) return refuse("Unknown Task for this Asset");
        if (message.type === "handoff") {
          if (!unfinished(task)) return refuse("Unfinished Task required");
          append({
            type: "handedOff",
            actor,
            source: actor.id,
            assetId,
            taskId: task.id,
            receivedAt: now(),
          });
          publish({ gateways: [], assets: [] });
          return { type: "accepted", requestId };
        }
        if (
          !task.execution.cancelRequested ||
          task.execution.state !== "pending" ||
          handedOff.has(task.id)
        )
          return refuse("Pending cancellation before Fieldlink handoff required");
        const entry: Api["ConfirmedUnsent"] = {
          type: "confirmedUnsent",
          actor,
          source: actor.id,
          assetId,
          taskId: task.id,
          receivedAt: now(),
        };
        append(entry);
        publish({ gateways: [], assets: [asset], tasks: confirmUnsent(asset, tasks, entry) });
        return { type: "accepted", requestId };
      }
      if (message.type === "queue" || message.type === "task") {
        const ids = message.type === "queue" ? message.queue.taskIds : [message.update.taskId];
        if (ids.some((id) => tasks.get(id)?.assetId !== assetId))
          return refuse("Unknown Task for this Asset");
        const receivedAt = now();
        const origin = { source: assetId, actor, receivedAt };
        const trace = {
          run,
          gatewayId: actor.id,
          assetId,
          reportId: message.reportId,
          report: message.type,
          receivedAt,
          ...(message.type === "queue"
            ? { effectiveAt: message.queue.effectiveAt }
            : { eventTime: message.update.eventTime }),
        };
        append(
          message.type === "queue"
            ? { ...origin, type: "queue", queue: message.queue }
            : { ...origin, type: "task", update: message.update },
        );
        appendFileSync(join(data, "diagnostics.log"), JSON.stringify(trace) + "\n");
        const changed: Task[] = [];
        for (const [id, task] of reconcile(asset, history.get(assetId)!.work)) {
          if (isDeepStrictEqual(task, tasks.get(id))) continue;
          tasks.set(id, task);
          changed.push(task);
        }
        publish({ gateways: [], assets: [asset], tasks: changed });
        return { type: "accepted", requestId };
      }
      if (message.type === "backlog") {
        const { gatewayPending, fieldlinkPending } = message;
        const catchingUp = gatewayPending || fieldlinkPending;
        if (asset.catchingUp !== catchingUp) {
          append({
            type: "backlog",
            source: assetId,
            actor,
            gatewayPending,
            fieldlinkPending,
            receivedAt: now(),
          });
          asset.catchingUp = catchingUp;
          reconcile(asset, history.get(assetId)!.work);
          publish({ gateways: [], assets: [asset] });
        }
        return { type: "accepted", requestId };
      }
      if (message.type === "contact") {
        const { status } = message;
        if (asset.contact.status !== status) {
          append({ type: "contact", source: assetId, actor, status, receivedAt: now() });
          asset.contact = { status };
          publish({ gateways: [], assets: [asset] });
        }
        return { type: "accepted", requestId };
      }
      if (message.type === "availability") {
        const { availableCommands } = message;
        const command = unsupported(availableCommands, asset.description.commands);
        if (command) return refuse(`Command ${command} not declared`);
        append({
          type: "availability",
          source: assetId,
          actor,
          availableCommands,
          receivedAt: now(),
        });
        asset.availability = availableCommands;
        publish({ gateways: [], assets: [asset] });
        return { type: "accepted", requestId };
      }
      const { measurement, reportId } = message;
      if (measurement.report === "setting") {
        if (!asset.description.settings.includes(measurement.setting))
          return refuse(`Setting ${measurement.setting} not declared`);
      } else if (!asset.description.reports.includes(measurement.report)) {
        const kind = measurement.report;
        return refuse(`${kind[0].toUpperCase() + kind.slice(1)} not declared`);
      }
      const receivedAt = now();
      if (measurement.report === "observation") {
        if (measurement.sourceId !== assetId) return refuse("Observation source must match Asset");
        if (!observe(actor, measurement, receivedAt)) return refuse("Invalid Observation polygon");
      } else {
        append({ type: "measured", source: assetId, actor, measurement, receivedAt });
        if (applyReport(asset, measurement, receivedAt)) publish({ gateways: [], assets: [asset] });
        else publish({ gateways: [], assets: [] }, { assetId, receivedAt, measurement });
      }
      const trace = {
        run,
        gatewayId: actor.id,
        assetId,
        reportId,
        report: measurement.report,
        measuredAt:
          measurement.report === "observation" ? measurement.observedAt : measurement.measuredAt,
        receivedAt,
      };
      appendFileSync(join(data, "diagnostics.log"), JSON.stringify(trace) + "\n");
      return { type: "accepted", requestId };
    }
    const { name, description, availableCommands } = message.asset;
    const command = unsupported(availableCommands, description.commands);
    if (command) return refuse(`Command ${command} not declared`);
    const asset: Asset = {
      id: id("A"),
      name,
      description,
      availability: availableCommands,
      contact: { status: "unknown" },
      catchingUp: false,
      requestedSettings: {},
      reports: [],
      wantedQueue: [],
    };
    append({ type: "registered", source: actor.id, actor, asset, decidedAt: now() });
    assets.set(asset.id, asset);
    publish({ gateways: [gateway], assets: [asset] });
    return { type: "accepted", requestId, assetId: asset.id, lastThread: 0 };
  }
  function assetAt(assetId: string, at?: string) {
    const timeline = history.get(assetId);
    if (!timeline || (at && timeline.registration.decidedAt > at)) return;
    const asset = structuredClone(timeline.registration.asset);
    for (const change of timeline.changes) {
      if (change.type === "settingRequested") {
        if (!at || change.decidedAt <= at)
          asset.requestedSettings[change.setting.setting] = change.setting.value;
      } else if (change.type === "backlog") {
        if (!at || change.receivedAt <= at)
          asset.catchingUp = change.gatewayPending || change.fieldlinkPending;
      } else if (change.type === "contact") {
        if (!at || change.receivedAt <= at) asset.contact = { status: change.status };
      } else if (change.type === "availability") {
        if (!at || change.receivedAt <= at) asset.availability = change.availableCommands;
      } else if (!at || change.measurement.measuredAt <= at)
        applyReport(asset, change.measurement, change.receivedAt);
    }
    const connection = timeline.connections.findLast((event) => !at || event.decidedAt <= at);
    if (connection && connection.type !== "connected") asset.contact = { status: "no" };
    const past = reconcile(asset, timeline.work, at);
    markStale(asset, past);
    return { run, at, asset, tasks: past.size ? [...past.values()] : undefined };
  }
  function trail(assetId: string) {
    const timeline = history.get(assetId);
    if (!timeline) return;
    const points: Api["TrailPoint"][] = [];
    for (const change of timeline.changes) {
      if (change.type === "measured" && change.measurement.report === "position")
        points.push({ measurement: change.measurement, receivedAt: change.receivedAt });
    }
    points.sort((a, b) => a.measurement.measuredAt.localeCompare(b.measurement.measuredAt));
    return { run, assetId, points };
  }
  return {
    run,
    auth,
    startedAt,
    connected: () => ({
      interfaces: [...devices.values()].filter((d) => d.contact.status === "yes").length,
      plugins: [...plugins.values()].filter((p) => p.contact.status === "yes").length,
      gateways: [...gateways.values()].filter((g) => g.contact.status === "yes").length,
      assets: [...assets.values()].filter((a) => a.contact.status === "yes").length,
    }),
    identify,
    manage,
    inspectRun,
    archive(actor: Api["Ended"]["actor"], stop: boolean) {
      terrain.abort();
      if (area)
        db.prepare("INSERT OR REPLACE INTO operatingArea VALUES (1, ?)").run(JSON.stringify(area));
      interruptManagement("Run ended");
      append({ type: "ended", source: "core", actor, decidedAt: now(), stop });
      finishArchive(data, run);
      db.close();
    },
    recordDispatch(gatewayId: string, records: Records) {
      const owned = gateways.get(gatewayId)!.assetIds;
      for (const task of records.tasks ?? []) {
        if (!owned.includes(task.assetId) || sent.has(task.id) || !unfinished(tasks.get(task.id)!))
          continue;
        append({
          type: "dispatched",
          source: "core",
          actor: "core",
          gatewayId,
          taskId: task.id,
          decidedAt: now(),
        });
      }
    },
    revoked(id: string) {
      if (plugins.has(id)) publish({ gateways: [], assets: [], pluginControls: [control(id)] });
    },
    lastThread: (id: string) => lastThread.get(id) ?? 0,
    disconnect,
    heartbeat(session: Api["Session"]) {
      if (session.kind === "interface") {
        devices.get(session.id)!.contact.lastContactAt = now();
        return;
      }
      if (session.kind === "plugin") {
        const plugin = plugins.get(session.id)!;
        plugin.contact.lastContactAt = now();
        publish({ gateways: [], assets: [], plugins: [plugin] });
        return;
      }
      const gateway = gateways.get(session.id)!;
      gateway.contact.lastContactAt = now();
      publish({ gateways: [gateway], assets: [] });
    },
    request,
    refusedCommand,
    providersSelected(actor: Api["InterfaceSession"], { tiles, terrain }: Api["MapProviders"]) {
      append({
        type: "providersSelected",
        source: "core",
        actor,
        decidedAt: now(),
        tiles: tiles.provider,
        terrain: terrain.provider,
      });
      publish({ gateways: [], assets: [] });
    },
    get activityCount() {
      return activity.length;
    },
    activity: (after: number, through: number) => activity.slice(after, through).sort(byEventTime),
    workHistory: (assetId: string) => history.get(assetId)?.decisions.toSorted(byEventTime),
    trail,
    assetAt,
    sightings(sourceId: string, thread: number) {
      const timeline = threads.get(sourceId + "." + thread);
      if (!timeline) return;
      return [...timeline.sightings.values()].sort((a, b) =>
        a.measurement.observedAt.localeCompare(b.measurement.observedAt),
      );
    },
    assetSource: (id: string) => assetSources.get(id),
    upload(actor: Api["Session"], input: Api["Upload"], bytes: Uint8Array): Api["UploadReply"] {
      const { requestId, name, note } = input;
      let origin;
      let createdBy: string;
      if (actor.kind === "gateway") {
        if (!input.assetId || !gateways.get(actor.id)!.assetIds.includes(input.assetId))
          return { type: "refused", requestId, reason: "Registered Asset required" };
        origin = { source: input.assetId, actor };
        createdBy = input.assetId;
      } else {
        if (actor.kind === "interface" && actor.role === "observer")
          return { type: "refused", requestId, reason: "Only an Operator or Admin can do this." };
        if (input.assetId)
          return {
            type: "refused",
            requestId,
            reason: "Only the Gateway that registered this Asset can upload a file on its behalf.",
          };
        origin = { source: "core" as const, actor };
        createdBy = credit(actor);
      }
      const decidedAt = now();
      const object = { id: id("F"), name, note, attribution: { createdAt: decidedAt, createdBy } };
      writeFileSync(join(uploads, object.id), bytes, { flag: "wx" });
      append({ type: "fileUploaded", ...origin, decidedAt, object });
      publish({ gateways: [], assets: [], objects: [object] });
      return { type: "accepted", requestId, objectId: object.id };
    },
    download(objectId: string) {
      const file = objects.get(objectId);
      if (file && !("deletedAt" in file)) return readFileSync(join(uploads, objectId));
    },
    jobResults: (id: string) => (jobs.has(id) ? (resultsByJob.get(id) ?? []) : undefined),
    replaceJobResults(
      actor: Api["Session"],
      jobId: string,
      { requestId, results }: Api["ReplaceJobResults"],
    ): Api["JobResultsReply"] {
      const previous = jobs.get(jobId);
      if (actor.kind !== "plugin" || actor.id !== previous?.pluginId)
        return {
          type: "refused",
          requestId,
          reason: "Only the Plugin assigned to this Job can report its progress or results.",
        };
      if (results.some((result) => !validGeometry(result.geometry)))
        return { type: "refused", requestId, reason: "Invalid result geometry" };
      const job = { ...previous, resultCount: results.length };
      append({
        type: "jobResultsReplaced",
        source: actor.id,
        actor,
        receivedAt: now(),
        job,
        results,
      });
      publish({ gateways: [], assets: [], jobs: [liveJob(job)] });
      return { type: "accepted", requestId, jobId };
    },
    featureHistory: (id: string) => features.get(id),
    get area() {
      return area;
    },
    updateArea(status: "failed" | "downloading", percent?: number) {
      if (!area || (percent !== undefined && percent <= area.percent)) return;
      const updated: Api["OperatingArea"] = {
        outline: area.outline,
        percent: percent ?? area.percent,
        status: percent === 100 ? "ready" : status,
      };
      append({
        type: status === "failed" ? "areaFailed" : "areaProgress",
        source: "core",
        actor: "core",
        decidedAt: now(),
        area: updated,
      });
      publish({ gateways: [], assets: [], area: updated });
    },
    records: () => ({
      ...(area && { area }),
      ...(objects.size && { objects: [...objects.values()] }),
      ...(features.size && {
        features: Array.from(features.values(), (events) => events.at(-1)!.feature),
      }),
      ...(threads.size && { observations: Array.from(threads.values(), (t) => t.latest) }),
      ...(jobs.size && { jobs: Array.from(jobs.values(), liveJob) }),
      ...(plugins.size && {
        plugins: [...plugins.values()],
        pluginControls: [...plugins.keys()].map(control),
      }),
      gateways: [...gateways.values()],
      assets: [...assets.values()],
      tasks: [...tasks.values()],
    }),
    close() {
      terrain.abort();
      db.close();
    },
  };
}
