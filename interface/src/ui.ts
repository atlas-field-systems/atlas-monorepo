// What this browser is showing.
import { keys } from "./keys";
import * as z from "zod/mini";
import { create } from "zustand";
import { subscribeWithSelector } from "zustand/middleware";
import { shallow } from "zustand/shallow";
import type { Api } from "@atlas-field-systems/api";
import { beforeNewRun, retryTrail } from "./core";
import type { Look, Tool } from "./drawings";
import type { Point } from "./geo";
import { restructure } from "./moves";

export const panelNames = {
  assets: "Assets", observations: "Observations", tracks: "Tracks", features: "Geo features",
  activity: "Activity", layers: "Layers",
};
export type Outline = Api["AreaOutline"];
export type Panel = keyof typeof panelNames;
/** The map screen has a menu for each panel. The System and Files screens have one of their own. */
export const menuNames = { ...panelNames, system: "System", files: "Files" };
export type Screen = "home" | "map" | "system" | "files" | "asset";
export const screenName = { home: "Home", map: "Map", system: "System", files: "Files" };
const menuOf = {
  asset: "assets", sighting: "observations", track: "tracks", feature: "features", drawing: "features",
  gateway: "system", device: "system", plugin: "system", source: "system", file: "files",
  access: "system", person: "system", key: "system",
} as const;
export type Selected =
  | { type: "source"; id: keyof Api["MapInfo"] }
  | { type: "asset"; id: string }
  | { type: Exclude<keyof typeof menuOf, "asset" | "source">; id: string };
type Destination =
  | [screen: "asset", item: Extract<Selected, { type: "asset" }>, then?: () => void]
  | [screen: Exclude<Screen, "asset">, item?: Selected, then?: () => void];
/** The menu in the sidebar. Something opened from the map while no menu is open uses the menu that lists it. */
export const menuOn = ({ screen, panel, open, selected }: Pick<Ui, "screen" | "panel" | "open" | "selected">): keyof typeof menuNames | undefined =>
  screen === "system" || screen === "files" ? screen : screen !== "map" ? undefined : panel ?? (open && selected ? menuOf[selected.type] : undefined);
/** Where something opens when the current screen cannot show it. */
function destination(item: Selected): Destination {
  if (item.type === "asset") return ["asset", item];
  const menu = menuOf[item.type];
  return [menu === "system" || menu === "files" ? menu : "map", item];
}
const shows = (screen: Screen, item: Selected) => item.type === "asset" ? screen !== "home" && screen !== "files" : destination(item)[0] === screen;
/** Whether the current screen hides the whole map. */
export const mapless = ({ screen, boxing }: Pick<Ui, "screen" | "boxing">) => screen === "files" || screen === "system" && !boxing;
type Summary = { text: string; detail?: string };
type Missed = { from: number; to: number; events: Api["ActivityEvent"][]; failures?: Summary[] };
export type Notice = Summary & { tone?: "bad" | "warn" } & (
  | { item?: Selected; missed?: never }
  | { missed: Missed; item?: never }
);
export const layerNames = {
  terrain: "3D terrain", hillshade: "Relief shading", roads: "Roads and trails", names: "Place names",
  tracks: "Tracks", sightings: "Observations", features: "Geo features", cameras: "Camera coverage", groundLines: "Lines to the ground", offline: "Offline area",
};
type Layer = keyof typeof layerNames;

export type Draft = Point & { assetId: string };

type Ui = {
  screen: Screen;
  panel?: Panel; selected?: Selected; at?: number; follow?: string;
  /** The sidebar shows the selection instead of the menu's list. */
  open: boolean;
  /** How wide the sidebar is, in pixels. */
  width: number;
  /** What was open on the map screen when it was left. */
  left?: Pick<Ui, "selected" | "open">;
  draft?: Draft; picking?: string; landing?: string;
  /** The order someone is dragging an Asset's waiting Tasks into. It goes with the drag, or once Core has answered. */
  order?: { assetId: string; ids: string[]; held?: boolean };
  /** Placing a new drawing or measurement on the map. */
  tool?: { kind: Tool; from?: Point };
  /** The shared Geo feature someone is changing, the way it will look once saved. */
  changing?: Look & { id: string };
  /** A shape is on its way to Core. It cannot change until the answer is here. */
  sending?: boolean;
  menu?: Point & { x: number; y: number }; palette: boolean;
  /** Choosing the offline area on the map, and the box dragged so far. */
  boxing?: { outline?: Outline };
  /** Only Observations seen in this stretch of time show. An open end means the start of the Run, or now. */
  seen: { from?: number; to?: number };
  /** Activity only shows what happened during this outage. */
  missed?: Missed;
  layers: Record<Layer, boolean>; notices: (Notice & { id: number })[];
  /** Marks something on the map and opens it in the sidebar. */
  select: (selected?: Selected, open?: boolean) => void;
  toggle: (panel: Panel) => void;
  /** Opens a screen, on something if given, and then does the rest. */
  go: (...to: Destination) => void;
  /** Opens Activity on what an outage hid. */
  catchUp: (missed: Missed) => void;
  tell: (notice: Notice) => void;
  dismiss: (id: number) => void;
};
export const usualWidth = 280;
let notice = 0;
const saved = z.object({
  panel: z.nullish(z.string()), width: z.optional(z.number()), layers: z.optional(z.record(z.string(), z.boolean())),
}).parse(JSON.parse(localStorage.getItem("atlas-view") ?? "{}"));
// Older versions kept Gateways and System as panels.
const panel = z.enum(keys(panelNames)).safeParse(saved.panel);

