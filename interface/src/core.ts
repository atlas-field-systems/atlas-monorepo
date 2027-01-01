// The live picture. Everything here comes from Core through the shared client.
import { shallow } from "zustand/shallow";
import type { Status } from "@atlas-field-systems/client";
import type { Api, Plugin } from "@atlas-field-systems/api";
import { create } from "zustand";
import { subscribeWithSelector } from "zustand/middleware";
import { metres, type Point } from "./geo";
import { join } from "./join";
import { idOf, landingOf } from "./sightings";
import { useUi } from "./ui";

export type Asset = Api["AssetRecord"];
export type Task = Api["TaskRecord"];
export type Gateway = Api["GatewayRecord"];
export type Sighting = Api["Sighting"];
export type Feature = Extract<Api["FeatureRecord"], { attribution: unknown; geometry: unknown }>;
export type Event = Api["ActivityEvent"];

export const desk = await join();

type Picture = ({ status: "live"; staleSince?: never } | { status: Exclude<Status, "live">; staleSince: number }) & {
  run: string;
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
function stable<T>(next: T[], previous?: T[]) {
  return previous && shallow(previous, next) ? previous : next;
}
function read(previous?: Picture): Picture {
  const { assets, tasks = [], gateways, plugins = [], pluginControls: controls = [], observations = [], features = [], area } = desk.picture();
  // The client keeps each unchanged record, even though picture() returns a new array.
  let sightings = previous?.sightings ?? [];
  if (!shallow(observations, observed)) {
    observed = observations;
    const shown = new Map(sightings.map(s => [idOf(s), s]));
    sightings = observations.map(next => steady(next, shown.get(idOf(next))))
      .sort((a, b) => byNumber.compare(idOf(a), idOf(b)));
  }
  const active = features.filter((f): f is Feature => "geometry" in f && "attribution" in f);
  const status = desk.status();
  return {
    run: desk.run, area,
    ...(status === "live" ? { status } : { status, staleSince: previous?.staleSince ?? Date.now() }),
    assets: stable(assets, previous?.assets), tasks: stable(tasks, previous?.tasks), gateways: stable(gateways, previous?.gateways),
    plugins: stable(plugins, previous?.plugins), controls: stable(controls, previous?.controls),
    sightings: stable(sightings, previous?.sightings), features: stable(active, previous?.features),
  };
}
export const usePicture = create<Picture>()(subscribeWithSelector(() => read()));
export const useLive = () => usePicture(p => p.status === "live");
export const useAsset = (id?: string) => usePicture(p => p.assets.find(a => a.id === id));

type Sample = Point & { time: number; altitude?: number; heading?: number };
export type Fix = Sample & { speed?: number };
type Motion = { last: Sample; previous?: Sample };
/** Trails by Asset ID. Loaded from Core when opened, then extended by live and late reports. */
export const useTrails = create<Record<string, Fix[]>>(() => ({}));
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
function trailFix(last: Sample, trail: Fix[], at = trail.length) {
  let from = at - 1;
  while (from > 0 && last.time - trail[from]!.time < speedWindow) from--;
  return { ...last, speed: speedSince(last, trail[from]) };
}

/** Core returns the complete trail. Buffer only the corrections that can race that read. */
type OpenTrail = { stop: () => void } & (
  | { state: "loading"; arriving: Map<number, Sample> }
  | { state: "ready" | "failed" }
);
const opened = new Map<string, OpenTrail>();
export function openTrail(id: string) {
  const open = opened.get(id);
  if (open) {
    if (open.state === "failed" && useUi.getState().selected?.id !== id) void load(id, open.stop);
    return;
  }
  const stop = desk.watchLateReport(id, late => {
    if ("assetId" in late && late.measurement.report === "position") extend(id, sample(late.measurement));
  });
  void load(id, stop);
}
useUi.subscribe(ui => ui.selected, selected => {
  if (selected?.type !== "asset") return;
  const open = opened.get(selected.id);
  if (open?.state === "failed") void load(selected.id, open.stop);
});
async function load(id: string, stop: () => void) {
  const arriving = new Map<number, Sample>();
  const open: OpenTrail = { state: "loading", arriving, stop };
  opened.set(id, open);
  const history = await desk.trail(id).catch(() => undefined);
  if (opened.get(id) !== open) return;
  opened.set(id, { state: history ? "ready" : "failed", stop });
  if (!history) return;
  const samples = new Map<number, Sample>();
  for (const { measurement } of history.points) {
    const fix = sample(measurement);
    samples.set(fix.time, fix);
  }
  for (const [time, fix] of arriving) samples.set(time, fix);
  const trail: Fix[] = [];
  for (const fix of [...samples.values()].sort((a, b) => a.time - b.time)) trail.push(trailFix(fix, trail));
  useTrails.setState({ [id]: trail });
}
/** Puts one more Position where its time belongs. */
function extend(id: string, fix: Sample) {
  const { time } = fix;
  const open = opened.get(id);
  if (open?.state === "loading") open.arriving.set(time, fix);
  const trail = useTrails.getState()[id];
  if (!trail) return;
  const at = trail.findLastIndex(f => f.time < time) + 1;
  const next = trail.toSpliced(at, trail[at]?.time === time ? 1 : 0, trailFix(fix, trail, at));
  // Once the following fix is old enough to start the window, the insertion no longer matters.
  for (let i = at + 1; i < next.length; i++) {
    const sample = next[i]!;
    if (sample.time - next[at + 1]!.time >= speedWindow) break;
    next[i] = trailFix(sample, next, i);
  }
  useTrails.setState({ [id]: next });
}

type Gap = NonNullable<typeof desk.outage> & { before: Picture };
export type Outage = Gap & { type: "outage"; events: Event[] };
type Batch = Outage | { type: "live"; events: Event[] };
/** Publish the whole feed and the batch that extended it together. A new Run starts without a batch. */
export const useActivity = create<{ events: Event[]; batch?: Batch }>(() => ({ events: [] }));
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
      const batch: Batch = gap && through === gap.through ? { type: "outage", ...gap, events } : { type: "live", events };
      if (batch.type === "outage") gaps.shift();
      useActivity.setState({ events: previous.concat(events), batch });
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
    const last = sample(position);
    if (motion && (last.time < motion.last.time || shallow(last, motion.last))) continue;
    const previous = motion?.last.time === last.time ? motion.previous : motion?.last;
    useMotion.setState({ [asset.id]: { last, previous } });
    extend(asset.id, last);
  }
}
track(usePicture.getState().assets);

function sync() {
  const old = usePicture.getState();
  const next = read(old);
  if (next.run !== old.run) {
    useUi.getState().select(); // What was selected, and the times picked, belong to the last Run.
    useUi.setState(({ notices }) => ({ seen: {}, left: undefined, missed: undefined, notices: notices.filter(n => !n.missed) }));
    gaps = [];
    opened.forEach(trail => trail.stop());
    opened.clear();
    useActivity.setState({ events: [] }, true);
    useTrails.setState({}, true);
    useMotion.setState({}, true);
  }
  if (old.status !== "live" && next.status === "live") {
    for (const [id, open] of opened) void load(id, open.stop);
    if (desk.outage) gaps.push({ ...desk.outage, before: old });
  }
  if (next.assets !== old.assets) track(next.assets);
  if (!shallow(old, next)) usePicture.setState(next, true);
  syncEvents().catch(() => {}); // The next update asks again.
}
desk.watchPicture(sync);
desk.watchStatus(sync); // Losing Core changes no records.

export const useNow = create(() => Date.now());
setInterval(() => useNow.setState(Date.now(), true), 1000);
