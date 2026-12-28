import { Activity as Pulse, Box, Layers as Stack, List, Maximize, Minus, Navigation2, Plus, RadioTower } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Bar } from "./bar";
import { useAsset } from "./core";
import { meters, place } from "./format";
import { openMap, type MapView } from "./map";
import { MapMenu } from "./menu";
import { Notices } from "./notices";
import { Palette } from "./palette";
import { Activity } from "./panels/activity";
import { Assets } from "./panels/assets";
import { Details } from "./panels/details";
import { Gateways } from "./panels/gateways";
import { Layers } from "./panels/layers";
import { SendTask } from "./send";
import { Timeline } from "./timeline";
import { useUi, type Panel } from "./ui";

const panels: [Panel, string, typeof List][] = [["assets", "Assets", List], ["activity", "Activity", Pulse], ["gateways", "Gateways", RadioTower], ["layers", "Map", Stack]];

function MapTools({ view: { map, frameAll } }: { view: MapView }) {
  const [camera, setCamera] = useState({ bearing: map.getBearing(), pitch: map.getPitch() });
  useEffect(() => {
    const read = () => setCamera({ bearing: map.getBearing(), pitch: map.getPitch() });
    map.on("rotate", read);
    map.on("pitch", read);
    return () => { map.off("rotate", read); map.off("pitch", read); };
  }, [map]);
  return (
    <div className="map-tools">
      <button title="Zoom in" onClick={() => map.zoomIn()}><Plus /></button>
      <button title="Zoom out" onClick={() => map.zoomOut()}><Minus /></button>
      <button title="Face north" onClick={() => map.easeTo({ bearing: 0 })}><Navigation2 style={{ transform: `rotate(${-camera.bearing}deg)` }} /></button>
      <button title="Tilt" aria-pressed={camera.pitch > 5} onClick={() => map.easeTo({ pitch: camera.pitch > 5 ? 0 : 58, duration: 600 })}><Box /></button>
      <button title="Show all Assets" onClick={frameAll}><Maximize /></button>
    </div>
  );
}

function Pointer({ view: { map } }: { view: MapView }) {
  const text = useRef<HTMLSpanElement>(null), ruler = useRef<HTMLElement>(null);
  useEffect(() => {
    const move = map.on("mousemove", ({ lngLat }) => {
      const ground = map.queryTerrainElevation(lngLat);
      text.current!.textContent = place({ latitude: lngLat.lat, longitude: lngLat.lng }) + (ground === null ? "" : "   " + meters(ground));
    });
    function measure() {
      const perPixel = (Math.cos((map.getCenter().lat * Math.PI) / 180) * 40_075_016) / (512 * 2 ** map.getZoom());
      const most = perPixel * 110, unit = 10 ** Math.floor(Math.log10(most));
      const length = unit * [5, 2, 1].find(n => n * unit <= most)!;
      ruler.current!.style.width = length / perPixel + "px";
      ruler.current!.textContent = length >= 1000 ? length / 1000 + " km" : length + " m";
    }
    measure();
    const zoom = map.on("move", measure);
    return () => { move.unsubscribe(); zoom.unsubscribe(); };
  }, [map]);
  return <div className="pointer"><i ref={ruler} /><span ref={text} /></div>;
}

export function App() {
  const container = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<MapView>();
  const { panel, selected, draft, menu, palette, picking } = useUi();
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
      const { menu, picking, draft, at, select } = useUi.getState();
      if (menu) useUi.setState({ menu: undefined });
      else if (picking) useUi.setState({ picking: undefined });
      else if (draft) useUi.setState({ draft: undefined });
      else if (at !== undefined) useUi.setState({ at: undefined });
      else select();
    }
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, []);

  return (
    <div className="app" data-panel={!!panel} data-details={!!selected} data-timeline={!!asset}>
      <Bar />
      <main>
        <div className="map" ref={container} />
        <nav className="rail" aria-label="Panels">
          {panels.map(([id, name, Icon]) => (
            <button key={id} title={name} aria-label={name} aria-pressed={panel === id} onClick={() => useUi.setState({ panel: panel === id ? undefined : id })}><Icon /></button>
          ))}
        </nav>
        {view && <>
          {panel && (
            <aside className="sidebar" key={panel} aria-label={panel}>
              {panel === "assets" && <Assets view={view} />}
              {panel === "activity" && <Activity />}
              {panel === "gateways" && <Gateways />}
              {panel === "layers" && <Layers />}
            </aside>
          )}
          <Details view={view} />
          {asset && <Timeline key={asset.id} asset={asset} />}
          <MapTools view={view} />
          <Pointer view={view} />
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