const same = (a?: Selected, b?: Selected) => a?.id === b?.id && a?.type === b?.type;
const picked = (old: Selected | undefined, selected: Selected | undefined, open: boolean): Partial<Ui> => ({
  selected, menu: undefined, tool: undefined,
  open: !!selected && open && selected.type !== "file", // A file opens beside its list.
  ...(!same(old, selected) && { at: undefined, draft: undefined, picking: undefined, landing: undefined, order: undefined, changing: undefined, follow: undefined }),
});
const within = (item?: Selected) => item?.type === "access" || item?.type === "person" || item?.type === "key";
/** What changes when a screen opens. It keeps an open Asset, and the map screen comes back the way it was left. */
function entering(screen: Screen, { screen: old, selected, open, left }: Ui, item?: Selected): Partial<Ui> {
  const kept = item ?? (screen !== "home" && selected && shows(screen, selected) ? selected : undefined);
  const back = screen === "map" && !kept ? left : undefined;
  return {
    ...(old === "map" && { left: { selected, open } }),
    screen, boxing: undefined, picking: undefined, draft: undefined, landing: undefined,
    ...picked(selected, kept ?? back?.selected, !!item || screen === "map" && (back?.open ?? open)),
    follow: screen === "asset" ? kept?.id : undefined,
  };
}
/** The address names the screen, so a reload, a bookmark and the back button all work. */
function addressed(): Destination {
  const [name, id] = location.hash.slice(1).split("/");
  return name === "asset" && id ? ["asset", { type: "asset", id }] : [name === "map" || name === "system" || name === "files" ? name : "home"];
}
export const useUi = create<Ui>()(subscribeWithSelector((set, get) => ({
  screen: "home",
  panel: saved.panel === null ? undefined : panel.success ? panel.data : "assets",
  open: false,
  width: saved.width ?? usualWidth,
  palette: false,
  notices: [],
  seen: {},
  layers: { terrain: true, hillshade: true, roads: true, names: true, tracks: true, sightings: true, features: true, cameras: false, groundLines: true, offline: false, ...saved.layers },
  select(selected, open = true) {
    const { screen, selected: old, go } = get();
    if (selected && (screen === "asset" || !shows(screen, selected))) go(...destination(selected));
    // The list of people and keys and what it opens share one place, so their details slide.
    else if (within(old) && within(selected)) restructure(() => set(picked(old, selected, open)));
    else set(picked(old, selected, open));
  },
  toggle(panel) {
    const { selected } = get();
    const next = panel === menuOn(get()) ? undefined : panel;
    set({ boxing: undefined, missed: undefined, panel: next, open: !!selected && menuOf[selected.type] === next });
  },
  go(...[screen, item, then]) {
    const { screen: old, selected } = get();
    if (screen === old && (!item || screen === "asset" && same(item, selected))) return then?.();
    const url = screen === "home" ? location.pathname : screen === "asset" ? "#asset/" + item.id : "#" + screen;
    history.pushState(null, "", url);
    restructure(() => set(entering(screen, get(), item)));
    then?.();
  },
  catchUp(missed) {
    const open = () => set({ panel: "activity", open: false, missed });
    if (get().screen === "map") restructure(open);
    else get().go("map", undefined, open);
  },
  tell(fields) {
    const id = ++notice;
    set(({ notices }) => ({ notices: [...notices.filter((n, i) => n.missed || i > notices.length - 4), { id, ...fields }] }));
    if (!fields.missed) setTimeout(() => get().dismiss(id), 8000);
  },
  dismiss: id => set(({ notices }) => ({ notices: notices.filter(n => n.id !== id) })),
})));
const arrive = () => { const [screen, item] = addressed(); return entering(screen, useUi.getState(), item); };
useUi.setState(arrive());
addEventListener("popstate", () => restructure(() => useUi.setState(arrive())));
useUi.subscribe(
  ({ panel, layers, width }) => ({ panel: panel ?? null, layers, width }),
  view => localStorage.setItem("atlas-view", JSON.stringify(view)),
  { equalityFn: shallow },
);
useUi.subscribe(ui => ui.selected, item => {
  if (item?.type === "asset") retryTrail(item.id);
});
beforeNewRun.add(() => {
  useUi.getState().select();
  useUi.setState(({ notices }) => ({ seen: {}, left: undefined, missed: undefined, notices: notices.filter(n => !n.missed) }));
});
