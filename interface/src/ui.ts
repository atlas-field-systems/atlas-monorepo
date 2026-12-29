// What this browser is showing. Nothing here reaches Core.
import { create } from "zustand";
import type { Api } from "@atlas-field-systems/api";
import type { Point } from "./geo";

export const panelNames = {
  assets: "Assets", observations: "Observations", tracks: "Tracks", features: "Geo features",
  activity: "Activity", layers: "Map", system: "System",
};
export type Panel = keyof typeof panelNames;
export type Selected = { type: "asset" | "sighting" | "track" | "feature" | "gateway" | "device" | "plugin" | "source"; id: string };
const menuOf = {
  asset: "assets", sighting: "observations", track: "tracks", feature: "features",
  gateway: "system", device: "system", plugin: "system", source: "system",
} as const;
/** The menu in the sidebar. Something opened from the map while no menu is open uses the menu that lists it. */
export const menuOn = ({ panel, open, selected }: { panel?: Panel; open: boolean; selected?: Selected }): Panel | undefined =>
  panel ?? (open && selected ? menuOf[selected.type] : undefined);
export type Notice = { id: number; tone?: "bad" | "warn"; text: string; detail?: string; item?: Selected };
export const layerNames = {
  terrain: "3D terrain", hillshade: "Relief shading", roads: "Roads and trails", names: "Place names",
  tracks: "Tracks", sightings: "Observations", features: "Geo features", cameras: "Camera coverage", groundLines: "Lines to the ground", offline: "Offline area",
};
export type Layer = keyof typeof layerNames;

type Ui = {
  panel?: Panel; selected?: Selected; at?: number; follow?: string;
  /** The sidebar shows the selection instead of the menu's list. */
  open: boolean;
  /** How wide the sidebar is, in pixels. */
  width: number;
  draft?: Point & { assetId: string }; picking?: string; landing?: string;
  menu?: Point & { x: number; y: number }; palette: boolean;
  /** Choosing the offline area on the map, and the box dragged so far. */
  boxing: boolean; box?: Api["AreaOutline"];
  /** Only Observations seen in this stretch of time show. An open end means the start of the Run, or now. */
  seen: { from?: number; to?: number };
  layers: Record<Layer, boolean>; notices: Notice[]; hovered?: string;
  /** Marks something on the map and opens it in the sidebar. */
  select(selected?: Selected, open?: boolean): void;
  toggle(panel: Panel): void;
  /** Leaves the System page for the map, keeping what is open. */
  showMap(): void;
  tell(notice: Omit<Notice, "id">): void;
  dismiss(id: number): void;
};
export const usualWidth = 280;
let notice = 0;
const saved = JSON.parse(localStorage.getItem("atlas-view") ?? "{}");
if (saved.panel === "gateways") saved.panel = "system"; // Where Gateways live now.
export const useUi = create<Ui>((set, get) => ({
  panel: "assets",
  open: false,
  width: usualWidth,
  palette: false,
  boxing: false,
  notices: [],
  seen: {},
  ...saved,
  layers: { terrain: true, hillshade: true, roads: true, names: true, tracks: true, sightings: true, features: true, cameras: false, groundLines: true, offline: false, ...saved.layers },
  select(selected, open = true) {
    const { selected: old } = get();
    const same = old?.id === selected?.id && old?.type === selected?.type;
    set({
      selected, menu: undefined,
      open: !!selected && open,
      ...(!same && { at: undefined, draft: undefined, picking: undefined, landing: undefined, follow: undefined }),
    });
  },
  toggle(panel) {
    const { selected } = get();
    set({ boxing: false, box: undefined });
    if (panel === menuOn(get())) set({ panel: undefined, open: false });
    else set({ panel, open: !!selected && menuOf[selected.type] === panel });
  },
  showMap() {
    const { panel, selected, open } = get();
    if (panel === "system") set({ panel: selected && open ? menuOf[selected.type] : undefined });
  },
  tell(fields) {
    const id = ++notice;
    set(({ notices }) => ({ notices: [...notices.slice(-3), { id, ...fields }] }));
    setTimeout(() => get().dismiss(id), 8000);
  },
  dismiss: id => set(({ notices }) => ({ notices: notices.filter(n => n.id !== id) })),
}));
useUi.subscribe(({ panel, layers, width }) => localStorage.setItem("atlas-view", JSON.stringify({ panel: panel ?? null, layers, width })));
