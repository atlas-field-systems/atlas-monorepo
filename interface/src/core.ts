// The live picture. Everything here comes from Core through the shared client.
import { shallow } from "zustand/shallow";
import { logout, type Status } from "@atlas-field-systems/client";
import type { Api } from "@atlas-field-systems/api";
import { create } from "zustand";
import { subscribeWithSelector } from "zustand/middleware";
import { between, metres, type Point } from "./geo";
import { join } from "./join";
import { idOf, landingOf } from "./sightings";

export type Asset = Api["AssetRecord"];
export type Task = Api["TaskRecord"];
export type Gateway = Api["GatewayRecord"];
export type Sighting = Api["Sighting"];
export type Feature = Extract<Api["FeatureRecord"], { attribution: unknown; geometry: unknown }>;
export type StoredFile = Extract<Api["ObjectRecord"], { attribution: unknown; name: unknown }>;
export type Event = Api["ActivityEvent"];

export const desk = await join();
const { session } = desk;
if (session.kind !== "interface") throw new Error("Core opened a session for a " + session.kind);
/** Who is signed in here. Core ends the session when their role changes. */
export const me = session;

type Picture = Pick<typeof desk.current, "assets" | "tasks" | "gateways" | "plugins" | "pluginControls" | "area"> & {
  run: string; sightings: Sighting[]; features: Feature[]; files: StoredFile[]; work: ReadonlyMap<string, readonly Task[]>;
} & ({ status: "live"; staleSince?: never } | { status: Exclude<Status, "live">; staleSince: number });
const byNumber = new Intl.Collator("en", { numeric: true });
let observed: readonly Sighting[] | undefined;
let shapes: readonly Api["FeatureRecord"][] | undefined;
let stored: readonly Api["ObjectRecord"][] | undefined;
const waits = new WeakMap<Sighting, "waiting" | "over">();
/** Core sends the whole wedge a camera looks along first and the ground it lands on a moment later. The last landing stays up until then. */
function steady(next: Sighting, shown?: Sighting) {
  if (!shown || !landingOf(shown) || landingOf(next) || waits.get(next) === "over") return next;
  if (!waits.has(next)) {
    waits.set(next, "waiting");
    setTimeout(() => { waits.set(next, "over"); observed = undefined; sync(); }, 150);
  }
  return shown;
}
function read(previous?: Picture): Picture {
  const { assets, tasks, gateways, plugins, pluginControls, observations, features, objects, area } = desk.current;
  let sightings = previous?.sightings ?? [];
  if (observations !== observed) {
    observed = observations;
    const shown = new Map(sightings.map(s => [idOf(s), s]));
    sightings = observations.map(next => steady(next, shown.get(idOf(next))))
      .sort((a, b) => byNumber.compare(idOf(a), idOf(b)));
  }
  const active = previous && features === shapes ? previous.features
    : features.filter((f): f is Feature => "geometry" in f && "attribution" in f);
  shapes = features;
  const files = previous && objects === stored ? previous.files : objects.filter((o): o is StoredFile => "name" in o && "attribution" in o);
  stored = objects;
  const status = desk.status();
  return {
    run: desk.run, area, assets, tasks, gateways, plugins, pluginControls, sightings, features: active, files,
    work: tasks === previous?.tasks ? previous.work : Map.groupBy(tasks, t => t.assetId),
    ...(status === "live" ? { status } : { status, staleSince: previous?.staleSince ?? Date.now() }),
  };
}
export const usePicture = create<Picture>()(subscribeWithSelector(() => read()));
const noTasks: readonly Task[] = [];
export const useTasks = (id: string) => usePicture(p => p.work.get(id) ?? noTasks);
export const useLive = () => usePicture(p => p.status === "live");
const roles = ["observer", "operator", "admin"] as const;
/** Whether the person signed in has this role or a higher one. */
export const hasRole = (role: typeof roles[number]) => roles.indexOf(me.role) >= roles.indexOf(role);
/** Whether Core would take a request that needs this role right now. */
export const useMay = (role: "operator" | "admin") => useLive() && hasRole(role);
/** Ends this browser's session. The reload asks who signs in next. */
export async function signOut() {
  await logout(location.origin);
  location.reload();
}
export const useAsset = (id?: string) => usePicture(() => id === undefined ? undefined : desk.asset(id));
export const sourceName = (id: string) => desk.asset(id)?.name ?? desk.plugin(id)?.name ?? id;

