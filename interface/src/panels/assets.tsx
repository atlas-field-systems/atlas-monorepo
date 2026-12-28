import { useState } from "react";
import { report, useMotion, useNow, usePicture, type Asset, type Sighting } from "../core";
import { age } from "../format";
import { assetSymbol, sightingSymbol, symbolUrl } from "../map/symbols";
import { battery, doing } from "../state";
import { useUi } from "../ui";
import type { MapView } from "../map";

function AssetRow({ asset, view }: { asset: Asset; view: MapView }) {
  const now = useNow();
  const tasks = usePicture(p => p.tasks);
  const fix = useMotion(m => m[asset.id]?.last);
  const selected = useUi(u => u.selected?.id === asset.id);
  const state = doing(asset, tasks, fix);
  const charge = battery(asset);
  const position = report(asset, "position");
  return (
    <button className="row asset-row" aria-pressed={selected}
      onClick={() => useUi.getState().select({ type: "asset", id: asset.id })}
      onDoubleClick={() => fix && view.look(fix, 700, Math.max(view.map.getZoom(), 14.5))}>
      <img src={symbolUrl(assetSymbol(asset).sidc)} alt="" />
      <b>{asset.name}</b>
      <span data-tone={state.tone}>{state.text}</span>
      <span className="end" data-tone={charge?.tone}>{charge?.text}</span>
      <span className="end">{position && age(now - Date.parse(position.measuredAt))}</span>
    </button>
  );
}

function SightingRow({ sighting, view }: { sighting: Sighting; view: MapView }) {
  const now = useNow();
  const { sourceId, thread, classification, confidence, observedAt, location } = sighting.measurement;
  const id = sourceId + "." + thread;
  const source = usePicture(p => p.assets.find(a => a.id === sourceId)?.name ?? sourceId);
  const selected = useUi(u => u.selected?.id === id);
  return (
    <button className="row asset-row" aria-pressed={selected}
      onClick={() => useUi.getState().select({ type: "sighting", id })}
      onDoubleClick={() => location.form === "point" && view.look(location.position, 700, Math.max(view.map.getZoom(), 14.5))}>
      <img src={symbolUrl(sightingSymbol(sighting).sidc)} alt="" />
      <b className="cap">{classification.kind}</b>
      <span>From {source}</span>
      <span className="end">{confidence !== undefined && Math.round(confidence * 100) + "%"}</span>
      <span className="end">{age(now - Date.parse(observedAt))}</span>
    </button>
  );
}

export function Assets({ view }: { view: MapView }) {
  const { assets, sightings } = usePicture();
  const [filter, setFilter] = useState("");
  const matches = (text: string) => text.toLowerCase().includes(filter.trim().toLowerCase());
  const shown = assets.filter(a => matches(a.name + a.id + a.description.type)).sort((a, b) => a.name.localeCompare(b.name));
  const seen = sightings.filter(s => matches(s.measurement.classification.kind));
  return (
    <>
      <header className="panel-head">
        <h2>Assets</h2>
        <input type="search" aria-label="Filter Assets" placeholder="Filter" value={filter} onChange={e => setFilter(e.target.value)} />
      </header>
      <div className="scroll">
        {shown.map(asset => <AssetRow key={asset.id} asset={asset} view={view} />)}
        {seen.length > 0 && <h3>Sightings</h3>}
        {seen.map(s => <SightingRow key={s.measurement.sourceId + "." + s.measurement.thread} sighting={s} view={view} />)}
      </div>
    </>
  );
}
