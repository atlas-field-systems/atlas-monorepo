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
const waits = new WeakMap<Sighting, "waiting" | "over">();
/** Core sends the whole wedge a camera looks along first and the ground it lands on a moment later. The last landing stays up until then. */
function steady(next: Sighting, shown?: Sighting) {
  if (!shown || !landingOf(shown) || landingOf(next) || waits.get(next) === "over") return next;
  if (!waits.has(next)) {
    waits.set(next, "waiting");
    setTimeout(() => { waits.set(next, "over"); sync(); }, 150);
  }
  return shown;
}
function read(shown: Sighting[] = []): Picture {
  const { assets, tasks = [], gateways, plugins = [], pluginControls: controls = [], observations = [], features = [], area } = desk.picture();
  const sightings = observations.map(next => steady(next, shown.find(s => idOf(s) === idOf(next)))).sort((a, b) => byNumber.compare(idOf(a), idOf(b)));
  return { run: desk.run, status: desk.status(), area, assets, tasks, gateways, plugins, controls, sightings, features: features.filter((f): f is Feature => "geometry" in f && "attribution" in f) };
}
export const usePicture = create<Picture>(() => read());
export const useAsset = (id?: string) => usePicture(p => p.assets.find(a => a.id === id));

export type Fix = Point & { time: number; altitude?: number; heading?: number; speed: number };
/** Trails by Asset ID. Loaded from Core when opened, then extended by live and late reports. */
export const useTrails = create<Record<string, Fix[]>>(() => ({}));
/** The last two fixes of every Asset, for current speed and smooth movement. */
export const useMotion = create<Record<string, { last: Fix; previous?: Fix }>>(() => ({}));
/** The Run's activity feed, oldest first. */
export const useEvents = create<Event[]>(() => []);

type Position = Extract<Asset["reports"][number], { report: "position" }>;
export function report<K extends Asset["reports"][number]["report"]>(asset: Asset, kind: K) {
  return asset.reports.find(r => r.report === kind) as Extract<Asset["reports"][number], { report: K }> | undefined;
}
function fix({ measuredAt, position, heading }: Position, previous?: Fix): Fix {
  const time = Date.parse(measuredAt);
  const here = { latitude: position.latitude, longitude: position.longitude };
  const speed = previous && time > previous.time ? metres(previous, here) / ((time - previous.time) / 1000) : 0;
  return { ...here, time, altitude: position.altitude, heading, speed };
}
// Speed over about three seconds, so one uneven report does not spike the graph.
function trailOf(positions: Position[]) {
  const fixes: Fix[] = [];
  for (const p of positions) {
    let from = fixes.length - 1;
    const time = Date.parse(p.measuredAt);
    while (from > 0 && time - fixes[from].time < 2500) from--;
    fixes.push(fix(p, fixes[from]));
  }
  return fixes;
}

/** Open trails. Every Position known of each by measurement time, however it arrived. */
const opened = new Map<string, { known: Map<number, Position>; stop(): void }>();
export function openTrail(id: string) {
  if (opened.has(id)) return;
  const stop = desk.watchLateReport(id, late => {
    if ("assetId" in late && late.measurement.report === "position") extend(id, late.measurement);
  });
  opened.set(id, { known: new Map(), stop });
  void load(id);
}
/** Adds Core's copy to what arrived while it was on its way. */
async function load(id: string) {
  const { points } = await desk.trail(id);
  const known = opened.get(id)?.known;
  if (!known) return; // A new Run started meanwhile.
  for (const { measurement } of points) known.set(Date.parse(measurement.measuredAt), measurement);
  useTrails.setState({ [id]: trailOf([...known].sort(([a], [b]) => a - b).map(([, position]) => position)) });
}
/** Puts one more Position where its time belongs. */
function extend(id: string, position: Position) {
  const known = opened.get(id)?.known;
  const time = Date.parse(position.measuredAt);
  if (!known || known.has(time)) return;
  known.set(time, position);
  const trail = useTrails.getState()[id];
  if (!trail) return; // Still loading. It joins the others then.
  const before = trail.findLastIndex(f => f.time < time);
  useTrails.setState({ [id]: trail.toSpliced(before + 1, 0, fix(position, trail[before])) });
}

function same<T>(a: T[], b: T[]) {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}
let loading = false;
let loaded = 0;
/** Reads the activity feed up to what Core has announced. */
async function syncEvents() {
  if (loading) return;
  loading = true;
  try {
    for (;;) {
      const { run, activityCount: through = 0 } = desk;
      if (desk.status() !== "live" || through === loaded) return;
      const events = await desk.activity({ run, after: loaded, through });
      if (run !== desk.run) continue;
      loaded = through;
      useEvents.setState(all => [...all, ...events], true);
    }
  } finally {
    loading = false;
  }
}

function track(assets: Asset[]) {
  for (const asset of assets) {
    const position = report(asset, "position");
    const last = useMotion.getState()[asset.id]?.last;
    if (!position || last && Date.parse(position.measuredAt) <= last.time) continue;
    useMotion.setState({ [asset.id]: { last: fix(position, last), previous: last } });
    extend(asset.id, position);
  }
}
track(usePicture.getState().assets);

function sync() {
  const old = usePicture.getState();
  const next = read(old.sightings);
  if (next.run !== old.run) {
    useUi.getState().select(); // What was selected, and the times picked, belong to the last Run.
    useUi.setState({ seen: {}, left: undefined });
    loaded = 0;
    opened.forEach(trail => trail.stop());
    opened.clear();
    useEvents.setState([], true);
    useTrails.setState({}, true);
    useMotion.setState({}, true);
  }
  if (old.status !== "live" && next.status === "live") for (const id of opened.keys()) void load(id);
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
