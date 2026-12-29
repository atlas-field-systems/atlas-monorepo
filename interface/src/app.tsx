import { Activity as Pulse, Box, Eye, Layers as Stack, List, MapPin, Maximize, Minus, Navigation2, Network, Plus, Radar } from "lucide-react";
import type { MapMouseEvent } from "maplibre-gl";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Bar } from "./bar";
import { useAsset } from "./core";
import { Diagram } from "./diagram";
import { meters, place, stretch, useZone } from "./format";
import { openMap, type MapView } from "./map";
import { MapMenu } from "./menu";
import { Notices } from "./notices";
import { Palette } from "./palette";
import { Activity } from "./panels/activity";
import { Assets } from "./panels/assets";
import { Details } from "./panels/details";
import { Features } from "./panels/features";
import { Layers } from "./panels/layers";
import { Observations, Tracks } from "./panels/observations";
import { System } from "./panels/system";
import { SendTask } from "./send";
import { Timeline } from "./timeline";
import { menuOn, panelNames, useUi, usualWidth, type Panel } from "./ui";

const icons: Record<Panel, typeof List> = {
  assets: List, observations: Eye, tracks: Radar, features: MapPin, activity: Pulse, layers: Stack, system: Network,
};
const menus: Record<Panel, (props: { view: MapView }) => ReactNode> = {
  assets: Assets, observations: Observations, tracks: Tracks, features: Features, activity: Activity, layers: Layers, system: System,
};

/** The sidebar's right edge. Drag it, or double-click it to go back to the usual width. */
function Edge() {
  const width = useUi(u => u.width);
  const size = (width: number) => useUi.setState({ width: Math.round(Math.min(innerWidth / 2, Math.max(240, width))) });
  return (
    <div className="edge" role="separator" aria-orientation="vertical" aria-label="Sidebar width" aria-valuenow={width} tabIndex={0} title="Drag to resize"
      onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
      onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) size(e.clientX - e.currentTarget.parentElement!.getBoundingClientRect().left + 3); }}
      onDoubleClick={() => size(usualWidth)}
      onKeyDown={e => { if (e.key === "ArrowLeft" || e.key === "ArrowRight") size(width + (e.key === "ArrowLeft" ? -20 : 20)); }} />
  );
}

/** One menu at a time. Opening something in it slides over the list, in the same space. */
function Sidebar({ view }: { view: MapView }) {
  const ui = useUi();
  const panel = menuOn(ui);
  // The last things shown stay in place while the sidebar slides away. It comes back already on the right one.
  const [last, setLast] = useState({ shown: panel, open: ui.open, item: ui.selected, away: !panel, visit: 0 });
  const next = panel
    ? { shown: panel, open: ui.open, item: ui.open ? ui.selected : last.item, away: false, visit: last.visit + (last.away ? 1 : 0) }
    : { ...last, away: true };
  if ((Object.keys(next) as (keyof typeof next)[]).some(key => next[key] !== last[key])) setLast(next);
  const { shown, open, item, visit } = next;
  const Menu = shown && menus[shown];
  return (
    <aside className="sidebar" data-shown={!!panel} inert={!panel} aria-label={shown && panelNames[shown]}>
      <div className="slide" key={visit} data-open={open}>
        <div className="pane" key={shown} inert={open}>{Menu && <Menu view={view} />}</div>
        <div className="pane" inert={!open}>{item && <Details key={item.type + item.id} item={item} view={view} />}</div>
      </div>
      <Edge />
    </aside>
  );
}

function MapTools({ view: { map, ease, showAll, zoom } }: { view: MapView }) {
  const [camera, setCamera] = useState({ bearing: map.getBearing(), pitch: map.getPitch() });
  useEffect(() => {
    const read = () => setCamera({ bearing: map.getBearing(), pitch: map.getPitch() });
    map.on("rotate", read);
    map.on("pitch", read);
    return () => { map.off("rotate", read); map.off("pitch", read); };
  }, [map]);
  return (
    <div className="map-tools">
      <button title="Zoom in" onClick={() => zoom(1)}><Plus /></button>
      <button title="Zoom out" onClick={() => zoom(-1)}><Minus /></button>
      <button title="Face north" onClick={() => ease({ bearing: 0 })}><Navigation2 style={{ transform: `rotate(${-camera.bearing}deg)` }} /></button>
      <button title="Tilt" aria-pressed={camera.pitch > 5} onClick={() => ease({ pitch: camera.pitch > 5 ? 0 : 58 })}><Box /></button>
      <button title="Show all Assets" onClick={showAll}><Maximize /></button>
    </div>
  );
}