type Sample = Point & { time: number; altitude?: number; heading?: number };
export type Fix = Sample & { speed?: number };
type Motion = { last: Sample; previous?: Sample; until: number; at: (time: number) => Point };
/** The last two fixes of every Asset, for current speed and smooth movement. */
export const useMotion = create<Record<string, Motion>>(() => ({}));

type Report = Asset["reports"][number];
type Position = Extract<Report, { report: "position" }>;
export function report<K extends Report["report"]>(asset: Asset, kind: K) {
  return asset.reports.find((r): r is Extract<Report, { report: K }> => r.report === kind);
}
function sample({ measuredAt, position, heading }: Position): Sample {
  return { ...position, time: Date.parse(measuredAt), heading };
}
function speedSince(last: Sample, previous?: Sample) {
  if (previous && last.time > previous.time) return metres(previous, last) / ((last.time - previous.time) / 1000);
}
/** Current speed uses the nearest earlier measurement. The trail's chart uses a longer window. */
export function currentFix(motion?: Motion, trail?: Fix[]): Fix | undefined {
  if (!motion) return;
  const { last, previous } = motion;
  const earlier = trail?.findLast(f => f.time < last.time);
  const from = earlier && (!previous || earlier.time >= previous.time) ? earlier : previous;
  return { ...last, speed: speedSince(last, from) };
}
export function useCurrentFix(id?: string) {
  const motion = useMotion(m => id === undefined ? undefined : m[id]);
  const trail = useTrails(t => id === undefined ? undefined : t[id]);
  return currentFix(motion, trail);
}
// Speed over about three seconds, so one uneven report does not spike the graph.
const speedWindow = 2500;
function speeds(trail: Fix[], changed?: number) {
  // Once the next sample can start a window, changing this one no longer matters.
  const next = changed === undefined ? undefined : trail[changed + 1];
  for (let i = changed ?? 0; i < trail.length; i++) {
    const fix = trail[i]!;
    if (next && fix.time - next.time >= speedWindow) break;
    let from = i - 1;
    while (from > 0 && fix.time - trail[from]!.time < speedWindow) from--;
    trail[i] = { ...fix, speed: speedSince(fix, trail[from]) };
  }
}

// A history read can race live updates, late arrivals and corrections at the same time.
// Keep only arrivals during that read. A new read or Run supersedes the old one.
export function history<T>(when: (value: T) => number, recalculate?: (list: T[], changed?: number) => void) {
  type Source = { read: () => Promise<T[]>; stop: () => void; duringRead: "live" | "buffer" };
  type State = Source & ({ status: "reading"; pending: Map<number, T> } | { status: "ready" | "failed" });
  const opened = new Map<string, State>();
  const useRows = create<Record<string, T[]>>(() => ({}));
  async function load(id: string, { read, stop, duringRead }: Source) {
    const pending = new Map<number, T>();
    const active: State = { status: "reading", pending, read, stop, duringRead };
    opened.set(id, active);
    const rows = await read().catch(() => undefined);
    if (opened.get(id) !== active) return;
    if (!rows && duringRead === "buffer") {
      stop();
      opened.delete(id);
      return;
    }
    opened.set(id, { status: rows ? "ready" : "failed", read, stop, duringRead });
    if (!rows) return;
    const all = new Map(rows.map(row => [when(row), row]));
    for (const [time, row] of pending) all.set(time, row);
    const sorted = [...all.values()].sort((a, b) => when(a) - when(b));
    recalculate?.(sorted);
    useRows.setState({ [id]: sorted });
  }
  function append(id: string, row: T) {
    const active = opened.get(id);
    const time = when(row);
    if (active?.status === "reading") {
      active.pending.set(time, row);
      if (active.duringRead === "buffer") return;
    }
    const rows = useRows.getState()[id];
    if (!rows) return;
    const at = rows.findLastIndex(point => when(point) < time) + 1;
    const replace = at < rows.length && when(rows[at]!) === time;
    const next = rows.toSpliced(at, Number(replace), row);
    recalculate?.(next, at);
    useRows.setState({ [id]: next });
  }
  function retry(id: string) {
    const open = opened.get(id);
    if (open?.status === "failed") void load(id, open);
  }
  usePicture.subscribe(p => p.run, () => {
    for (const entry of opened.values()) entry.stop();
    opened.clear();
    useRows.setState({}, true);
  });
  usePicture.subscribe(p => p.status, status => {
    if (status === "live") opened.forEach((entry, id) => void load(id, entry));
  });
  return { useRows, append, retry, open(id: string, source: (add: (row: T) => void) => Source) {
    if (!opened.has(id)) void load(id, source(row => append(id, row)));
  } };
}

