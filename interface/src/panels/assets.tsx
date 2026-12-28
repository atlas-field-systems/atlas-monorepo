import { report, useMotion, useNow, usePicture, type Asset } from "../core";
import { age, meters, speed } from "../format";
import type { MapView } from "../map";
import { assetSymbol, symbolUrl } from "../map/symbols";
import { battery, doing, typeName } from "../state";
import { PanelHead, Tab, useSearch } from "./list";

function AssetTab({ asset, view }: { asset: Asset; view: MapView }) {
  const now = useNow();
  const tasks = usePicture(p => p.tasks);
  const fix = useMotion(m => m[asset.id]?.last);
  const state = doing(asset, tasks, fix);
  const position = report(asset, "position");
  const reached = asset.contact.status === "yes";
  return (
    <Tab item={{ type: "asset", id: asset.id }} mark={<img src={symbolUrl(assetSymbol(asset).sidc)} alt="" />}
      kind={typeName[asset.description.type] + " " + asset.id} fresh={position && age(now - Date.parse(position.measuredAt))} name={asset.name}
      info={[state, reached && fix && fix.speed > 0.3 && { text: speed(fix.speed) }, reached && fix?.altitude !== undefined && { text: meters(fix.altitude) }]}
      end={battery(asset)}
      onDoubleClick={() => fix && view.look(fix, 700, Math.max(view.map.getZoom(), 14.5))} />
  );
}

export function Assets({ view }: { view: MapView }) {
  const { assets, tasks } = usePicture();
  const search = useSearch();
  const shown = assets
    .filter(a => search.matches(a.name, a.id, typeName[a.description.type], doing(a, tasks).text))
    .sort((a, b) => a.name.localeCompare(b.name));
  return (
    <>
      <PanelHead name="Assets" search={search} />
      <div className="scroll">{shown.map(asset => <AssetTab key={asset.id} asset={asset} view={view} />)}</div>
    </>
  );
}
