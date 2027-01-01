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
  isOperatingArea,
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

export function admin(session?: Api["Session"]): session is Api["InterfaceSession"] & { role: "admin" } {
  return session?.kind === "interface" && session.role === "admin";
}

export function credit(actor: Api["Contributor"]) {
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

  const index = asset.reports.findIndex(current => current.report === measurement.report);
  if (index === -1) asset.reports.push(measurement);
  else if (asset.reports[index]!.measuredAt <= measurement.measuredAt)
    asset.reports[index] = measurement;
  else return false;
  return true;
}

type Task = Api["AttributedTask"];
export interface RunRecords extends Records {
  tasks?: Task[];
  objects?: Api["FileEvent"]["object"][];
  features?: Api["AttributedFeature"][];
  jobs?: Api["AttributedJob"][];
}

function unfinished(task: Api["TaskRecord"]) {
  return waiting(task) || task.execution.state === "running";
}

function applyRequest(asset: Asset, tasks: Map<string, Task>, entry: Api["CancelRequested"] | Api["TaskRequested"]) {
  const { actor, decidedAt, targets = [] } = entry;
  const changed = targets.map(({ taskId, confirmedBy }) => {
    const task = tasks.get(taskId)!;
    const updated: Task = {
      ...task,
      cancellation: {
        requestedBy: credit(actor), requestedAt: decidedAt,
        ...(confirmedBy && { confirmedBy, confirmedAt: decidedAt }),
      },
      execution: confirmedBy
        ? { state: "cancelled", eventTime: decidedAt, cancelRequested: false }
        : { ...task.execution, cancelRequested: true },
    };
    tasks.set(taskId, updated);
    return updated;
  });
  if (targets.length) asset.wantedQueue = asset.wantedQueue.filter(id => unfinished(tasks.get(id)!));
  if (entry.type === "taskRequested") {
    tasks.set(entry.task.id, entry.task);
    asset.wantedQueue.push(entry.task.id);
    changed.push(entry.task);
  }
  return changed;
}

function waiting(task: Api["TaskRecord"]) {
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
  const task = tasks.get(taskId);
  if (!task || !unfinished(task)) return;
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
    const previous = asset.running?.taskId;
    if (previous && previous !== taskId) asset.wantedQueue = asset.wantedQueue.filter(id => id !== previous);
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
  return updated;
}

function confirmUnsent(asset: Asset, tasks: Map<string, Task>, { taskId, receivedAt, actor }: Api["ConfirmedUnsent"]) {
  return applyTask(asset, tasks, { taskId, state: "cancelled", eventTime: receivedAt }, actor.id);
}

function applyQueue(asset: Asset, tasks: Map<string, Task>, queue: Api["QueueReceived"]["queue"]) {
  const { running } = asset;
  const { effectiveAt, taskIds } = queue;
  if (running && running.eventTime < effectiveAt && !taskIds.includes(running.taskId)) delete asset.running;
  asset.queue = { effectiveAt, taskIds: ordered(asset, tasks, taskIds.filter(id => tasks.has(id))) };
  for (const id of taskIds) {
    const task = tasks.get(id);
    if (task?.execution.state === "pending")
      tasks.set(id, { ...task, execution: { ...task.execution, state: "queued", eventTime: effectiveAt } });
  }
}

type WorkReport = Api["TaskReceived"] | Api["QueueReceived"];
export type WorkChange =
  | WorkReport
  | Api["CommandRefused"]
  | Api["HandedOff"]
  | Api["ConfirmedUnsent"]
  | Api["CancelRequested"]
  | Api["Reordered"]
  | Api["TaskRequested"];

type AssetChange = Api["BacklogReceived"] | Api["ContactReceived"] | Api["AvailabilityReceived"]
  | Api["SettingRequested"] | Api["Measured"];

function applyChange(asset: Asset, change: AssetChange) {
  switch (change.type) {
    case "settingRequested":
      asset.requestedSettings[change.setting.setting] = change.setting.value;
      break;
    case "backlog":
      asset.catchingUp = change.gatewayPending || change.fieldlinkPending;
      break;
    case "contact":
      asset.contact = { status: change.status };
      break;
    case "availability":
      asset.availability = change.availableCommands;
      break;
    case "measured":
      return applyReport(asset, change.measurement, change.receivedAt);
  }
  return true;
}

type TimedChange = Api["ActivityEvent"] | AssetChange;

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
      case "cancelRequested":
        applyRequest(asset, tasks, change);
        break;
      case "confirmedUnsent":
        confirmUnsent(asset, tasks, change);
        break;
      case "reordered": {
        // A late report can restore a Task the operator couldn't see at reorder time.
        const included = new Set(change.wantedQueue);
        let next = 0;
        asset.wantedQueue = asset.wantedQueue.map((id) =>
          included.has(id) ? change.wantedQueue[next++]! : id,
        );
        break;
      }
      case "queue":
      case "task":
        reports.push(change);
        break;
      case "commandRefused":
      case "handedOff":
        break;
    }
  }
  const running = applyWorkReports(asset, tasks, reports);
  if (running) {
    // Promote the current Task without dropping wanted Tasks awaiting an outcome.
    const { taskId } = running;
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
      const task = applyTask(asset, tasks, report.update);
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
      applyQueue(asset, tasks, report.queue);
    }
    if (unresolvedReturns.size && previous !== asset.running?.taskId)
      asset.routeOriginSince = eventTime(report);
  }
  return asset.running;
}