const trails = history<Fix>(fix => fix.time, speeds);
export const useTrails = trails.useRows;
export const retryTrail = trails.retry;
export function openTrail(id: string) {
  trails.open(id, add => ({
    duringRead: "live",
    read: async () => (await desk.trail(id)).points.map(p => sample(p.measurement)),
    stop: desk.watchLateReport(id, late => {
      if ("assetId" in late && late.measurement.report === "position") add(sample(late.measurement));
    }),
  }));
}

export function assetOf(event: Event): string | undefined {
  if ("assetId" in event && typeof event.assetId === "string") return event.assetId;
  if (event.type === "registered") return event.asset.id;
  if (event.type === "taskRequested") return event.task.assetId;
  if (event.source.startsWith("A")) return event.source;
}

type Gap = NonNullable<typeof desk.outage> & { before: Picture };
export type Outage = Gap & { type: "outage"; events: Event[] };
type Batch = Outage | { type: "live"; events: Event[] };
/** Publish the whole feed and the batch that extended it together. A new Run starts without a batch. */
type Activity = { events: Event[]; batch?: Batch; byAsset: ReadonlyMap<string, Event[]> };
const empty: Event[] = [];
export const useActivity = create<Activity>(() => ({ events: empty, byAsset: new Map() }));
export const useAssetEvents = (id: string) => useActivity(a => a.byAsset.get(id) ?? empty);
let gaps: Gap[] = [];
let loading = false;
/** Reads the activity feed up to what Core has announced. An outage is read by itself, so its events stay apart. */
async function syncEvents() {
  if (loading) return;
  loading = true;
  try {
    for (;;) {
      const { run, activityCount = 0 } = desk, gap = gaps.at(0);
      const previous = useActivity.getState().events, after = previous.length;
      const through = !gap ? activityCount : after < gap.after ? gap.after : gap.through;
      if (desk.status() !== "live" || through === after && !gap) return;
      const events = await desk.activity({ run, after, through });
      if (run !== desk.run) continue;
      const batch: Batch = through === gap?.through ? { type: "outage", ...gap, events } : { type: "live", events };
      if (batch.type === "outage") gaps.shift();
      const byAsset = new Map(useActivity.getState().byAsset);
      for (const [id, additions] of Map.groupBy(events, assetOf))
        if (id) byAsset.set(id, (byAsset.get(id) ?? empty).concat(additions));
      useActivity.setState({ events: previous.concat(events), batch, byAsset });
    }
  } finally {
    loading = false;
  }
}

function track(assets: readonly Asset[], before: readonly Asset[] = []) {
  for (const [i, asset] of assets.entries()) {
    if (asset === before[i]) continue;
    const position = report(asset, "position");
    if (!position) continue;
    const motion = useMotion.getState()[asset.id];
    const last = sample(position);
    if (motion && (last.time < motion.last.time || shallow(last, motion.last))) continue;
    const previous = motion?.last.time === last.time ? motion.previous : motion?.last;
    // Interpolate only consecutive fixes. A correction starts from the position already on screen.
    const now = performance.now();
    const duration = previous && last.time - previous.time;
    const smooth = duration && duration < 3000 && metres(previous, last) < 300;
    const from = smooth && motion ? motion.at(now) : last;
    const until = now + (smooth ? duration : 1);
    const at = (time: number) => between(from, last, (time - now) / (until - now));
    useMotion.setState({ [asset.id]: { last, previous, until, at } });
    trails.append(asset.id, last);
  }
}
track(usePicture.getState().assets);

export const beforeNewRun = new Set<() => void>();
function sync() {
  const old = usePicture.getState();
  const next = read(old);
  if (next.run !== old.run) {
    for (const reset of beforeNewRun) reset();
    gaps = [];
    useActivity.setState(useActivity.getInitialState(), true);
    useMotion.setState({}, true);
  }
  if (old.status !== "live" && next.status === "live" && desk.outage) gaps.push({ ...desk.outage, before: old });
  if (next.assets !== old.assets) track(next.assets, old.assets);
  if (!shallow(old, next)) usePicture.setState(next, true);
  syncEvents().catch(() => {}); // The next update asks again.
}
desk.watchPicture(sync);
desk.watchStatus(sync); // Losing Core changes no records.

export const useNow = create(() => Date.now());
setInterval(() => useNow.setState(Date.now(), true), 1000);