function Pointer({ view: { map } }: { view: MapView }) {
  const text = useRef<HTMLSpanElement>(null), ruler = useRef<HTMLElement>(null);
  useEffect(() => {
    let pointer: MapMouseEvent["point"] | undefined;
    function read() {
      if (!pointer) return void (text.current!.textContent = "");
      const spot = map.unproject(pointer);
      const ground = map.queryTerrainElevation(spot);
      text.current!.textContent = place({ latitude: spot.lat, longitude: spot.lng }) + (ground === null ? "" : "   " + meters(ground));
    }
    const over = map.on("mousemove", ({ point }) => { pointer = point; read(); });
    const out = map.on("mouseout", () => { pointer = undefined; read(); });
    function measure() {
      const perPixel = (Math.cos((map.getCenter().lat * Math.PI) / 180) * 40_075_016) / (512 * 2 ** map.getZoom());
      const most = perPixel * 110, unit = 10 ** Math.floor(Math.log10(most));
      const length = unit * [5, 2, 1].find(n => n * unit <= most)!;
      ruler.current!.style.width = length / perPixel + "px";
      ruler.current!.textContent = length >= 1000 ? length / 1000 + " km" : length + " m";
    }
    measure();
    const move = map.on("move", () => { measure(); read(); }); // The ground can move under a pointer that stays still.
    return () => { for (const listener of [over, out, move]) listener.unsubscribe(); };
  }, [map]);
  return <div className="pointer"><i ref={ruler} /><span ref={text} /></div>;
}

export function App() {
  const container = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<MapView>();
  const ui = useUi();
  const { selected, draft, menu, palette, picking } = ui;
  const panel = menuOn(ui);
  const system = panel === "system" && !ui.boxing;
  useZone(); // Every time on the page is redrawn when the map moves into another time zone.
  const asset = useAsset(selected?.type === "asset" ? selected.id : undefined);
  const target = useAsset(picking);
  useEffect(() => { void openMap(container.current!).then(setView); }, []);
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        useUi.setState({ palette: true });
      }
      if (event.key !== "Escape" || useUi.getState().palette) return;
      const { menu, picking, draft, at, open, boxing, select } = useUi.getState();
      if (boxing) useUi.setState({ boxing: false, box: undefined });
      else if (menu) useUi.setState({ menu: undefined });
      else if (picking) useUi.setState({ picking: undefined });
      else if (draft) useUi.setState({ draft: undefined });
      else if (at !== undefined) useUi.setState({ at: undefined });
      else if (open) useUi.setState({ open: false });
      else select();
    }
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, []);

  return (
    <div className="app" data-panel={!!panel} data-timeline={!!asset && !system} style={{ "--sidebar": ui.width + "px" } as CSSProperties}>
      <Bar />
      <main>
        <div className="map" ref={container} />
        <nav className="rail" aria-label="Panels">
          {(Object.keys(panelNames) as Panel[]).map(id => {
            const Icon = icons[id];
            const { layers, seen } = ui;
            const less = id !== "observations" ? "" : !layers.sightings ? ", hidden on the map" : seen.from ?? seen.to ? ", filtered by time" : "";
            return <button key={id} title={panelNames[id] + less} aria-label={panelNames[id]} aria-pressed={panel === id} data-less={!!less} onClick={() => useUi.getState().toggle(id)}><Icon /></button>;
          })}
        </nav>
        {view && <>
          <Sidebar view={view} />
          {asset && !system && <Timeline key={asset.id} asset={asset} />}
          <MapTools view={view} />
          <Pointer view={view} />
          {(ui.seen.from ?? ui.seen.to) !== undefined && (
            <p className="past">Observations and Tracks seen {stretch(ui.seen)}<button className="text-button" onClick={() => useUi.setState({ seen: {} })}>Any time</button></p>
          )}
          <Diagram shown={system} />
          {ui.boxing && <p className="hint">{ui.box ? "Drag again to change it, or press Download." : "Drag a box over the ground to keep. Esc cancels."}</p>}
          {target && <p className="hint">Click where {target.name} should go. Esc cancels.</p>}
          {draft && <SendTask key={draft.assetId} view={view} />}
          {menu && <MapMenu view={view} />}
          {palette && <Palette view={view} />}
        </>}
        <Notices />
      </main>
    </div>
  );
}
