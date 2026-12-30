// The live picture. Everything here comes from Core through the shared client.
import { connect, type Status } from "@atlas-field-systems/client";
import type { Api } from "@atlas-field-systems/api";
import { create } from "zustand";
import { metres, type Point } from "./geo";
import { idOf, landingOf } from "./sightings";
import { useUi } from "./ui";

export type Asset = Api["AssetRecord"];
export type Task = Api["TaskRecord"];
export type Gateway = Api["GatewayRecord"];
export type Sighting = Api["Sighting"];
export type Feature = Extract<Api["FeatureRecord"], { attribution: unknown; geometry: unknown }>;
export type Plugin = NonNullable<ReturnType<typeof desk.picture>["plugins"]>[number];
export type Event = Api["ActivityEvent"];

function device() {
  const id = localStorage.getItem("atlas-device") ?? crypto.randomUUID();
  localStorage.setItem("atlas-device", id);
  const name = /Mac/.test(navigator.userAgent) ? "Mac" : /Windows/.test(navigator.userAgent) ? "Windows PC" : "Linux PC";
  return { kind: "interface" as const, name, deviceId: id };
}
async function join() {
  for (;;) {
    try {
      return await connect(location.origin, device());
    } catch (error) {
      document.querySelector(".boot")!.textContent = "Waiting for Core. " + (error as Error).message;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
}
export const desk = await join();

type Picture = {
  run: string; status: Status; staleSince?: number;
  assets: Asset[]; tasks: Task[]; gateways: Gateway[]; plugins: Plugin[]; controls: Api["PluginControl"][]; sightings: Sighting[]; features: Feature[];
  /** The ground whose map data Core keeps for work without internet. */
  area?: Api["OperatingArea"];
};
const byNumber = new Intl.Collator("en", { numeric: true });
let observed: Sighting[] | undefined;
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
function read(shown: Sighting[] = []): Picture {
  const { assets, tasks = [], gateways, plugins = [], pluginControls: controls = [], observations = [], features = [], area } = desk.picture();
  // The client keeps each unchanged record, even though picture() returns a new array.
  let sightings = shown;
  if (!observed || !same(observed, observations)) {
    observed = observations;
    const previous = new Map(shown.map(s => [idOf(s), s]));
    sightings = observations.map(next => steady(next, previous.get(idOf(next))))
      .sort((a, b) => byNumber.compare(idOf(a), idOf(b)));
  }
  return { run: desk.run, status: desk.status(), area, assets, tasks, gateways, plugins, controls, sightings, features: features.filter((f): f is Feature => "geometry" in f && "attribution" in f) };
}
export const usePicture = create<Picture>(() => read());
export const useAsset = (id?: string) => usePicture(p => p.assets.find(a => a.id === id));

type Sample = Point & { time: number; altitude?: number; heading?: number };
export type Fix = Sample & { speed?: number };
type Motion = { last: Sample; previous?: Sample };
/** Trails by Asset ID. Loaded from Core when opened, then extended by live and late reports. */
export const useTrails = create<Record<string, Fix[]>>(() => ({}));
/** The last two fixes of every Asset, for current speed and smooth movement. */
export const useMotion = create<Record<string, Motion>>(() => ({}));
/** The Run's activity feed, oldest first. */
export const useEvents = create<Event[]>(() => []);

type Position = Extract<Asset["reports"][number], { report: "position" }>;
export function report<K extends Asset["reports"][number]["report"]>(asset: Asset, kind: K) {
  return asset.reports.find(r => r.report === kind) as Extract<Asset["reports"][number], { report: K }> | undefined;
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
function trailFix(position: Position, trail: Fix[], at = trail.length) {
  let from = at - 1;
  const last = sample(position);
  while (from > 0 && last.time - trail[from].time < speedWindow) from--;
  return { ...last, speed: speedSince(last, trail[from]) };
}

/** Open trails. Every Position known of each by measurement time, however it arrived. */
type OpenTrail = { known: Map<number, Position>; arriving?: Set<number>; failed: boolean; stop(): void };
const opened = new Map<string, OpenTrail>();
export function openTrail(id: string) {
  const open = opened.get(id);
  if (open) {
    const prefetch = useUi.getState().selected?.id !== id;
    if (open.failed && prefetch) void load(id);
    return;
  }
  const stop = desk.watchLateReport(id, late => {
    if ("assetId" in late && late.measurement.report === "position") extend(id, late.measurement);
  });
  opened.set(id, { known: new Map(), failed: false, stop });
  void load(id);
}
useUi.subscribe(({ selected }, old) => {
  if (selected !== old.selected && selected?.type === "asset" && opened.get(selected.id)?.failed) void load(selected.id);
});
/** Adds Core's copy to what arrived while it was on its way. */
async function load(id: string) {
  const open = opened.get(id)!;
  const { known } = open;
  const arriving = new Set<number>();
  open.arriving = arriving;
  open.failed = false;
  const history = await desk.trail(id).catch(() => undefined);
  const currentRead = opened.get(id)?.arriving === arriving;
  if (!currentRead) return;
  open.arriving = undefined;
  if (!history) {
    open.failed = true;
    return;
  }
  for (const { measurement } of history.points) {
    const time = Date.parse(measurement.measuredAt);
    if (!arriving.has(time)) known.set(time, measurement);
  }
  const trail: Fix[] = [];
  for (const [, position] of [...known].sort(([a], [b]) => a - b)) trail.push(trailFix(position, trail));
  useTrails.setState({ [id]: trail });
}
/** Puts one more Position where its time belongs. */
function extend(id: string, position: Position) {
  const open = opened.get(id);
  if (!open) return;
  const { known } = open;
  const time = Date.parse(position.measuredAt);
  open.arriving?.add(time);
  known.set(time, position);
  const trail = useTrails.getState()[id];
  if (!trail) return; // Still loading. It joins the others then.
  const at = trail.findLastIndex(f => f.time < time) + 1;
  const next = trail.toSpliced(at, trail[at]?.time === time ? 1 : 0, trailFix(position, trail, at));
  // Once the following fix is old enough to start the window, the insertion no longer matters.
  for (let i = at + 1; i < next.length && next[i].time - next[at + 1].time < speedWindow; i++) {
    next[i] = trailFix(known.get(next[i].time)!, next, i);
  }
  useTrails.setState({ [id]: next });
}

function same<T>(a: T[], b: T[]) {
  return a === b || a.length === b.length && a.every((value, i) => value === b[i]);
}
type Gap = NonNullable<typeof desk.outage> & { before: Picture };
/** The last outage Core has told all about. What the page showed before it, and exactly what happened meanwhile. */
export const useOutage = create<{ last?: Gap & { events: Event[] } }>(() => ({}));
let gaps: Gap[] = [];
let loading = false;
let loaded = 0;
/** Reads the activity feed up to what Core has announced. An outage is read by itself, so its events stay apart. */
async function syncEvents() {
  if (loading) return;
  loading = true;
  try {
    for (;;) {
      const { run, activityCount = 0 } = desk, gap = gaps[0];
      const through = !gap ? activityCount : loaded < gap.after ? gap.after : gap.through;
      if (desk.status() !== "live" || through === loaded && !gap) return;
      const events = await desk.activity({ run, after: loaded, through });
      if (run !== desk.run) continue;
      loaded = through;
      if (gap && through === gap.through) {
        gaps.shift();
        useOutage.setState({ last: { ...gap, events } });
      }
      useEvents.setState(all => [...all, ...events], true);
    }
  } finally {
    loading = false;
  }
}

function track(assets: Asset[]) {
  for (const asset of assets) {
    const position = report(asset, "position");
    if (!position) continue;
    const motion = useMotion.getState()[asset.id];
    const last = motion?.last;
    const time = Date.parse(position.measuredAt);
    if (last && time < last.time) continue;
    const correction = last?.time === time;
    if (correction && last.latitude === position.position.latitude && last.longitude === position.position.longitude
      && last.altitude === position.position.altitude && last.heading === position.heading) continue;
    const previous = correction ? motion.previous : last;
    useMotion.setState({ [asset.id]: { last: sample(position), previous } });
    extend(asset.id, position);
  }
}
track(usePicture.getState().assets);

function sync() {
  const old = usePicture.getState();
  const next = read(old.sightings);
  if (next.run !== old.run) {
    useUi.getState().select(); // What was selected, and the times picked, belong to the last Run.
    useUi.setState(({ notices }) => ({ seen: {}, left: undefined, missed: undefined, notices: notices.filter(n => !n.missed) }));
    loaded = 0;
    gaps = [];
    opened.forEach(trail => trail.stop());
    opened.clear();
    useEvents.setState([], true);
    useTrails.setState({}, true);
    useMotion.setState({}, true);
  }
  if (old.status !== "live" && next.status === "live") {
    for (const id of opened.keys()) void load(id);
    if (desk.outage) gaps.push({ ...desk.outage, before: old });
  }
  for (const key of ["assets", "tasks", "gateways", "plugins", "controls", "sightings", "features"] as const)
    if (same<unknown>(old[key], next[key])) (next[key] as unknown[]) = old[key];
  next.staleSince = next.status === "live" ? undefined : old.staleSince ?? Date.now();
  if (next.assets !== old.assets) track(next.assets);
  if ((Object.keys(next) as (keyof Picture)[]).some(key => next[key] !== old[key])) usePicture.setState(next);
  syncEvents().catch(() => {}); // The next update asks again.
}
desk.watchPicture(sync);
desk.watchStatus(sync); // Losing Core changes no records.

export const useNow = create(() => Date.now());
setInterval(() => useNow.setState(Date.now(), true), 1000);