function markStale(asset: Asset, tasks: Map<string, Task>) {
  if (asset.contact.status === "no") {
    const open = [...tasks.values()].filter(task => task.assetId === asset.id && unfinished(task));
    asset.staleWork = { queues: true, taskIds: open.map(task => task.id) };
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
  send: (records: RunRecords, lateReport?: Api["LateReport"]) => void,
  heightAt?: HeightAt,
  initialAdmin?: Api["Login"],
  restarting = true,
) {
  const now = () => clock().toISOString();
  const decided = <T extends Api["Entry"]["actor"]>(actor: T, decidedAt = now()) =>
    ({ source: "core", actor, decidedAt } as const);
  const startedAt = now();
  const active = resumeRun(data);
  const run = active?.run ?? startedAt;
  const path = join(data, run + ".jsonl");
  function recordReport(
    sender: string, input: Api["ObserveRequest"] | Api["ReportRequest"] | Api["QueueRequest"] | Api["TaskRequest"],
    receivedAt: string,
  ) {
    const source = input.type === "observe" ? { pluginId: sender } : { gatewayId: sender, assetId: input.assetId };
    const reading = input.type === "queue" ? { report: input.type, effectiveAt: input.queue.effectiveAt }
      : input.type === "task" ? { report: input.type, eventTime: input.update.eventTime }
      : { report: input.measurement.report, measuredAt: input.measurement.report === "observation"
          ? input.measurement.observedAt : input.measurement.measuredAt };
    const trace = { run, ...source, reportId: input.reportId, ...reading, receivedAt };
    appendFileSync(join(data, "diagnostics.log"), JSON.stringify(trace) + "\n");
  }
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
  const files = new Map<string, { object: Api["FileEvent"]["object"]; assetId?: string }>();
  let area: Api["OperatingArea"] | undefined;
  // The active log owns progress. Carry the last value into the next Run at archive time.
  db.exec("CREATE TABLE IF NOT EXISTS operatingArea(id INTEGER PRIMARY KEY, value TEXT NOT NULL)");
  if (!active) {
    const saved = db.prepare("SELECT value FROM operatingArea WHERE id=1").get();
    if (saved) {
      const value: unknown = JSON.parse(String(saved.value));
      if (!isOperatingArea(value)) throw Error("Invalid operating area");
      area = value;
    }
  }
  const features = new Map<string, [Api["FeatureEvent"], ...Api["FeatureEvent"][]]>();
  const terrain = new AbortController();
  const threads = new Map<
    string,
    { latest: Api["Sighting"]; sightings: Map<string, Api["Sighting"]> }
  >();
  const lastThread = new Map<string, number>();
  const delivery = new Map<string, "dispatched" | "handedOff">();
  const activity: Api["ActivityEvent"][] = [];
  const devices = new Map<string, Api["Device"]>();
  const pendingManagement = new Map<string, Api["ManagementEvent"]>();
  const openGrants = new Map<string, boolean>();
  const control = (pluginId: string) => ({
    pluginId,
    mayCommandAssets: auth ? auth.mayCommandAssets(pluginId) : openGrants.get(pluginId) ?? false,
  });
  type Job = Api["JobEvent"]["job"];
  const jobs = new Map<string, { job: Job; ongoing: boolean; results: Api["WorkingResults"] }>();
  function unfinishedJob(job: Job) {
    return job.execution.state === "pending" || job.execution.state === "running";
  }
  function unfinishedJobs(pluginId?: string) {
    return Array.from(jobs.values(), entry => entry.job)
      .filter(job => (!pluginId || job.pluginId === pluginId) && unfinishedJob(job))
      .map(liveJob);
  }
  function liveJob(job: Job) {
    const stale = unfinishedJob(job) && plugins.get(job.pluginId)!.contact.status === "no";
    return { ...job, stale };
  }
  const plugins = new Map<string, NonNullable<Records["plugins"]>[number]>();
  const availablePlugin = (id: string) => auth && !auth.hasRegistration(id) ? undefined : plugins.get(id);
  db.exec(
    "CREATE TABLE IF NOT EXISTS installations(hash BLOB PRIMARY KEY, run TEXT NOT NULL, pluginId TEXT NOT NULL)",
  );
  const gateways = new Map<string, GatewayRecord>();
  const participants = { interface: devices, plugin: plugins, gateway: gateways };
  type Timeline = {
    registration: Api["AssetRegistered"];
    current: Asset;
    work: WorkChange[];
    verdict: Asset["contact"];
    connections: (Api["Connected"] | Api["Disconnected"] | Api["Started"])[];
    changes: AssetChange[];
  };
  const assets = new Map<string, Timeline>();
  function registered(gatewayId: string, assetId: string) {
    const timeline = assets.get(assetId);
    if (timeline?.registration.source === gatewayId) return timeline;
  }
  function publish({ gateways = [], assets = [], ...changes }: Partial<RunRecords> = {}, lateReport?: Api["LateReport"]) {
    for (const asset of assets) markStale(asset, tasks);
    send({ gateways, assets, ...changes }, lateReport);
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
    if (entry.type === "dispatched" || entry.type === "handedOff") delivery.set(entry.taskId, entry.type);
    if ("job" in entry) {
      const { job } = entry;
      if (entry.type === "jobStarted") {
        const declaration = plugins.get(job.pluginId)!.pluginJobTypes.find(item => item.type === job.type);
        jobs.set(job.id, { job, ongoing: declaration?.mode === "ongoing", results: [] });
      } else {
        const current = jobs.get(job.id)!;
        current.job = job;
        if (entry.type === "jobResultsReplaced") {
          const { results, ...summary } = entry;
          current.results = results;
          activity.push(summary);
          return;
        }
      }
    }
    if (isActivityEvent(entry)) activity.push(entry);
    if ("object" in entry) {
      const { object, source } = entry;
      const assetId = source === "core" ? files.get(object.id)?.assetId : source;
      files.set(object.id, { object, assetId });
    }
    if ("feature" in entry) {
      const timeline = features.get(entry.feature.id);
      if (timeline) timeline.push(entry);
      else features.set(entry.feature.id, [entry]);
    }
    if (entry.type === "pluginControl" && mode === "open")
      openGrants.set(entry.pluginId, entry.mayCommandAssets);
    if (entry.type === "started") {
      for (const table of [plugins, gateways, devices])
        for (const participant of table.values()) participant.contact.status = "no";
      for (const timeline of assets.values()) timeline.connections.push(entry);
    }
    if (entry.type === "connected" || entry.type === "disconnected") {
      const session = entry.type === "connected" ? entry.actor : entry.session;
      const { id, name } = session;
      if (entry.type === "disconnected") participants[session.kind].get(id)!.contact.status = "no";
      else {
        const contact = { status: "yes", lastContactAt: entry.decidedAt } as const;
        switch (session.kind) {
          case "interface": devices.set(id, { ...session, contact }); break;
          case "plugin": plugins.set(id, { id, name, contact, pluginJobTypes: entry.pluginJobTypes ?? [] }); break;
          case "gateway": gateways.set(id, { assetIds: [], ...gateways.get(id), id, name, contact }); break;
        }
      }
      if (session.kind === "gateway")
        for (const assetId of gateways.get(id)!.assetIds) assets.get(assetId)!.connections.push(entry);
      return;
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
    if (entry.type === "registered") {
      gateways.get(entry.source)!.assetIds.push(entry.asset.id);
      assets.set(entry.asset.id, {
        registration: entry, current: structuredClone(entry.asset), verdict: entry.asset.contact,
        work: [], changes: [], connections: [],
      });
    } else if (entry.type === "taskRequested") {
      // Reserve creation order across Assets before reconciling each Asset separately.
      tasks.set(entry.task.id, entry.task);
      assets.get(entry.task.assetId)!.work.push(entry);
    } else if (entry.type === "settingRequested") assets.get(entry.assetId)!.changes.push(entry);
    else if ("assetId" in entry) assets.get(entry.assetId)?.work.push(entry);
    else if (entry.type === "task" || entry.type === "queue") assets.get(entry.source)!.work.push(entry);
    else if (entry.type === "backlog" || entry.type === "contact" || entry.type === "availability" || entry.type === "measured") {
      const timeline = assets.get(entry.source)!;
      if (entry.type === "contact") timeline.verdict = { status: entry.status };
      timeline.changes.push(entry);
    }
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
  const started: Api["Started"] = { type: "started", mode, ...decided("core", startedAt), area };
  index(started);
  for (const timeline of assets.values()) {
    const restored = replay(timeline);
    timeline.current = restored.asset;
    for (const task of restored.tasks ?? []) tasks.set(task.id, task);
  }
  if (active?.tornLog) saveIncompleteEntry(data, run, active.tornLog, startedAt);
  else if (active?.missingNewline) appendFileSync(path, "\n");
  writeEntry(started);
  interruptManagement("Core restarted");

  function presence(session: Api["Session"], online: boolean) {
    const { id } = session;
    if (session.kind === "interface") return publish();
    if (session.kind === "plugin") return publish({
      plugins: [plugins.get(id)!], jobs: unfinishedJobs(id), pluginControls: online ? [control(id)] : undefined,
    });
    const gateway = gateways.get(id)!;
    const affected = gateway.assetIds.map(assetId => {
      const { current, verdict } = assets.get(assetId)!;
      current.contact = online ? verdict : { status: "no" };
      return current;
    });
    publish({ gateways: [gateway], assets: affected });
  }
  function restartsGateway({ action }: Api["ManagementEvent"]) {
    return action.type === "restart" && action.target === "gateway";
  }
  function interruptManagement(reason: string, disconnectedGatewayId?: string) {
    for (const pending of pendingManagement.values()) {
      if (disconnectedGatewayId && (pending.gatewayId !== disconnectedGatewayId || restartsGateway(pending))) continue;
      append({ ...pending, decidedAt: now(), outcome: { status: "unknown", reason } });
    }
  }
  function disconnect(session: Api["Session"], actor: Api["Disconnected"]["actor"] = "core") {
    if (session.kind === "gateway") interruptManagement("Gateway disconnected", session.id);
    append({ type: "disconnected", ...decided(actor), session });
    presence(session, false);
  }
  function identify(input: Api["Connect"]) {
    const { kind, name } = input;
    if (auth && !("key" in input || "ticket" in input)) return "signIn";
    if (kind === "interface") {
      if ("ticket" in input && !auth) return "open";
      const user = "ticket" in input ? auth?.consume(input.ticket) : { id: input.deviceId, role: "admin" as const };
      if (!user) return "ticket";
      const actor = { kind, name, ...user };
      append({ type: "connected", ...decided(actor) });
      presence(actor, true);
      return actor;
    }
    const key = "key" in input ? auth?.program(kind, input.key, run) : undefined;
    if ("key" in input && !key) return "key";
    if (kind === "plugin") {
      const { pluginJobTypes = [] } = input;
      const distinct = (names: string[]) => names.every(name => name.trim()) && new Set(names).size === names.length;
      if (!distinct(pluginJobTypes.map(job => job.type))) return "invalid";
      for (const { options } of pluginJobTypes) {
        if (!distinct(options.map(option => option.name))) return "invalid";
        if (options.some(option => option.kind === "choice" && !option.choices.includes(option.default))) return "invalid";
      }
      const hash = "installationId" in input ? createHash("sha256").update(input.installationId).digest() : undefined;
      const resume = hash
        ? db.prepare("SELECT pluginId FROM installations WHERE hash=? AND run=?").get(hash, run)?.pluginId
        : key?.registrationId;
      const pluginId = typeof resume === "string" ? resume : id("P");
      if (plugins.get(pluginId)?.contact.status === "yes") return "busy";
      const actor = { kind, name, id: pluginId };
      append({ type: "connected", ...decided(actor), pluginJobTypes });
      if (key) auth?.bind(key.id, run, pluginId);
      if (hash && !resume)
        db.prepare("INSERT OR REPLACE INTO installations VALUES(?,?,?)").run(hash, run, pluginId);
      presence(actor, true);
      return actor;
    }
    const resume = "key" in input ? key?.registrationId
      : !input.previousRun || input.previousRun === run ? input.gatewayId : undefined;
    const existing = resume ? gateways.get(resume) : undefined;
    if (resume && !existing) return "unknown";
    if (existing?.contact.status === "yes") return "busy";
    const actor = { kind, id: resume ?? id("G"), name };
    append({ type: "connected", ...decided(actor) });
    presence(actor, true);
    if (key) auth?.bind(key.id, run, actor.id);
    return actor;
  }
  function refusedCommand(
    actor: Api["Session"],
    assetId: string,
    action: Api["AttemptedAction"],
    reason: string,
    doItNow?: true,
  ) {
    append({ type: "commandRefused", ...decided(actor), assetId, action, reason, doItNow });
    publish();
  }
  function cancellationTarget(task: Task): Api["CancellationTargets"][number] {
    return { taskId: task.id, ...(!delivery.has(task.id) && { confirmedBy: "core" }) };
  }
  function inspectRun(): Api["RunInspection"] {
    return {
      run,
      warning: "Ending a Run cannot stop physical motion.",
      ...(jobs.size && {
        unfinishedJobs: structuredClone(unfinishedJobs()),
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
    if (!admin(actor)) reason = "Only an Admin can do this.";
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
      type: "management", ...decided(actor), gatewayId, managementId, action,
      outcome: reason ? { status: "refused", reason } : { status: "relayed" },
    });
    publish();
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
    append({ type: "observed", source: measurement.sourceId, actor, measurement, region, receivedAt });
    const { sourceId, thread, observedAt, sensor, location } = measurement;
    const timeline = threads.get(sourceId + "." + thread)!;
    const sighting = timeline.sightings.get(observedAt)!;
    const late = actor.kind === "plugin" ? { pluginId: sourceId } : { assetId: sourceId };
    function share() {
      if (timeline.latest === sighting) publish({ observations: [sighting] });
      else publish({}, { ...late, ...sighting });
    }
    share();
    if (
      heightAt &&
      location.form === "bearing" &&
      ["camera", "thermal", "lidar", "radar", "human"].includes(sensor)
    ) {
      void terrainRegion(location, heightAt, terrain.signal).then((region) => {
        if (!region || terrain.signal.aborted || timeline.sightings.get(observedAt) !== sighting)
          return;
        append({ type: "refined", ...decided("core"), sourceId, thread, observedAt, region });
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
  function changeAsset({ current: asset, work }: Timeline, change: AssetChange) {
    append(change);
    if (!applyChange(asset, change) && change.type === "measured") {
      const { measurement, receivedAt } = change;
      return publish({}, { assetId: asset.id, receivedAt, measurement });
    }
    if (change.type === "backlog") reconcile(asset, work);
    publish({ assets: [asset] });
  }

  function initialWork(actor: Api["Contributor"], createdAt: string) {
    return {
      attribution: { createdBy: credit(actor), createdAt },
      execution: { state: "pending", eventTime: createdAt, cancelRequested: false },
    } as const;
  }
  function requestWork(asset: Asset, entry: Api["CancelRequested"] | Api["TaskRequested"]) {
    append(entry);
    publish({ assets: [asset], tasks: applyRequest(asset, tasks, entry) });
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
    const accepted = { type: "accepted", requestId } as const;
    const refuse = (reason: string): Reply => {
      if (message.type === "command")
        refusedCommand(actor, message.assetId, message.action, reason, message.doItNow);
      return { type: "refused", requestId, reason };
    };
    if (message.type === "selectArea" || message.type === "inspectRun" || message.type === "setPluginControl") {
      if (!admin(actor)) return refuse("Only an Admin can do this.");
      if (message.type === "inspectRun") return { ...accepted, inspection: inspectRun() };
      if (message.type === "selectArea") {
        const { outline } = message;
        if (outline.west >= outline.east || outline.south >= outline.north)
          return refuse("Draw a rectangle from southwest to northeast.");
        const selected: Api["OperatingArea"] = { outline, percent: 0, status: "downloading" };
        append({ type: "areaSelected", ...decided(actor), area: selected });
        publish({ area: selected });
        return accepted;
      }
      const { pluginId, mayCommandAssets } = message;
      if (!availablePlugin(pluginId))
        return refuse("Choose a Plugin with access to this Run.");
      append({ type: "pluginControl", ...decided(actor), pluginId, mayCommandAssets });
      auth?.setPluginControl(pluginId, mayCommandAssets);
      publish({ pluginControls: [control(pluginId)] });
      return accepted;
    }
    if (message.type === "observe") {
      const { measurement } = message;
      if (actor.kind !== "plugin" || measurement.sourceId !== actor.id)
        return refuse("A Plugin can only send its own sightings.");
      const receivedAt = now();
      if (!observe(actor, measurement, receivedAt)) return refuse("Invalid Observation polygon");
      recordReport(actor.id, message, receivedAt);
      return accepted;
    }
    if (actor.kind === "interface" && actor.role === "observer") return refuse("Only an Operator or Admin can do this.");
    if (message.type === "devices") {
      if (actor.kind !== "interface") return refuse("Only an Operator or Admin can do this.");
      return { ...accepted, devices: [...devices.values()] };
    }
    if (message.type === "startJob") {
      if (actor.kind === "gateway") return refuse("Interface or Plugin required");
      const { pluginId, jobType, target, options } = message;
      if (actor.kind === "plugin" && actor.id === pluginId)
        return refuse("Another Plugin required");
      const plugin = availablePlugin(pluginId);
      if (!plugin)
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
        const { kind, name, label } = option;
        const value = Object.hasOwn(options, name) ? options[name] : undefined;
        if (kind === "choice" && (typeof value !== "string" || !option.choices.includes(value)))
          return refuse(`Choose a listed value for “${label}”.`);
        if (kind === "number" && typeof value !== "number") return refuse(`Enter a number for “${label}”.`);
        if (kind === "text" && typeof value !== "string") return refuse(`Enter text for “${label}”.`);
      }
      const decidedAt = now();
      const job: Job = {
        id: id("J"), pluginId, type: jobType, target, options, ...initialWork(actor, decidedAt), resultCount: 0,
      };
      append({ type: "jobStarted", ...decided(actor, decidedAt), job });
      publish({ jobs: [liveJob(job)] });
      return { ...accepted, jobId: job.id };
    }
    if (message.type === "cancelJob" || message.type === "reportJob") {
      const { jobId } = message;
      const current = jobs.get(jobId);
      if (!current) return refuse("This Job is not in this Run.");
      const { job: previous, ongoing } = current;
      const { execution } = previous;
      if (!unfinishedJob(previous)) return refuse("This Job has already ended.");
      let job: Job;
      if (message.type === "cancelJob") {
        if (actor.kind === "gateway" || (actor.kind === "plugin" && actor.id === previous.pluginId))
          return refuse("Operator or another Plugin required");
        if (execution.cancelRequested) return refuse("Someone has already requested cancellation.");
        job = { ...previous, execution: { ...execution, cancelRequested: true } };
        append({ type: "jobCancelRequested", ...decided(actor), job });
      } else {
        if (actor.kind !== "plugin" || actor.id !== previous.pluginId)
          return refuse("Only the Plugin assigned to this Job can report its progress or results.");
        if (ongoing) {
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
      publish({ jobs: [liveJob(job)] });
      return { ...accepted, jobId };
    }
    if (message.type === "replaceFileNote" || message.type === "deleteFile") {
      if (actor.kind === "gateway") return refuse("Interface or Plugin required");
      const { objectId } = message;
      const previous = files.get(objectId)?.object;
      if (!previous || "deletedAt" in previous) return refuse("This file is no longer available.");
      const decidedAt = now();
      const { id, attribution } = previous;
      const decision = decided(actor, decidedAt);
      const entry: Api["FileEvent"] =
        message.type === "deleteFile"
          ? { ...decision, type: "fileDeleted", object: { id, attribution, deletedAt: decidedAt } }
          : { ...decision, type: "fileNoteReplaced", object: { ...previous, note: message.note } };
      append(entry);
      publish({ objects: [entry.object] });
      return { ...accepted, objectId };
    }
    if (message.type === "saveJobResult") {
      if (actor.kind !== "interface") return refuse("Only an Operator or Admin can do this.");
      const { jobId, result } = message;
      const feature = jobs.get(jobId)?.results.find((item) => isDeepStrictEqual(item, result));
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
      const previous = "featureId" in message ? features.get(message.featureId)?.at(-1)?.feature : undefined;
      if ("featureId" in message && (!previous || "deletedAt" in previous))
        return refuse("This drawing is no longer on the map.");
      const decidedAt = now();
      const identity = {
        id: previous?.id ?? id("M"),
        attribution: previous?.attribution ?? { createdBy: credit(actor), createdAt: decidedAt },
      };
      const decision = decided(actor, decidedAt);
      const entry: Api["FeatureEvent"] =
        message.type === "deleteFeature"
          ? { ...decision, type: "featureDeleted", feature: { ...identity, deletedAt: decidedAt } }
          : {
              ...decision,
              type: previous ? "featureReplaced" : "featureCreated",
              feature: { ...identity, ...message.feature },
            };
      append(entry);
      publish({ features: [entry.feature] });
      return { ...accepted, featureId: identity.id };
    }
    if (message.type === "command" || message.type === "cancel" || message.type === "setting" || message.type === "reorder") {
      if (actor.kind === "plugin" && !control(actor.id).mayCommandAssets) return refuse(controlDenied);
      if (actor.kind === "gateway")
        return refuse(message.type === "command" ? "Send Commands from the Interface." : "Interface required");
      if (message.type === "cancel") {
        const task = tasks.get(message.taskId);
        if (!task || !unfinished(task))
          return refuse("Choose a Task that is still in progress or waiting.");
        if (task.execution.cancelRequested)
          return refuse("Someone has already requested cancellation.");
        const asset = assets.get(task.assetId)!.current;
        requestWork(asset, {
          type: "cancelRequested", ...decided(actor), assetId: asset.id, targets: [cancellationTarget(task)],
        });
        return accepted;
      }
      const { assetId } = message;
      const timeline = assets.get(assetId);
      if (!timeline) return refuse("This Asset is not in this Run.");
      const { current: asset, registration } = timeline;
      if (message.type === "reorder") {
        const { wantedQueue } = message;
        const current = new Set(asset.wantedQueue);
        if (wantedQueue.length !== current.size || wantedQueue.some((id) => !current.has(id)))
          return refuse("Include each Task in the queue once.");
        if (asset.running && wantedQueue[0] !== asset.running.taskId)
          return refuse("Keep the running Task first.");
        if (asset.wantedQueue.some((id, i) => id !== wantedQueue[i] && !waiting(tasks.get(id)!)))
          return refuse("Only waiting Tasks can be reordered.");
        append({ type: "reordered", ...decided(actor), assetId, wantedQueue });
        asset.wantedQueue = [...wantedQueue];
        publish({ assets: [asset] });
        return accepted;
      }
      if (message.type === "setting") {
        const { setting } = message;
        if (!asset.description.settings.includes(setting.setting)) return refuse("This Asset cannot pause.");
        changeAsset(timeline, { type: "settingRequested", ...decided(actor), assetId, setting });
        return accepted;
      }
      const { action } = message;
      if (auth && !auth.hasRegistration(registration.source))
        return refuse("This Gateway can no longer accept new Tasks. Choose an Asset on another Gateway.");
      if (!asset.description.commands.includes(action.command))
        return refuse(`This Asset cannot ${actions[action.command]}.`);
      const { maxAltitude } = asset.description.limits;
      const altitude = action.command === "move-to" ? action.position.altitude
        : action.command === "takeoff" ? action.altitude : undefined;
      if (altitude !== undefined && maxAltitude !== undefined && altitude > maxAltitude)
        return refuse(
          `Too high. The limit is ${maxAltitude.toLocaleString("en-US", { maximumSignificantDigits: 21 })} m above sea level.`,
        );
      const decidedAt = now();
      const task: Api["TaskRequested"]["task"] = {
        id: id("T"), assetId, action, ...initialWork(actor, decidedAt),
      };
      const targets = message.doItNow
        ? [...tasks.values()]
            .filter((old) => old.assetId === assetId && unfinished(old))
            .map(cancellationTarget)
        : undefined;
      requestWork(asset, { type: "taskRequested", ...decided(actor, decidedAt), task, targets });
      return { ...accepted, taskId: task.id };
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
      const decidedAt = now();
      const answered = restartsGateway(pending)
        ? [...pendingManagement.values()].filter(r => r.gatewayId === actor.id && restartsGateway(r))
        : [pending];
      for (const request of answered) append({ ...request, outcome, source: actor.id, decidedAt });
      publish({ gateways: "value" in outcome ? [gateway] : [] });
      return accepted;
    }
    if (message.type === "gatewayDetails") {
      const { details } = message;
      append({ type: "gatewayDetails", source: actor.id, actor, details, receivedAt: now() });
      publish({ gateways: [gateways.get(actor.id)!] });
      return accepted;
    }
    if (message.type === "health") {
      const { health } = message;
      if (gateway.health !== health) {
        append({ type: "health", source: actor.id, actor, health, receivedAt: now() });
        publish({ gateways: [gateway] });
      }
      return accepted;
    }
    if (message.type !== "register") {
      const { assetId } = message;
      const timeline = registered(actor.id, assetId);
      if (!timeline) return refuse("Asset is not registered to this Gateway");
      const { current: asset, work } = timeline;
      if (message.type === "resumeAsset")
        return { ...accepted, assetId, lastThread: lastThread.get(assetId) ?? 0 };
      if (message.type === "confirmUnsent" || message.type === "handoff") {
        const task = tasks.get(message.taskId);
        if (!task || task.assetId !== assetId) return refuse("Unknown Task for this Asset");
        const receipt = { actor, source: actor.id, assetId, taskId: task.id };
        if (message.type === "handoff") {
          if (!unfinished(task)) return refuse("Unfinished Task required");
          append({ type: "handedOff", ...receipt, receivedAt: now() });
          publish();
          return accepted;
        }
        if (!task.execution.cancelRequested || task.execution.state !== "pending" || delivery.get(task.id) === "handedOff")
          return refuse("Pending cancellation before Fieldlink handoff required");
        const entry: Api["ConfirmedUnsent"] = { type: "confirmedUnsent", ...receipt, receivedAt: now() };
        append(entry);
        publish({ assets: [asset], tasks: [confirmUnsent(asset, tasks, entry)!] });
        return accepted;
      }
      if (message.type === "queue" || message.type === "task") {
        const ids = message.type === "queue" ? message.queue.taskIds : [message.update.taskId];
        if (ids.some((id) => tasks.get(id)?.assetId !== assetId))
          return refuse("Unknown Task for this Asset");
        const receivedAt = now();
        const { reportId, requestId, assetId: source, ...report } = message;
        append({ ...report, source, actor, receivedAt });
        recordReport(actor.id, message, receivedAt);
        const changed: Task[] = [];
        for (const [id, task] of reconcile(asset, work)) {
          if (isDeepStrictEqual(task, tasks.get(id))) continue;
          tasks.set(id, task);
          changed.push(task);
        }
        publish({ assets: [asset], tasks: changed });
        return accepted;
      }
      if (message.type === "backlog" || message.type === "contact" || message.type === "availability") {
        if (message.type === "backlog" && asset.catchingUp === (message.gatewayPending || message.fieldlinkPending))
          return accepted;
        if (message.type === "contact" && asset.contact.status === message.status) return accepted;
        if (message.type === "availability") {
          const command = unsupported(message.availableCommands, asset.description.commands);
          if (command) return refuse(`Command ${command} not declared`);
        }
        const { assetId: source, requestId, ...update } = message;
        changeAsset(timeline, { ...update, source, actor, receivedAt: now() });
        return accepted;
      }
      const { measurement } = message;
      if (measurement.report === "setting") {
        if (!asset.description.settings.includes(measurement.setting))
          return refuse(`Setting ${measurement.setting} not declared`);
      } else if (!asset.description.reports.includes(measurement.report)) {
        const kind = measurement.report;
        return refuse(`${kind.charAt(0).toUpperCase() + kind.slice(1)} not declared`);
      }
      const receivedAt = now();
      if (measurement.report === "observation") {
        if (measurement.sourceId !== assetId) return refuse("Observation source must match Asset");
        if (!observe(actor, measurement, receivedAt)) return refuse("Invalid Observation polygon");
      } else {
        changeAsset(timeline, { type: "measured", source: assetId, actor, measurement, receivedAt });
      }
      recordReport(actor.id, message, receivedAt);
      return accepted;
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
    publish({ gateways: [gateway], assets: [asset] });
    return { ...accepted, assetId: asset.id, lastThread: 0 };
  }
  function replay(timeline: Timeline, at?: string) {
    const asset = structuredClone(timeline.registration.asset);
    for (const change of timeline.changes)
      if (!at || eventTime(change) <= at) applyChange(asset, change);
    const connection = timeline.connections.findLast((event) => !at || event.decidedAt <= at);
    if (connection && connection.type !== "connected") asset.contact = { status: "no" };
    const past = reconcile(asset, timeline.work, at);
    markStale(asset, past);
    return { asset, tasks: past.size ? [...past.values()] : undefined };
  }
  function trail(assetId: string) {
    const timeline = assets.get(assetId);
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
      assets: [...assets.values()].filter(a => a.current.contact.status === "yes").length,
    }),
    identify,
    manage,
    inspectRun,
    archive(actor: Api["Ended"]["actor"], stop: boolean) {
      terrain.abort();
      if (area)
        db.prepare("INSERT OR REPLACE INTO operatingArea VALUES (1, ?)").run(JSON.stringify(area));
      interruptManagement("Run ended");
      append({ type: "ended", ...decided(actor), stop });
      finishArchive(data, run);
      db.close();
    },
    recordDispatch(gatewayId: string, records: Records) {
      for (const task of records.tasks ?? []) {
        if (delivery.has(task.id) || !unfinished(task) || !registered(gatewayId, task.assetId)) continue;
        append({ type: "dispatched", ...decided("core"), gatewayId, taskId: task.id });
      }
    },
    revoked: (id: string) => {
      if (plugins.has(id)) publish({ pluginControls: [control(id)] });
    },
    lastThread: (id: string) => lastThread.get(id) ?? 0,
    disconnect,
    heartbeat(session: Api["Session"]) {
      const record = participants[session.kind].get(session.id)!;
      record.contact.lastContactAt = now();
      if ("assetIds" in record) publish({ gateways: [record] });
      if ("pluginJobTypes" in record) publish({ plugins: [record] });
    },
    request,
    refusedCommand,
    providersSelected(actor: Api["InterfaceSession"], { tiles, terrain }: Api["MapProviders"]) {
      append({ type: "providersSelected", ...decided(actor), tiles: tiles.provider, terrain: terrain.provider });
      publish();
    },
    get activityCount() {
      return activity.length;
    },
    activity: (after: number, through: number) => activity.slice(after, through).sort(byEventTime),
    workHistory: (assetId: string) => assets.get(assetId)?.work.toSorted(byEventTime),
    trail,
    assetAt(assetId: string, at: string) {
      const timeline = assets.get(assetId);
      if (timeline && timeline.registration.decidedAt <= at) return replay(timeline, at);
    },
    sightings(sourceId: string, thread: number) {
      const timeline = threads.get(sourceId + "." + thread);
      if (!timeline) return;
      return [...timeline.sightings.values()].sort((a, b) =>
        a.measurement.observedAt.localeCompare(b.measurement.observedAt),
      );
    },
    assetSource: (id: string) => files.get(id)?.assetId,
    upload(actor: Api["Session"], input: Api["Upload"], bytes: Uint8Array): Api["UploadReply"] {
      const { requestId, name, note } = input;
      let origin;
      let createdBy: string;
      if (actor.kind === "gateway") {
        if (!input.assetId || !registered(actor.id, input.assetId))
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
      publish({ objects: [object] });
      return { type: "accepted", requestId, objectId: object.id };
    },
    download(objectId: string) {
      const file = files.get(objectId)?.object;
      if (file && !("deletedAt" in file)) return readFileSync(join(uploads, objectId));
    },
    jobResults: (id: string) => jobs.get(id)?.results,
    replaceJobResults(
      actor: Api["Session"],
      jobId: string,
      { requestId, results }: Api["ReplaceJobResults"],
    ): Api["JobResultsReply"] {
      const previous = jobs.get(jobId)?.job;
      if (actor.kind !== "plugin" || actor.id !== previous?.pluginId)
        return {
          type: "refused",
          requestId,
          reason: "Only the Plugin assigned to this Job can report its progress or results.",
        };
      if (results.some((result) => !validGeometry(result.geometry)))
        return { type: "refused", requestId, reason: "Invalid result geometry" };
      const job = { ...previous, resultCount: results.length };
      append({ type: "jobResultsReplaced", source: actor.id, actor, receivedAt: now(), job, results });
      publish({ jobs: [liveJob(job)] });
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
      append({ type: status === "failed" ? "areaFailed" : "areaProgress", ...decided("core"), area: updated });
      publish({ area: updated });
    },
    records: (): RunRecords => ({
      ...(area && { area }),
      ...(files.size && { objects: Array.from(files.values(), file => file.object) }),
      ...(features.size && {
        features: Array.from(features.values(), (events) => events.at(-1)!.feature),
      }),
      ...(threads.size && { observations: Array.from(threads.values(), (t) => t.latest) }),
      ...(jobs.size && { jobs: Array.from(jobs.values(), entry => liveJob(entry.job)) }),
      ...(plugins.size && {
        plugins: [...plugins.values()],
        pluginControls: [...plugins.keys()].map(control),
      }),
      gateways: [...gateways.values()],
      assets: Array.from(assets.values(), a => a.current),
      tasks: [...tasks.values()],
    }),
    close() {
      terrain.abort();
      db.close();
    },
  };
}
