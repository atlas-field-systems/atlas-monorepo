// What this browser is showing. Nothing here reaches Core.
import { create } from "zustand";
import type { Point } from "./geo";

export type Panel = "assets" | "activity" | "gateways" | "layers";
export type Selected = { type: "asset" | "sighting"; id: string };
export type Notice = { id: number; tone?: "bad" | "warn"; text: string; detail?: string; asset?: string };
export const layerNames = {
  terrain: "3D terrain", hillshade: "Relief shading", roads: "Roads and trails", names: "Place names",
  sightings: "Sightings", cameras: "Camera coverage", groundLines: "Lines to the ground",
};
export type Layer = keyof typeof layerNames;

type Ui = {
  panel?: Panel; selected?: Selected; at?: number; follow?: string;
  draft?: Point & { assetId: string }; picking?: string;
  menu?: Point & { x: number; y: number }; palette: boolean;
  layers: Record<Layer, boolean>; notices: Notice[]; hovered?: string;
  select(selected?: Selected): void;
  tell(notice: Omit<Notice, "id">): void;
  dismiss(id: number): void;
};
let notice = 0;
const saved = JSON.parse(localStorage.getItem("atlas-view") ?? "{}");
export const useUi = create<Ui>((set, get) => ({
  panel: "assets",
  palette: false,
  notices: [],
  ...saved,
  layers: { terrain: true, hillshade: true, roads: true, names: true, sightings: true, cameras: false, groundLines: true, ...saved.layers },
  select(selected) {
    const same = get().selected?.id === selected?.id;
    set({ selected, menu: undefined, ...(!same && { at: undefined, draft: undefined, picking: undefined }) });
  },
  tell(fields) {
    const id = ++notice;
    set(({ notices }) => ({ notices: [...notices.slice(-3), { id, ...fields }] }));
    setTimeout(() => get().dismiss(id), 8000);
  },
  dismiss: id => set(({ notices }) => ({ notices: notices.filter(n => n.id !== id) })),
}));
useUi.subscribe(({ panel, layers }) => localStorage.setItem("atlas-view", JSON.stringify({ panel: panel ?? null, layers })));
