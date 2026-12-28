// What this browser is showing. Nothing here reaches Core.
import { create } from "zustand";
import type { Point } from "./geo";

export const panelNames = {
  assets: "Assets", observations: "Observations", tracks: "Tracks", features: "Geo features",
  activity: "Activity", gateways: "Gateways", layers: "Map",
};
export type Panel = keyof typeof panelNames;
export type Selected = { type: "asset" | "sighting" | "track" | "feature"; id: string };
/** The menu that lists each kind of thing. */
const menuOf = { asset: "assets", sighting: "observations", track: "tracks", feature: "features" } as const;
export type Notice = { id: number; tone?: "bad" | "warn"; text: string; detail?: string; asset?: string };
export const layerNames = {
  terrain: "3D terrain", hillshade: "Relief shading", roads: "Roads and trails", names: "Place names",
  sightings: "Observations", features: "Geo features", cameras: "Camera coverage", groundLines: "Lines to the ground",
};
export type Layer = keyof typeof layerNames;

type Ui = {
  panel?: Panel; selected?: Selected; at?: number; follow?: string;
  /** The sidebar shows the selection instead of the menu's list. */
  open: boolean;
  draft?: Point & { assetId: string }; picking?: string;
  menu?: Point & { x: number; y: number }; palette: boolean;
  layers: Record<Layer, boolean>; notices: Notice[]; hovered?: string;
  /** Marks something on the map. The sidebar opens it when asked to, or when it is already showing that kind of thing. */
  select(selected?: Selected, open?: boolean): void;
  toggle(panel: Panel): void;
  tell(notice: Omit<Notice, "id">): void;
  dismiss(id: number): void;
};
let notice = 0;
const saved = JSON.parse(localStorage.getItem("atlas-view") ?? "{}");
export const useUi = create<Ui>((set, get) => ({
  panel: "assets",
  open: false,
  palette: false,
  notices: [],
  ...saved,
  layers: { terrain: true, hillshade: true, roads: true, names: true, sightings: true, features: true, cameras: false, groundLines: true, ...saved.layers },
  select(selected, open) {
    const { selected: old, panel, open: showing } = get();
    const same = old?.id === selected?.id && old?.type === selected?.type;
    set({
      selected, menu: undefined,
      open: !!selected && (open ?? (showing || panel === menuOf[selected.type])),
      ...(!same && { at: undefined, draft: undefined, picking: undefined, follow: undefined }),
    });
  },
  toggle(panel) {
    const { panel: now, selected } = get();
    if (panel === now) set({ panel: undefined, open: false });
    else set({ panel, open: !!selected && menuOf[selected.type] === panel });
  },
  tell(fields) {
    const id = ++notice;
    set(({ notices }) => ({ notices: [...notices.slice(-3), { id, ...fields }] }));
    setTimeout(() => get().dismiss(id), 8000);
  },
  dismiss: id => set(({ notices }) => ({ notices: notices.filter(n => n.id !== id) })),
}));
useUi.subscribe(({ panel, layers }) => localStorage.setItem("atlas-view", JSON.stringify({ panel: panel ?? null, layers })));
